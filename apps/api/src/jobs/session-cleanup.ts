import { sql } from 'drizzle-orm';
import { AUTOMATION_LIMITS, INTEGRATION_LIMITS } from '@mailora/shared';
import type { Database } from '../db/client.js';
import { QUEUES } from './queue.js';

export interface SessionCleanupResult {
  deleted: number;
  batches: number;
  /** True if it stopped at `maxBatches` with rows possibly left for the next run. */
  truncated: boolean;
}

/**
 * Delete sessions past their idle or absolute expiry, in bounded batches so a
 * large backlog never holds long locks or a long transaction (AUD-009).
 */
export async function purgeExpiredSessions(
  db: Database,
  { batchSize = 5_000, maxBatches = 100 }: { batchSize?: number; maxBatches?: number } = {},
): Promise<SessionCleanupResult> {
  let deleted = 0;
  let batches = 0;
  while (batches < maxBatches) {
    const result = await db.execute(sql`
      DELETE FROM sessions
      WHERE id IN (
        SELECT id FROM sessions
        WHERE expires_at <= now() OR absolute_expires_at <= now()
        LIMIT ${batchSize}
      )`);
    const count = result.rowCount ?? 0;
    batches += 1;
    deleted += count;
    if (count < batchSize) return { deleted, batches, truncated: false };
  }
  return { deleted, batches, truncated: true };
}

/**
 * Delete one-time user tokens that are used or expired: they can never be
 * redeemed again and only identify the account. Same bounded batching.
 */
export async function purgeStaleUserTokens(
  db: Database,
  { batchSize = 5_000, maxBatches = 100 }: { batchSize?: number; maxBatches?: number } = {},
): Promise<SessionCleanupResult> {
  let deleted = 0;
  let batches = 0;
  while (batches < maxBatches) {
    const result = await db.execute(sql`
      DELETE FROM user_tokens
      WHERE id IN (
        SELECT id FROM user_tokens
        WHERE expires_at <= now() OR used_at IS NOT NULL
        LIMIT ${batchSize}
      )`);
    const count = result.rowCount ?? 0;
    batches += 1;
    deleted += count;
    if (count < batchSize) return { deleted, batches, truncated: false };
  }
  return { deleted, batches, truncated: true };
}

/** Delete rate-limit windows that have ended (all are an hour or shorter). */
export async function purgeRateLimitWindows(db: Database): Promise<number> {
  const result = await db.execute<{ n: number }>(sql`select app_purge_rate_limit_windows() as n`);
  return Number(result.rows[0]?.n ?? 0);
}

/**
 * Delete invitations accepted, revoked or expired more than 30 days ago
 * (AUD-037), through the owner-rights purge function: they only name an
 * address and a role. Bounded like the purges above.
 */
export async function purgeFinishedInvitations(
  db: Database,
  { batchSize = 5_000, maxBatches = 20 }: { batchSize?: number; maxBatches?: number } = {},
): Promise<number> {
  let deleted = 0;
  for (let i = 0; i < maxBatches; i += 1) {
    const result = await db.execute<{ n: number }>(
      sql`select app_purge_finished_invitations(${batchSize}) as n`,
    );
    const n = Number(result.rows[0]?.n ?? 0);
    deleted += n;
    if (n < batchSize) break;
  }
  return deleted;
}

/**
 * Delete expired contact-import row data (the raw CSV cells kept for error
 * reports, and abandoned uploads) through the owner-rights purge function,
 * which needs no organisation context. Bounded like the purges above.
 */
export async function purgeExpiredImportRows(
  db: Database,
  { batchSize = 5_000, maxBatches = 100 }: { batchSize?: number; maxBatches?: number } = {},
): Promise<SessionCleanupResult> {
  let deleted = 0;
  let batches = 0;
  while (batches < maxBatches) {
    const result = await db.execute<{ n: number }>(
      sql`select app_purge_expired_import_rows(${batchSize}) as n`,
    );
    const count = Number(result.rows[0]?.n ?? 0);
    batches += 1;
    deleted += count;
    if (count < batchSize) return { deleted, batches, truncated: false };
  }
  return { deleted, batches, truncated: true };
}

/** Hours without progress after which a queued or running import is marked failed. */
export const IMPORT_STALL_HOURS = 6;

/**
 * Fail imports whose job died for good (retries used up, or the job lost), so
 * they release their open-import slot and their rows get purged.
 */
export async function failStalledImports(
  db: Database,
  hours = IMPORT_STALL_HOURS,
): Promise<number> {
  const result = await db.execute<{ n: number }>(
    sql`select app_fail_stalled_imports(${hours}) as n`,
  );
  return Number(result.rows[0]?.n ?? 0);
}

/** Scheduled campaigns still waiting this long after their time are failed (AUD-136). */
export const CAMPAIGN_STALL_HOURS = 2;

/**
 * Fail campaigns whose dispatch never completed (retries exhausted, job
 * expired, worker down), so none stays "scheduled" in the past.
 */
export async function failStalledCampaigns(
  db: Database,
  hours = CAMPAIGN_STALL_HOURS,
): Promise<number> {
  const result = await db.execute<{ n: number }>(
    sql`select app_fail_stalled_campaigns(${hours}) as n`,
  );
  return Number(result.rows[0]?.n ?? 0);
}

/**
 * Clear content of test sends that stalled or failed, and delete rows older
 * than a week (sent ones were emptied already).
 */
export async function purgeOldCampaignTestSends(db: Database, batchSize = 5_000): Promise<number> {
  const result = await db.execute<{ n: number }>(
    sql`select app_purge_old_campaign_test_sends(${batchSize}) as n`,
  );
  return Number(result.rows[0]?.n ?? 0);
}

/** Delete form confirmations a day after they expired or were confirmed (ADR-0014). */
export async function purgeOldFormConfirmations(db: Database, batchSize = 5_000): Promise<number> {
  const result = await db.execute<{ n: number }>(
    sql`select app_purge_old_form_confirmations(${batchSize}) as n`,
  );
  return Number(result.rows[0]?.n ?? 0);
}

/** Delete API request logs and finished webhook deliveries older than the retention (ADR-0015). */
export async function purgeIntegrationLogs(db: Database, batchSize = 5_000): Promise<number> {
  const result = await db.execute<{ n: number }>(
    sql`select app_purge_integration_logs(${INTEGRATION_LIMITS.logRetentionDays}, ${batchSize}) as n`,
  );
  return Number(result.rows[0]?.n ?? 0);
}

/**
 * Delete step details of automation runs that finished more than
 * `AUTOMATION_LIMITS.stepHistoryDays` ago (AUD-202): finished runs are walked
 * in order from where the last call stopped, `batchSize` runs at a time, so
 * old runs are never looked at again. The per-step totals are not lowered.
 * Returns how many runs were covered.
 */
export async function purgeOldAutomationSteps(
  db: Database,
  { batchSize = 2_000, maxBatches = 50 }: { batchSize?: number; maxBatches?: number } = {},
): Promise<number> {
  let runs = 0;
  for (let i = 0; i < maxBatches; i += 1) {
    const result = await db.execute<{ n: number }>(
      sql`select app_purge_automation_steps(${AUTOMATION_LIMITS.stepHistoryDays}, ${batchSize}) as n`,
    );
    const n = Number(result.rows[0]?.n ?? 0);
    runs += n;
    if (n < batchSize) break;
  }
  return runs;
}

/** Campaigns waiting for or in delivery (ids only), across organisations. */
export async function campaignsInDelivery(
  db: Database,
  limit = 1000,
): Promise<Array<{ organisationId: string; campaignId: string }>> {
  const result = await db.execute<{ organisation_id: string; campaign_id: string }>(
    sql`select organisation_id, campaign_id from app_campaigns_in_delivery(${limit})`,
  );
  return result.rows.map((r) => ({ organisationId: r.organisation_id, campaignId: r.campaign_id }));
}

/**
 * Of these campaigns, the ones that already have a delivery job waiting,
 * retrying or running (read from pg-boss's own table).
 */
export async function campaignsWithDeliveryJob(
  db: Database,
  campaignIds: string[],
): Promise<Set<string>> {
  if (campaignIds.length === 0) return new Set();
  const rows = await db.execute<{ key: string }>(sql`
    select distinct singleton_key as key from pgboss.job
    where name = ${QUEUES.campaignDelivery.name}
      and state in ('created', 'retry', 'active')
      and singleton_key in (${sql.join(
        campaignIds.map((id) => sql`${id}`),
        sql`, `,
      )})`);
  return new Set(rows.rows.map((r) => r.key));
}

/** Sending domains due a DNS check (SECURITY DEFINER: no tenant context here). Ids only. */
export async function sendingDomainsDue(
  db: Database,
  limit = 200,
): Promise<Array<{ organisationId: string; domainId: string }>> {
  const rows = await db.execute<{ organisation_id: string; domain_id: string }>(
    sql`select * from app_sending_domains_due(${limit})`,
  );
  return rows.rows.map((r) => ({ organisationId: r.organisation_id, domainId: r.domain_id }));
}
