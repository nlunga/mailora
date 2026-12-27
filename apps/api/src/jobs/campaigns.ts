/**
 * Campaign jobs (ADR-0009).
 *
 * Dispatch: at a campaign's scheduled time, check it again and freeze its
 * recipients and email, moving it to `queued` and queueing its delivery job
 * (ADR-0010), or to `failed` with the reason if it is no longer sendable.
 *
 * Test email: personalise a rendered test for each member it was sent to.
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import { emailsLeft } from '../modules/billing/usage.js';
import {
  AB_LIMITS,
  abSampleSize,
  fillMergeFields,
  personaliseText,
  resolveConditions,
  type MergeFields,
  type MergeValues,
} from '@mailora/shared';
import type { Database, Transaction } from '../db/client.js';
import {
  campaigns,
  campaignTestSends,
  emailDesigns,
  memberships,
  organisations,
  users,
} from '../db/schema/index.js';
import { withTenant } from '../db/tenant.js';
import { recordAudit } from '../lib/audit.js';
import type { Mailer } from '../mail/mailer.js';
import { checkCampaign, type DomainPolicy } from '../modules/campaigns/check.js';
import { freezeRecipients, recipientSelection } from '../modules/campaigns/recipients.js';
import type { CampaignDeliveryJob, CampaignDispatchJob, CampaignTestEmailJob } from './queue.js';

/** Every conditional row kept, without its markers. */
const showEveryRow = (content: string, merge: MergeFields) =>
  resolveConditions(content, merge.nonce, merge.conditions, null);

/** Freezing a large audience is one statement; give it longer than a request gets. */
export const FREEZE_STATEMENT_TIMEOUT_MS = 120_000;

export type DispatchOutcome =
  | { status: 'queued'; recipients: number }
  | { status: 'failed'; reason: string }
  | { status: 'skipped'; reason: string };

/** Queue the campaign's delivery job inside the dispatch transaction. */
export type EnqueueDelivery = (tx: Transaction, job: CampaignDeliveryJob) => Promise<void>;

export async function handleCampaignDispatch(
  db: Database,
  job: CampaignDispatchJob,
  enqueueDelivery?: EnqueueDelivery,
  options: { domainPolicy?: DomainPolicy } = {},
): Promise<DispatchOutcome> {
  return withTenant(db, { organisationId: job.organisationId, userId: null }, async (tx) => {
    const where = and(
      eq(campaigns.organisationId, job.organisationId),
      eq(campaigns.id, job.campaignId),
    );
    const [ref] = await tx.select({ designId: campaigns.designId }).from(campaigns).where(where);
    if (!ref) return { status: 'skipped', reason: 'campaign deleted' };
    // Same lock order as the API: the email, then the campaign.
    const [design] = await tx
      .select({ document: emailDesigns.document })
      .from(emailDesigns)
      .where(
        and(eq(emailDesigns.organisationId, job.organisationId), eq(emailDesigns.id, ref.designId)),
      )
      .for('update');
    const [campaign] = await tx.select().from(campaigns).where(where).for('update');
    if (!campaign || !design) return { status: 'skipped', reason: 'campaign deleted' };
    // Unscheduled, rescheduled, cancelled or already queued: this job is stale.
    if (
      campaign.status !== 'scheduled' ||
      campaign.scheduledAt?.toISOString() !== job.scheduledAt
    ) {
      return { status: 'skipped', reason: 'no longer scheduled for this time' };
    }

    const fail = async (reason: string): Promise<DispatchOutcome> => {
      await tx
        .update(campaigns)
        .set({ status: 'failed', failureReason: reason, updatedAt: new Date() })
        .where(where);
      await recordAudit(tx, {
        organisationId: job.organisationId,
        actorUserId: null,
        action: 'campaign.failed',
        targetType: 'campaign',
        targetId: job.campaignId,
        metadata: { reason },
      });
      return { status: 'failed', reason };
    };

    // Things may have changed since it was scheduled (an audience or segment
    // deleted, a custom field removed, everyone unsubscribed). No separate
    // count under the short interactive timeout: the freeze below counts with
    // a longer one, and nobody matching fails the campaign there (AUD-140).
    const check = await checkCampaign(tx, job.organisationId, campaign, design.document, {
      countRecipients: false,
      domainPolicy: options.domainPolicy,
    });
    if (!check.ready) {
      const errors = check.issues.filter((i) => i.severity === 'error').map((i) => i.message);
      return fail(`Not sent: ${errors.slice(0, 3).join(' ')}`);
    }
    const selection = await recipientSelection(tx, job.organisationId, campaign);
    if ('problems' in selection) {
      return fail(`Not sent: ${selection.problems.map((p) => p.message).join(' ')}`);
    }
    await tx.execute(
      sql`select set_config('statement_timeout', ${String(FREEZE_STATEMENT_TIMEOUT_MS)}, true)`,
    );
    const ab =
      campaign.abTest && campaign.kind === 'regular'
        ? {
            testPercent: campaign.abTest.testPercent,
            versions: campaign.abTest.versions.length + 1,
          }
        : undefined;
    const recipients = await freezeRecipients(
      tx,
      job.organisationId,
      job.campaignId,
      selection,
      ab,
    );
    if (recipients === 0) return fail('Not sent: nobody matched when it was time to send.');
    // The plan's monthly emails (ADR-0016): checked against the frozen count.
    const quota = await emailsLeft(tx, job.organisationId);
    if (recipients > quota.left) {
      await tx.execute(sql`
        delete from campaign_recipients
        where organisation_id = ${job.organisationId} and campaign_id = ${job.campaignId}`);
      return fail(
        `Not sent: it would send ${recipients.toLocaleString('en-ZA')} emails, but ${quota.left.toLocaleString('en-ZA')} were left this month on the ${quota.plan.name} plan. Upgrade or wait for next month, then schedule it again.`,
      );
    }
    // An A/B test (ADR-0027): the sample was chosen with the freeze. Too few
    // people per version says nothing, so the campaign fails instead.
    if (ab) {
      const sample = abSampleSize(recipients, ab.testPercent);
      if (Math.floor(sample / ab.versions) < AB_LIMITS.minPerVersion) {
        await tx.execute(sql`
          delete from campaign_recipients
          where organisation_id = ${job.organisationId} and campaign_id = ${job.campaignId}`);
        return fail(
          `Not sent: only ${recipients.toLocaleString('en-ZA')} people matched, too few for an A/B test of ${ab.versions} versions (at least ${AB_LIMITS.minPerVersion} each in the test). Send without a test, or test with a larger share.`,
        );
      }
    }
    await tx
      .update(campaigns)
      .set({
        status: 'queued',
        queuedAt: new Date(),
        recipientCount: recipients,
        // The wait starts once the sample has been sent (delivery sets it).
        abDecideAt: null,
        abDecidedAt: null,
        abResults: null,
        abWinner: null,
        abWinnerByPerson: false,
        // Delivery renders exactly this, whatever happens to the editable copy.
        sentDocument: design.document,
        updatedAt: new Date(),
      })
      .where(where);
    await recordAudit(tx, {
      organisationId: job.organisationId,
      actorUserId: null,
      action: 'campaign.queued',
      targetType: 'campaign',
      targetId: job.campaignId,
      metadata: ab ? { recipients, abTest: true } : { recipients },
    });
    // Same transaction: a queued campaign always has a delivery job.
    await enqueueDelivery?.(tx, { organisationId: job.organisationId, campaignId: job.campaignId });
    return { status: 'queued', recipients };
  });
}

export interface TestEmailDeps {
  db: Database;
  mailer: Mailer;
  appOrigin: string;
  /** Told about a failed send (the job itself is not retried: at most once). */
  onSendError?: (err: unknown) => void;
}

/** Where test emails' unsubscribe links lead: a page explaining they are tests. */
export const TEST_UNSUBSCRIBE_PATH = '/unsubscribe/test';

/**
 * At most once (AUD-137): the row is claimed (`queued` → `sending`) before
 * anything is sent, so a retry after a crash or error never mails anyone a
 * second time. However sending ends, the rendered content is cleared; the
 * hourly cleanup clears any a crash left behind.
 */
export async function handleCampaignTestEmail(
  deps: TestEmailDeps,
  job: CampaignTestEmailJob,
): Promise<{ sent: number; failed: number } | { skipped: string }> {
  const prepared = await withTenant(
    deps.db,
    { organisationId: job.organisationId, userId: null },
    async (tx) => {
      const [row] = await tx
        .update(campaignTestSends)
        .set({ status: 'sending' })
        .where(
          and(
            eq(campaignTestSends.organisationId, job.organisationId),
            eq(campaignTestSends.id, job.testSendId),
            eq(campaignTestSends.status, 'queued'),
          ),
        )
        .returning();
      if (!row) return null;
      // Only people who are still members receive it.
      const recipients = await tx
        .select({ email: users.email, name: users.name })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(
          and(
            eq(memberships.organisationId, job.organisationId),
            inArray(memberships.userId, row.userIds),
          ),
        );
      const [org] = await tx
        .select({ name: organisations.name })
        .from(organisations)
        .where(eq(organisations.id, job.organisationId));
      return { row, recipients, organisationName: org?.name ?? '' };
    },
  );
  if (!prepared) return { skipped: 'already sent or removed' };
  const { row, recipients, organisationName } = prepared;

  let sent = 0;
  let failed = 0;
  let lastError: unknown = null;
  for (const person of recipients) {
    const [first, ...rest] = person.name.trim().split(/\s+/);
    const values: MergeValues = {
      'contact.email': person.email,
      'contact.first_name': first ?? '',
      'contact.last_name': rest.join(' '),
      'organisation.name': organisationName,
      unsubscribe_url: `${deps.appOrigin}${TEST_UNSUBSCRIBE_PATH}`,
    };
    try {
      if (!row.html || !row.text || !row.merge) throw new Error('Test content missing');
      await deps.mailer.send({
        to: person.email,
        subject: `[Test] ${personaliseText(row.subject || '(no subject)', values)}`,
        // Testers are members, not contacts: they see every conditional row (ADR-0026).
        html: fillMergeFields(showEveryRow(row.html, row.merge), row.merge, values, 'html'),
        text: fillMergeFields(showEveryRow(row.text, row.merge), row.merge, values, 'text'),
      });
      sent += 1;
    } catch (err) {
      failed += 1;
      lastError = err;
    }
  }

  // Done either way: the rendered content is no longer needed.
  await withTenant(deps.db, { organisationId: job.organisationId, userId: null }, (tx) =>
    tx
      .update(campaignTestSends)
      .set({
        status: sent > 0 || failed === 0 ? 'sent' : 'failed',
        sentCount: sent,
        sentAt: new Date(),
        html: null,
        text: null,
        merge: null,
      })
      .where(
        and(
          eq(campaignTestSends.organisationId, job.organisationId),
          eq(campaignTestSends.id, job.testSendId),
        ),
      ),
  );
  if (lastError && deps.onSendError) deps.onSendError(lastError);
  return { sent, failed };
}
