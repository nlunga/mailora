/**
 * Billing jobs (ADR-0016): provider events, and the tick that does the
 * time-based work.
 */
import { sql } from 'drizzle-orm';
import { BILLING_SETTINGS } from '@mailora/shared';
import type { Database } from '../db/client.js';
import { withTenant } from '../db/tenant.js';
import { recordAudit } from '../lib/audit.js';
import { emailsLeft } from '../modules/billing/usage.js';
import {
  processBillingEvent,
  syncSubscription,
  type BillingDeps,
} from '../modules/billing/service.js';
import {
  QUEUES,
  type BillingNotice,
  type CampaignDeliveryJob,
  type JobSender,
  type PlatformEmailJob,
} from './queue.js';
import { transactionExecutor } from './tx-executor.js';

export interface BillingTickOutcome {
  synced: number;
  /** Provider events that matched no organisation before, tried again. */
  retried: number;
  expired: number;
  resumed: number;
  notices: number;
  purged: number;
  errors: number;
}

export async function handleBillingTick(
  deps: BillingDeps & { jobs: JobSender },
  db: Database,
): Promise<BillingTickOutcome> {
  const outcome: BillingTickOutcome = {
    synced: 0,
    retried: 0,
    expired: 0,
    resumed: 0,
    notices: 0,
    purged: 0,
    errors: 0,
  };

  // 0. Provider events that arrived before their checkout was finished, tried
  // again until a day old; then given up on loudly (someone must look).
  const deferred = (
    await db.execute<{ id: string | number; received_at: Date }>(
      sql`select id, received_at from app_billing_events_due(100)`,
    )
  ).rows;
  for (const row of deferred) {
    const eventId = Number(row.id);
    try {
      if (Date.now() - new Date(row.received_at).getTime() > 86_400_000) {
        await db.execute(
          sql`select app_finish_billing_event(${eventId}, null, 'gave up: no matching organisation')`,
        );
        deps.log.error({ eventId }, 'billing event matched no organisation for a day');
        continue;
      }
      await processBillingEvent(deps, db, eventId);
      outcome.retried += 1;
    } catch (err) {
      outcome.errors += 1;
      deps.log.warn({ err, eventId }, 'billing event retry failed');
    }
  }

  // 1. Subscriptions whose state depends on the clock.
  const due = (
    await db.execute<{ organisation_id: string }>(sql`
      select organisation_id from app_billing_subscriptions_due(
        ${BILLING_SETTINGS.renewalLeewayHours}, 100)`)
  ).rows;
  for (const { organisation_id: organisationId } of due) {
    try {
      await syncSubscription(deps, db, organisationId);
      outcome.synced += 1;
    } catch (err) {
      outcome.errors += 1;
      deps.log.warn({ err, organisationId }, 'billing subscription sync failed');
    }
  }

  // Checkouts never paid. A payment that still arrives is applied all the same.
  const [expired] = (
    await db.execute<{ n: number }>(sql`select app_expire_billing_checkouts(48) as n`)
  ).rows;
  outcome.expired = expired?.n ?? 0;

  // 2. Campaigns paused at the monthly email limit, where there is room now
  // (a new month or a bigger plan).
  const paused = (
    await db.execute<{ organisation_id: string; campaign_id: string }>(
      sql`select organisation_id, campaign_id from app_plan_paused_campaigns(200)`,
    )
  ).rows;
  for (const { organisation_id: organisationId, campaign_id: campaignId } of paused) {
    let resumed = false;
    try {
      resumed = await resumeIfRoom(deps, db, organisationId, campaignId);
    } catch (err) {
      outcome.errors += 1;
      deps.log.warn({ err, organisationId, campaignId }, 'billing campaign resume failed');
    }
    if (resumed) outcome.resumed += 1;
  }
  return finishTick(deps, db, outcome);
}

async function resumeIfRoom(
  deps: BillingDeps & { jobs: JobSender },
  db: Database,
  organisationId: string,
  campaignId: string,
): Promise<boolean> {
  return withTenant(db, { organisationId, userId: null }, async (tx) => {
    if ((await emailsLeft(tx, organisationId)).left <= 0) {
      // Still no room: to the back of the queue.
      await tx.execute(sql`
          update campaigns set plan_checked_at = now()
          where organisation_id = ${organisationId} and id = ${campaignId}`);
      return false;
    }
    const rows = await tx.execute(sql`
        update campaigns
        set status = 'sending', paused_at = null, pause_reason = null, pause_cause = null,
            plan_checked_at = null, updated_at = now()
        where organisation_id = ${organisationId} and id = ${campaignId}
          and status = 'paused' and pause_cause = 'plan_limit'
        returning id`);
    if (rows.rows.length === 0) return false;
    await recordAudit(tx, {
      organisationId,
      actorUserId: null,
      action: 'campaign.resumed',
      targetType: 'campaign',
      targetId: campaignId,
      metadata: { automatic: true, cause: 'plan_limit' },
    });
    const job: CampaignDeliveryJob = { organisationId, campaignId };
    await deps.jobs.send(QUEUES.campaignDelivery.name, job, {
      singletonKey: campaignId,
      db: transactionExecutor(tx),
    });
    return true;
  });
}

async function finishTick(
  deps: BillingDeps & { jobs: JobSender },
  db: Database,
  outcome: BillingTickOutcome,
): Promise<BillingTickOutcome> {
  // 3. Usage warnings, taken and queued in one transaction.
  outcome.notices = await db.transaction(async (tx) => {
    const rows = (
      await tx.execute<{ organisation_id: string; notice: string }>(
        sql`select organisation_id, notice from app_take_usage_notices(200)`,
      )
    ).rows;
    for (const row of rows) {
      const job: PlatformEmailJob = {
        kind: 'billing-notice',
        organisationId: row.organisation_id,
        notice: `usage:${row.notice}` as BillingNotice,
      };
      await deps.jobs.send(QUEUES.platformEmail.name, job, { db: transactionExecutor(tx) });
    }
    return rows.length;
  });

  // 4. Old provider events.
  const [purged] = (
    await db.execute<{ n: number }>(
      sql`select app_purge_billing_events(${BILLING_SETTINGS.eventRetentionDays}, 1000) as n`,
    )
  ).rows;
  outcome.purged = purged?.n ?? 0;
  return outcome;
}
