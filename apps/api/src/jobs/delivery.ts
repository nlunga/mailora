/**
 * Campaign delivery (ADR-0010).
 *
 * A `campaigns.deliver` job (one per campaign at a time) works for a slice of
 * time, then queues its own continuation, so campaigns from different
 * organisations take turns and a pause takes effect within seconds.
 *
 * Each run:
 *  1. Moves a queued campaign to `sending`, and marks recipients left
 *     `sending` by an interrupted run as `failed` (`unknown_outcome`): sending
 *     is at most once, never twice.
 *  2. Renders the email once (opaque merge tokens), if not done yet.
 *  3. Repeats: claim a batch of due recipients (`FOR UPDATE SKIP LOCKED`);
 *     for each, just before sending, check it is still allowed to receive it
 *     (campaign still sending, subscribed to the audience, address active,
 *     not on the suppression list, contact not deleted), send at the
 *     configured rate, and record a send (with the provider's message id, so
 *     early bounce events find it) as soon as the provider answers.
 *  4. When nobody is left to send to, completes the campaign.
 *
 * A run stops taking recipients when its time slice ends or the worker is
 * shutting down, and puts back everyone it had not reached, so a shutdown
 * costs at most the messages in flight.
 *
 * Provider trouble never fails recipients wholesale: a systemic refusal, or a
 * batch the provider refused or could not take at all, pauses the campaign
 * (or backs off and tries again) with the affected recipients put back.
 * Throttling backs off without counting against anyone.
 */
import { bounceReturnPath } from '../delivery/bounce-address.js';
import { and, eq, sql } from 'drizzle-orm';
import { addEmailsSent, emailsLeft } from '../modules/billing/usage.js';
import { RenderPoolError } from '@mailora/email';
import {
  DELIVERY_LIMITS,
  RESERVED_FIELD_KEYS,
  transactionalMergeTags,
  emailDomain,
  fillMergeFields,
  personaliseText,
  type EmailDocument,
  type MergeFields,
  type MergeValues,
  type RecipientFailure,
} from '@mailora/shared';
import type { RenderResult } from '@mailora/email';
import type { Database, Transaction } from '../db/client.js';
import {
  campaignContents,
  campaignLinks,
  campaignRecipients,
  campaigns,
  customFields,
  organisations,
} from '../db/schema/index.js';
import { withTenant } from '../db/tenant.js';
import { normaliseMessageId } from '../delivery/message-id.js';
import type { DeliveryMessage, DeliveryProvider, SendOutcome } from '../delivery/providers.js';
import {
  signUnsubscribeToken,
  unsubscribeOneClickUrl,
  unsubscribePageUrl,
} from '../delivery/unsubscribe-token.js';
import { dkimKeyContext } from '../delivery/dkim.js';
import { trackingOrigin } from '../delivery/tracking-host.js';
import { personaliseTracking, prepareTracking, signTrackingToken } from '../delivery/tracking.js';
import { emitWebhookEvents } from '../modules/webhooks/emit.js';
import { recordAudit } from '../lib/audit.js';
import { markCampaignChanged } from '../modules/analytics/dirty.js';
import { abRate, abResults, chooseAbWinner, pickAbWinner } from '../modules/campaigns/ab.js';
import type { SecretBox } from '../lib/secret-box.js';
import type { DomainPolicy } from '../modules/campaigns/check.js';
import { readyDomainForSender } from '../modules/domains/service.js';
import { organisationMergeTags } from '../modules/campaigns/check.js';

export interface CampaignDeliveryJob {
  organisationId: string;
  campaignId: string;
  /** Consecutive runs in which the provider took nothing (backing off). */
  outages?: number;
}

export interface DeliverySettings {
  batchSize: number;
  concurrency: number;
  /** How long one run sends before handing over to the next job. */
  sliceMs: number;
  /** A recipient claimed longer ago than this was interrupted mid-send. */
  staleClaimMs: number;
}

export const DEFAULT_DELIVERY_SETTINGS: DeliverySettings = {
  batchSize: 50,
  concurrency: 4,
  sliceMs: 30_000,
  staleClaimMs: 20 * 60_000,
};

/**
 * A batch in which the provider took nothing and this many failed temporarily
 * (or all of a smaller batch, from 2) is an outage.
 */
export const OUTAGE_MIN_FAILURES = 5;
/**
 * A batch in which the provider took nothing and refused this many (or all of
 * a smaller batch, from 3) pauses the campaign.
 */
export const REFUSAL_PAUSE_THRESHOLD = 10;
/** Back off this many times (about 30 minutes in all) before pausing for an outage. */
export const MAX_OUTAGES = 6;

export interface Renderer {
  render(
    doc: EmailDocument,
    options: { mergeTags: Set<string>; title?: string; socialIconBaseUrl?: string },
  ): Promise<Pick<RenderResult, 'html' | 'text' | 'merge'>>;
}

export interface RateLimiter {
  take(): Promise<void>;
}

/** Evenly spaced sends: at most `perSecond`, no bursts. */
export function createRateLimiter(
  perSecond: number,
  now: () => number = Date.now,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): RateLimiter {
  const gap = 1000 / perSecond;
  let next = 0;
  return {
    async take() {
      const t = now();
      const slot = Math.max(t, next);
      next = slot + gap;
      if (slot > t) await sleep(slot - t);
    },
  };
}

export interface DeliveryDeps {
  db: Database;
  provider: DeliveryProvider;
  renderer: Renderer;
  limiter: RateLimiter;
  appOrigin: string;
  unsubscribeSecret: string;
  socialIconBaseUrl?: string;
  settings?: Partial<DeliverySettings>;
  /** Queue the next run (deduplicated per campaign). */
  enqueue: (job: CampaignDeliveryJob, startAfter?: Date) => Promise<void>;
  /** Aborted when the worker shuts down: stop taking recipients and put the rest back. */
  signal?: AbortSignal;
  /** `require`: send only from a verified sending domain, DKIM-signed (ADR-0011). */
  domainPolicy: DomainPolicy;
  /** Opens sending domains' DKIM private keys. */
  secretBox: SecretBox;
  /** The bounce mailbox's address: each message's envelope sender is signed from it (ADR-0031). */
  bounceAddress?: string;
}

export type DeliveryRunOutcome =
  | { status: 'skipped'; reason: string }
  | { status: 'completed'; sent: number; failed: number; skipped: number }
  /** An automation's email with nobody left to send to: it waits for the next contact (ADR-0013). */
  | { status: 'idle'; sent: number; failed: number; skipped: number }
  | { status: 'paused'; reason: string; sent: number }
  | {
      status: 'continuing';
      sent: number;
      failed: number;
      skipped: number;
      waitSeconds?: number;
      /** The provider asked us to slow down (the rate may be set too high). */
      throttled?: boolean;
    }
  | { status: 'failed'; reason: string };

type Campaign = typeof campaigns.$inferSelect;

interface Content {
  html: string;
  text: string;
  merge: MergeFields;
  /** When it was stored: a transactional email's run stops if a newer one replaced it. */
  createdAt: Date;
}

interface Recipient {
  id: number;
  contactId: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  attributes: Record<string, unknown>;
  attempts: number;
  /** The A/B version (ADR-0027); null outside tests. */
  variant: number | null;
  /** A transactional email's data from its request (ADR-0028). */
  data: Record<string, string | number | boolean | null> | null;
}

interface Claimed {
  id: number;
  attempts: number;
}

type Result =
  | { id: number; kind: 'sent'; messageId: string | null }
  | { id: number; kind: 'refused'; code: string }
  | { id: number; kind: 'temporary'; code: string; attempts: number }
  /** May have been sent: never retried. */
  | { id: number; kind: 'unknown'; code: string }
  /** Put back as if never tried (outage, throttling, systemic refusal, or not reached). */
  | { id: number; kind: 'release' };

const scope = (job: CampaignDeliveryJob) =>
  and(eq(campaigns.organisationId, job.organisationId), eq(campaigns.id, job.campaignId));

const tenant = (deps: DeliveryDeps, job: CampaignDeliveryJob) => ({
  run: <T>(fn: (tx: Transaction) => Promise<T>) =>
    withTenant(deps.db, { organisationId: job.organisationId, userId: null }, fn),
});

export async function handleCampaignDelivery(
  deps: DeliveryDeps,
  job: CampaignDeliveryJob,
): Promise<DeliveryRunOutcome> {
  const settings = { ...DEFAULT_DELIVERY_SETTINGS, ...deps.settings };
  const t = tenant(deps, job);
  const startedAt = Date.now();

  // 1. Start (or continue) and recover interrupted claims.
  const start = await t.run(async (tx) => {
    const [campaign] = await tx.select().from(campaigns).where(scope(job)).for('update');
    if (!campaign) return { skip: 'campaign deleted' } as const;
    // An RSS campaign sends nothing itself: its issues are ordinary campaigns (ADR-0029).
    if (campaign.kind === 'rss')
      return { skip: 'an RSS campaign sends through its issues' } as const;
    if (campaign.status !== 'queued' && campaign.status !== 'sending') {
      return { skip: `campaign is ${campaign.status}` } as const;
    }
    if (campaign.status === 'queued') {
      const first = campaign.startedAt === null;
      await tx
        .update(campaigns)
        .set({
          status: 'sending',
          startedAt: campaign.startedAt ?? new Date(),
          pausedAt: null,
          pauseReason: null,
          pauseCause: null,
          updatedAt: new Date(),
        })
        .where(scope(job));
      if (first) {
        await recordAudit(tx, {
          organisationId: job.organisationId,
          actorUserId: null,
          action: 'campaign.sending',
          targetType: 'campaign',
          targetId: job.campaignId,
          metadata: { recipients: campaign.recipientCount },
        });
      }
    }
    // At most once: a recipient claimed by a run that never recorded the
    // outcome may or may not have been sent. Never send it again.
    await tx.execute(sql`
      update ${campaignRecipients}
      set status = 'failed', failure = 'unknown_outcome', claimed_at = null, data = null
      where organisation_id = ${job.organisationId}
        and campaign_id = ${job.campaignId}
        and status = 'sending'
        and claimed_at < now() - make_interval(secs => ${settings.staleClaimMs / 1000})`);
    const [content] = await tx
      .select({
        html: campaignContents.html,
        text: campaignContents.text,
        merge: campaignContents.merge,
        createdAt: campaignContents.createdAt,
      })
      .from(campaignContents)
      .where(
        and(
          eq(campaignContents.organisationId, job.organisationId),
          eq(campaignContents.campaignId, job.campaignId),
        ),
      );
    const known = content ? null : await organisationMergeTags(tx, job.organisationId);
    // A transactional email's {{data.<key>}} tags are filled from each request (ADR-0028).
    const mergeTags =
      known && campaign.kind === 'transactional'
        ? transactionalMergeTags(known, campaign.dataFields)
        : known;
    const fields = await tx
      .select({ id: customFields.id, key: customFields.key })
      .from(customFields)
      .where(eq(customFields.organisationId, job.organisationId));
    const [org] = await tx
      .select({ name: organisations.name })
      .from(organisations)
      .where(eq(organisations.id, job.organisationId));
    // The sending domain is checked on every run: one whose DKIM record
    // disappeared stops the campaign rather than sending unsigned mail.
    const signing = await readyDomainForSender(tx, job.organisationId, campaign.fromEmail);
    if (!signing && deps.domainPolicy === 'require') {
      await pauseCampaign(
        tx,
        job,
        `Paused: ${emailDomain(campaign.fromEmail)} is no longer a verified sending domain. Fix it under Deliverability, then resume.`,
        'sending_domain',
      );
      return { skip: 'sending domain not verified' } as const;
    }
    return {
      signing: signing ?? null,
      campaign,
      content: content ?? null,
      mergeTags,
      fields,
      organisationName: org?.name ?? '',
    } as const;
  });
  if ('skip' in start) return { status: 'skipped', reason: start.skip ?? 'not sendable' };
  const { campaign, fields, organisationName } = start;
  const dkim: DeliveryMessage['dkim'] = start.signing
    ? {
        domainName: start.signing.domain,
        keySelector: start.signing.dkimSelector,
        privateKey: deps.secretBox.open(
          start.signing.dkimPrivateKeyEnc,
          dkimKeyContext(start.signing.organisationId, start.signing.id),
        ),
      }
    : undefined;

  // 2. Render once.
  let content: Content | null = start.content;
  if (!content) {
    const rendered = await renderContent(deps, campaign, start.mergeTags ?? new Set());
    if ('failed' in rendered) {
      // A transactional email (ADR-0028) may have sent many messages already
      // and its app keeps sending requests: pause it to be fixed, never fail it.
      if (campaign.kind === 'transactional') {
        const reason =
          'Paused: the email could not be prepared for sending. Change it, then resume; requests are kept meanwhile.';
        await t.run((tx) => pauseCampaign(tx, job, reason, 'content'));
        return { status: 'paused', reason: 'content', sent: 0 };
      }
      const reason =
        'Not sent: the email could not be prepared for sending. Duplicate it to try again.';
      await t.run((tx) => failCampaign(tx, job, reason));
      return { status: 'failed', reason };
    }
    const stored = await t.run(async (tx) => {
      // Under the campaign's row lock, which changing a paused transactional
      // email also takes: a render of a version that has since been replaced
      // is never stored (ADR-0028).
      const [current] = await tx
        .select({
          same: sql<boolean>`${campaigns.sentDocument} = ${JSON.stringify(campaign.sentDocument)}::jsonb`,
        })
        .from(campaigns)
        .where(scope(job))
        .for('share');
      if (!current?.same) return null;
      const [existing] = await tx
        .select({
          html: campaignContents.html,
          text: campaignContents.text,
          merge: campaignContents.merge,
          createdAt: campaignContents.createdAt,
        })
        .from(campaignContents)
        .where(
          and(
            eq(campaignContents.organisationId, job.organisationId),
            eq(campaignContents.campaignId, job.campaignId),
          ),
        );
      // Another run stored it first: send what it stored.
      if (existing) return existing;
      // Engagement tracking (ADR-0012): number the links and mark where the
      // open image goes. A URL numbered by an earlier version keeps its number.
      const known = await tx
        .select({ idx: campaignLinks.idx, url: campaignLinks.url })
        .from(campaignLinks)
        .where(
          and(
            eq(campaignLinks.organisationId, job.organisationId),
            eq(campaignLinks.campaignId, job.campaignId),
          ),
        );
      const tracked = prepareTracking(rendered.html, {
        trackOpens: campaign.trackOpens,
        trackClicks: campaign.trackClicks,
        known: new Map(known.map((l) => [l.url, l.idx])),
      });
      const [row] = await tx
        .insert(campaignContents)
        .values({
          organisationId: job.organisationId,
          campaignId: job.campaignId,
          html: tracked.html,
          text: rendered.text,
          merge: rendered.merge,
        })
        .returning({ createdAt: campaignContents.createdAt });
      if (tracked.added.length > 0) {
        await tx.insert(campaignLinks).values(
          tracked.added.map(({ idx, url }) => ({
            organisationId: job.organisationId,
            campaignId: job.campaignId,
            idx,
            url,
          })),
        );
      }
      return {
        html: tracked.html,
        text: rendered.text,
        merge: rendered.merge,
        createdAt: row!.createdAt,
      };
    });
    if (!stored) return { status: 'skipped', reason: 'the email changed while it was prepared' };
    content = stored;
  }

  const context: MessageContext = {
    deps,
    job,
    campaign,
    content,
    organisationName,
    fieldKeys: fields.map((f) => [f.id, f.key] as const),
    dkim,
    trackingOrigin: trackingOrigin(deps.appOrigin, start.signing),
  };
  const totals = { sent: 0, failed: 0, skipped: 0 };
  const deadline = startedAt + settings.sliceMs;
  let processed = 0;

  // 3. Send in batches until the slice is used up (at least one recipient per
  // run, so every run makes progress) or the worker stops.
  for (;;) {
    if (deps.signal?.aborted || (processed > 0 && Date.now() >= deadline)) break;
    const claim = await t.run(async (tx) => {
      // Suspended by a platform administrator (ADR-0017): stop, and carry on
      // only when the organisation is reactivated.
      const [org] = await tx
        .select({ status: organisations.status })
        .from(organisations)
        .where(eq(organisations.id, job.organisationId));
      if (org?.status !== 'active') {
        await pauseCampaign(tx, job, SUSPENDED_REASON, 'suspended');
        return { suspended: true } as const;
      }
      // The plan's monthly emails (ADR-0016): claim no more than are left.
      // Campaigns sending at once can each overshoot by at most one batch.
      const quota = await emailsLeft(tx, job.organisationId);
      if (quota.left <= 0) {
        await pauseCampaign(tx, job, planLimitReason(quota.plan.name), 'plan_limit');
        return { planLimit: true } as const;
      }
      return claimBatch(
        tx,
        job,
        Math.min(settings.batchSize, quota.left),
        campaign.kind === 'transactional' ? content.createdAt : null,
      );
    });
    if ('planLimit' in claim) {
      return { status: 'paused', reason: 'plan_limit', sent: totals.sent };
    }
    if ('suspended' in claim) {
      return { status: 'paused', reason: 'suspended', sent: totals.sent };
    }
    if ('stopped' in claim) return { status: 'skipped', reason: claim.stopped };
    if (claim.claimed.length === 0) {
      return finishOrWait(deps, job, totals, settings.staleClaimMs);
    }

    const batch = await sendBatch(context, claim.claimed, {
      concurrency: settings.concurrency,
      shouldStop: () => deps.signal?.aborted === true || (processed > 0 && Date.now() >= deadline),
      onProcessed: () => {
        processed += 1;
      },
    });
    totals.sent += batch.sent;
    totals.skipped += batch.skipped;
    totals.failed += batch.unknown;
    const { held } = batch;
    const refused = held.filter((r) => r.kind === 'refused');
    const temporary = held.filter((r) => r.kind === 'temporary');

    if (batch.stop?.kind === 'campaign') {
      // Paused, cancelled or deleted meanwhile: settle what was tried, put back the rest.
      await t.run((tx) => recordResults(tx, job, [...held, ...batch.unreached.map(release)]));
      return { status: 'skipped', reason: batch.stop.reason };
    }
    if (batch.stop?.kind === 'systemic') {
      const code = batch.stop.code;
      await t.run(async (tx) => {
        await recordResults(tx, job, [...held, ...batch.unreached.map(release)]);
        await pauseCampaign(tx, job, systemicReason(code));
      });
      return { status: 'paused', reason: code, sent: totals.sent };
    }
    const refusalThreshold = Math.min(REFUSAL_PAUSE_THRESHOLD, Math.max(3, claim.claimed.length));
    if (batch.sent === 0 && refused.length >= refusalThreshold) {
      // Every message refused: almost certainly the sender or the account,
      // not the recipients. Put them back and let a person look.
      const code = refused[0]?.code ?? 'refused';
      await t.run(async (tx) => {
        await recordResults(tx, job, [
          ...held.map((r) => (r.kind === 'refused' ? release(r) : r)),
          ...batch.unreached.map(release),
        ]);
        await pauseCampaign(
          tx,
          job,
          `Paused: the email provider refused every message in a row (${code}). Check the sender address and the provider's settings, then resume.`,
        );
      });
      return { status: 'paused', reason: code, sent: totals.sent };
    }
    const outageThreshold = Math.max(2, Math.min(OUTAGE_MIN_FAILURES, claim.claimed.length));
    const outage = batch.sent === 0 && temporary.length + batch.unknown >= outageThreshold;
    const throttled = batch.stop?.kind === 'throttled';
    if (outage || throttled) {
      // The provider took nothing, or asked us to slow down: not these
      // recipients' fault. Temporary failures are put back uncounted (refusals
      // and unknown outcomes stand); back off and try again.
      const outages = batch.sent > 0 ? 1 : (job.outages ?? 0) + 1;
      const settledBack = [
        ...held.map((r) => (r.kind === 'temporary' ? release(r) : r)),
        ...batch.unreached.map(release),
      ];
      totals.failed += refused.length;
      if (outages > MAX_OUTAGES) {
        await t.run(async (tx) => {
          await recordResults(tx, job, settledBack);
          await pauseCampaign(
            tx,
            job,
            throttled
              ? 'Paused: the email provider kept asking Mailora to slow down for about 30 minutes without accepting messages. Check the sending rate and the provider account, then resume.'
              : 'Paused: the email provider has not accepted any messages for about 30 minutes. Resume when it is working again.',
          );
        });
        return { status: 'paused', reason: 'provider unavailable', sent: totals.sent };
      }
      await t.run((tx) => recordResults(tx, job, settledBack));
      const waitSeconds = Math.min((throttled ? 30 : 60) * 2 ** (outages - 1), 15 * 60);
      await deps.enqueue({ ...job, outages }, new Date(Date.now() + waitSeconds * 1000));
      return { status: 'continuing', ...totals, waitSeconds, ...(throttled ? { throttled } : {}) };
    }

    await t.run((tx) => recordResults(tx, job, [...held, ...batch.unreached.map(release)]));
    totals.failed +=
      refused.length +
      temporary.filter((r) => r.kind === 'temporary' && r.attempts >= DELIVERY_LIMITS.maxAttempts)
        .length;
    if (batch.sent > 0) job = { ...job, outages: 0 };
  }

  await deps.enqueue({ ...job, outages: job.outages ?? 0 });
  return { status: 'continuing', ...totals };
}

async function renderContent(
  deps: DeliveryDeps,
  campaign: Campaign,
  mergeTags: Set<string>,
): Promise<Omit<Content, 'createdAt'> | { failed: true }> {
  if (!campaign.sentDocument) return { failed: true };
  try {
    const result = await deps.renderer.render(campaign.sentDocument, {
      mergeTags,
      title: campaign.subject || undefined,
      socialIconBaseUrl: deps.socialIconBaseUrl,
    });
    return { html: result.html, text: result.text, merge: result.merge };
  } catch (err) {
    // Busy or slow: let the job retry. A document that cannot render is final.
    if (err instanceof RenderPoolError && err.code === 'RENDER_FAILED') return { failed: true };
    throw err;
  }
}

async function claimBatch(
  tx: Transaction,
  job: CampaignDeliveryJob,
  batchSize: number,
  /** A transactional email's content this run sends: stop if it was replaced. */
  contentStamp: Date | null = null,
): Promise<{ stopped: string } | { claimed: Claimed[] }> {
  // Shares the row lock the API takes to pause or cancel: a claim happens
  // entirely before or entirely after a pause.
  const [campaign] = await tx
    .select({ status: campaigns.status, abWinner: campaigns.abWinner })
    .from(campaigns)
    .where(scope(job))
    .for('share');
  if (!campaign) return { stopped: 'campaign deleted' };
  if (campaign.status !== 'sending') return { stopped: `campaign is ${campaign.status}` };
  // Changed while paused and resumed during this run (ADR-0028): the next run
  // sends the new version.
  if (contentStamp) {
    const [current] = await tx
      .select({ createdAt: campaignContents.createdAt })
      .from(campaignContents)
      .where(
        and(
          eq(campaignContents.organisationId, job.organisationId),
          eq(campaignContents.campaignId, job.campaignId),
        ),
      );
    if (current?.createdAt.getTime() !== contentStamp.getTime()) {
      return { stopped: 'the email changed' };
    }
  }

  const claimed = await tx.execute<{ id: string | number; attempts: number }>(sql`
    with batch as (
      select id from ${campaignRecipients}
      where organisation_id = ${job.organisationId}
        and campaign_id = ${job.campaignId}
        and status = 'pending'
        and (next_attempt_at is null or next_attempt_at <= now())
      order by id
      limit ${batchSize}
      for update skip locked
    )
    update ${campaignRecipients} r
    set status = 'sending', claimed_at = now(), attempts = r.attempts + 1
    from batch
    where r.id = batch.id
    returning r.id, r.attempts`);
  // Once an A/B test has its winner (ADR-0027), the held recipients are
  // claimed like waiting ones, a batch at a time, and given the winning
  // version as they are: nothing rewrites them all at once.
  const room = batchSize - claimed.rows.length;
  if (campaign.abWinner !== null && room > 0) {
    const held = await tx.execute<{ id: string | number; attempts: number }>(sql`
      with batch as (
        select id from ${campaignRecipients}
        where organisation_id = ${job.organisationId}
          and campaign_id = ${job.campaignId}
          and status = 'held'
        order by id
        limit ${room}
        for update skip locked
      )
      update ${campaignRecipients} r
      set status = 'sending', claimed_at = now(), attempts = r.attempts + 1,
          variant = ${campaign.abWinner}
      from batch
      where r.id = batch.id
      returning r.id, r.attempts`);
    claimed.rows.push(...held.rows);
  }
  return {
    claimed: claimed.rows
      .map((r) => ({ id: Number(r.id), attempts: r.attempts }))
      .sort((a, b) => a.id - b.id),
  };
}

/**
 * Just before sending: is the campaign still sending, and may this person
 * still receive it? Anyone who unsubscribed, bounced, complained, was
 * suppressed or deleted since the campaign was queued is skipped here.
 */
async function prepareRecipient(
  tx: Transaction,
  job: CampaignDeliveryJob,
  claimed: Claimed,
): Promise<
  { gone: true } | { stop: string } | { skipped: RecipientFailure } | { recipient: Recipient }
> {
  const [row] = await tx
    .execute<{
      campaign_status: string | null;
      contact_id: string | null;
      email: string | null;
      first_name: string | null;
      last_name: string | null;
      attributes: Record<string, unknown> | null;
      email_status: string | null;
      subscribed: boolean;
      suppressed: boolean;
      variant: number | null;
      kind: string;
      data: Record<string, string | number | boolean | null> | null;
    }>(
      sql`
    select k.status as campaign_status, c.id as contact_id, c.email, c.first_name, c.last_name,
      c.attributes, c.email_status, r.variant, k.kind, r.data,
      exists (
        select 1 from audience_memberships m
        where m.organisation_id = ${job.organisationId}
          and m.audience_id = k.audience_id
          and m.contact_id = c.id
          and m.status = 'subscribed'
      ) as subscribed,
      exists (
        select 1 from suppressed_addresses s
        where s.organisation_id = ${job.organisationId}
          and s.email_hash = encode(sha256(convert_to(c.email, 'UTF8')), 'hex')
      ) as suppressed
    from ${campaignRecipients} r
    join campaigns k on k.organisation_id = r.organisation_id and k.id = r.campaign_id
    left join contacts c on c.organisation_id = r.organisation_id and c.id = r.contact_id
    where r.organisation_id = ${job.organisationId}
      and r.campaign_id = ${job.campaignId}
      and r.id = ${claimed.id}::bigint
      and r.status = 'sending'`,
    )
    .then((r) => r.rows);
  // Settled meanwhile (cannot happen while runs never overlap): leave it alone.
  if (!row) return { gone: true };
  if (row.campaign_status !== 'sending') return { stop: `campaign is ${row.campaign_status}` };
  const failure: RecipientFailure | null =
    !row.contact_id || !row.email
      ? 'contact_deleted'
      : row.email_status !== 'active'
        ? 'not_active'
        : row.suppressed
          ? 'suppressed'
          : // A transactional email goes to whoever it was sent to, subscribed or
            // not; bounced, complained and suppressed addresses are still skipped.
            !row.subscribed && row.kind !== 'transactional'
            ? 'unsubscribed'
            : null;
  if (failure) {
    await tx.execute(sql`
      update ${campaignRecipients} r
      set status = 'skipped', failure = ${failure}, claimed_at = null, attempts = r.attempts - 1,
          data = null
      where r.organisation_id = ${job.organisationId} and r.id = ${claimed.id}::bigint
        and r.status = 'sending'`);
    return { skipped: failure };
  }
  return {
    recipient: {
      id: claimed.id,
      contactId: row.contact_id!,
      email: row.email!,
      firstName: row.first_name,
      lastName: row.last_name,
      attributes: row.attributes ?? {},
      attempts: claimed.attempts,
      variant: row.variant === null ? null : Number(row.variant),
      data: row.data,
    },
  };
}

interface MessageContext {
  deps: DeliveryDeps;
  job: CampaignDeliveryJob;
  campaign: Campaign;
  content: Content;
  organisationName: string;
  fieldKeys: ReadonlyArray<readonly [string, string]>;
  dkim?: DeliveryMessage['dkim'];
  /** Where tracked links point (ADR-0037); Mailora's own origin when absent. */
  trackingOrigin?: string;
}

function attributeText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  return null;
}

/** The personalised message for one recipient. Exported for tests. */
export function buildMessage(ctx: MessageContext, recipient: Recipient): DeliveryMessage {
  const { deps, job, campaign, content } = ctx;
  const token = signUnsubscribeToken(deps.unsubscribeSecret, {
    organisationId: job.organisationId,
    campaignId: job.campaignId,
    contactId: recipient.contactId,
  });
  const values: Record<string, string | null> = {
    'contact.email': recipient.email,
    'contact.first_name': recipient.firstName,
    'contact.last_name': recipient.lastName,
    'organisation.name': ctx.organisationName,
    unsubscribe_url: unsubscribePageUrl(deps.appOrigin, token),
  };
  for (const [id, key] of ctx.fieldKeys) {
    // A custom field made before these keys were reserved never shadows the contact's own.
    if (RESERVED_FIELD_KEYS.has(key)) continue;
    values[`contact.${key}`] = attributeText(recipient.attributes[id]);
  }
  if (campaign.kind === 'transactional') {
    for (const key of campaign.dataFields) {
      values[`data.${key}`] = attributeText(recipient.data?.[key]);
    }
  }
  const merge: MergeValues = values;
  // An A/B version after A replaces the subject, and the sender name if it has one.
  const version = recipient.variant ? campaign.abTest?.versions[recipient.variant - 1] : undefined;
  return {
    from: { name: version?.fromName || campaign.fromName, address: campaign.fromEmail },
    replyTo: campaign.replyTo || undefined,
    to: recipient.email,
    subject: personaliseText(version?.subject || campaign.subject, merge),
    // Tracking links first, so nothing in a contact's data can become one.
    html: fillMergeFields(
      personaliseTracking(
        content.html,
        ctx.trackingOrigin ?? deps.appOrigin,
        signTrackingToken(deps.unsubscribeSecret, {
          organisationId: job.organisationId,
          campaignId: job.campaignId,
          recipientId: recipient.id,
        }),
      ),
      content.merge,
      merge,
      'html',
    ),
    text: fillMergeFields(content.text, content.merge, merge, 'text'),
    headers: {
      // RFC 8058 one-click unsubscribe: mail clients POST to this URL. Not on
      // a transactional email (a receipt, a reset link): there is no list.
      ...(campaign.kind === 'transactional'
        ? {}
        : {
            'List-Unsubscribe': `<${unsubscribeOneClickUrl(deps.appOrigin, token)}>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          }),
      // Lets mailbox providers group complaints by campaign (ids only).
      'Feedback-ID': `${job.campaignId}:${job.organisationId}:mailora`,
    },
    ...(ctx.dkim ? { dkim: ctx.dkim } : {}),
    ...(deps.bounceAddress
      ? {
          returnPath: bounceReturnPath(
            deps.bounceAddress,
            deps.unsubscribeSecret,
            recipient.id,
            recipient.email,
          ),
        }
      : {}),
  };
}

type HeldResult = Extract<Result, { kind: 'refused' | 'temporary' }>;

interface BatchOutcome {
  sent: number;
  skipped: number;
  /** Recorded as `unknown_outcome` (may have been sent). */
  unknown: number;
  /** Refused and temporary results, recorded by the caller once it knows whether to pause. */
  held: HeldResult[];
  /** Claimed but never tried: put back. */
  unreached: Claimed[];
  stop:
    | { kind: 'systemic'; code: string }
    | { kind: 'throttled'; code: string }
    | { kind: 'outage' }
    | { kind: 'refusals' }
    | { kind: 'campaign'; reason: string }
    | { kind: 'deadline' }
    | null;
}

/**
 * Send to claimed recipients, `concurrency` at a time. Sends and unknown
 * outcomes are recorded at once (a provider event can arrive within a second);
 * refusals and temporary failures are returned for the caller to settle.
 */
async function sendBatch(
  ctx: MessageContext,
  claimed: Claimed[],
  options: { concurrency: number; shouldStop: () => boolean; onProcessed: () => void },
): Promise<BatchOutcome> {
  const { deps, job } = ctx;
  const t = tenant(deps, job);
  const out: BatchOutcome = {
    sent: 0,
    skipped: 0,
    unknown: 0,
    held: [],
    unreached: [],
    stop: null,
  };
  const done = new Set<number>();
  let next = 0;
  let failuresInARow = 0;
  let refusalsInARow = 0;
  const refusalStop = Math.min(REFUSAL_PAUSE_THRESHOLD, Math.max(3, claimed.length));

  const finish = (id: number) => {
    done.add(id);
    options.onProcessed();
  };

  const worker = async () => {
    while (out.stop === null && next < claimed.length) {
      if (options.shouldStop()) {
        out.stop ??= { kind: 'deadline' };
        break;
      }
      const item = claimed[next++]!;
      const prepared = await t.run((tx) => prepareRecipient(tx, job, item));
      if ('gone' in prepared) {
        done.add(item.id);
        continue;
      }
      if ('stop' in prepared) {
        out.stop ??= { kind: 'campaign', reason: prepared.stop };
        break;
      }
      if ('skipped' in prepared) {
        out.skipped += 1;
        finish(item.id);
        continue;
      }
      await deps.limiter.take();
      // Stopped while waiting for a slot: not sent, put back below.
      if (out.stop !== null) break;
      let outcome: SendOutcome;
      try {
        outcome = await deps.provider.send(buildMessage(ctx, prepared.recipient));
      } catch {
        // Adapters classify provider errors; reaching here is a bug after the
        // message may have gone: never retry it.
        outcome = { ok: false, kind: 'unknown', code: 'internal' };
      }
      finish(item.id);
      if (outcome.ok) {
        out.sent += 1;
        failuresInARow = 0;
        refusalsInARow = 0;
        await t.run((tx) =>
          recordResults(tx, job, [
            { id: item.id, kind: 'sent', messageId: normaliseMessageId(outcome.messageId) },
          ]),
        );
        continue;
      }
      switch (outcome.kind) {
        case 'systemic':
          done.delete(item.id);
          out.stop = { kind: 'systemic', code: outcome.code };
          break;
        case 'throttled':
          done.delete(item.id);
          out.stop = { kind: 'throttled', code: outcome.code };
          break;
        case 'unknown':
          out.unknown += 1;
          failuresInARow += 1;
          await t.run((tx) =>
            recordResults(tx, job, [{ id: item.id, kind: 'unknown', code: outcome.code }]),
          );
          break;
        case 'refused':
          refusalsInARow += 1;
          failuresInARow = 0;
          out.held.push({ id: item.id, kind: 'refused', code: outcome.code });
          break;
        case 'temporary':
          failuresInARow += 1;
          out.held.push({
            id: item.id,
            kind: 'temporary',
            code: outcome.code,
            attempts: item.attempts,
          });
          break;
      }
      // Nothing accepted yet and a run of failures: stop trying this batch.
      if (out.sent === 0 && out.stop === null) {
        if (failuresInARow >= OUTAGE_MIN_FAILURES) out.stop = { kind: 'outage' };
        else if (refusalsInARow >= refusalStop) out.stop = { kind: 'refusals' };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, options.concurrency) }, worker));
  out.unreached = claimed.filter((c) => !done.has(c.id));
  return out;
}

const release = (r: { id: number }): Result => ({ id: r.id, kind: 'release' });

function systemicReason(code: string): string {
  return `Paused: the email provider refused to send (${code}). Check the provider's settings and the sender address, then resume.`;
}

/** Record a batch's outcomes in one statement. */
async function recordResults(tx: Transaction, job: CampaignDeliveryJob, results: Result[]) {
  if (results.length === 0) return;
  const now = Date.now();
  const rows = results.map((r) => {
    switch (r.kind) {
      case 'sent':
        return sql`(${r.id}::bigint, 'sent'::text, null::text, ${r.messageId}::text, null::timestamptz, 0)`;
      case 'refused':
        return sql`(${r.id}::bigint, 'failed'::text, 'refused_by_provider'::text, null::text, null::timestamptz, 0)`;
      case 'temporary': {
        if (r.attempts >= DELIVERY_LIMITS.maxAttempts) {
          return sql`(${r.id}::bigint, 'failed'::text, 'gave_up'::text, null::text, null::timestamptz, 0)`;
        }
        const delays = DELIVERY_LIMITS.retryDelaysSeconds;
        const delay = delays[Math.min(r.attempts - 1, delays.length - 1)] ?? 60;
        const at = new Date(now + delay * 1000).toISOString();
        return sql`(${r.id}::bigint, 'pending'::text, null::text, null::text, ${at}::timestamptz, 0)`;
      }
      case 'unknown':
        return sql`(${r.id}::bigint, 'failed'::text, 'unknown_outcome'::text, null::text, null::timestamptz, 0)`;
      case 'release':
        return sql`(${r.id}::bigint, 'pending'::text, null::text, null::text, null::timestamptz, 1)`;
    }
  });
  const updated = await tx.execute<{ status: string }>(sql`
    update ${campaignRecipients} r
    set status = v.status,
        failure = v.failure,
        provider_message_id = coalesce(v.message_id, r.provider_message_id),
        sent_at = case when v.status = 'sent' then now() else r.sent_at end,
        next_attempt_at = v.next_attempt_at,
        attempts = r.attempts - v.uncount,
        claimed_at = null,
        -- A transactional message's data is kept only until it is settled.
        data = case when v.status = 'pending' then r.data end
    from (values ${sql.join(rows, sql`, `)}) as v(id, status, failure, message_id, next_attempt_at, uncount)
    where r.organisation_id = ${job.organisationId}
      and r.campaign_id = ${job.campaignId}
      and r.id = v.id
      and r.status = 'sending'
    returning r.status`);
  // Usage counts what was actually recorded as sent (ADR-0016).
  await addEmailsSent(
    tx,
    job.organisationId,
    updated.rows.filter((r) => r.status === 'sent').length,
  );
}

/** Why delivery stopped for a suspended organisation; reactivation resumes it. */
export const SUSPENDED_REASON =
  'Paused: this organisation is suspended. Sending carries on when it is reactivated.';

/** Why delivery stopped at the plan's monthly emails; it resumes by itself. */
export function planLimitReason(planName: string): string {
  return `Paused: the ${planName} plan's emails for this month are used up. It carries on by itself next month, or straight away after an upgrade under Billing.`;
}

async function pauseCampaign(
  tx: Transaction,
  job: CampaignDeliveryJob,
  reason: string,
  cause: 'provider' | 'sending_domain' | 'plan_limit' | 'suspended' | 'content' = 'provider',
) {
  const paused = await tx
    .update(campaigns)
    .set({
      status: 'paused',
      pausedAt: new Date(),
      pauseReason: reason,
      pauseCause: cause,
      updatedAt: new Date(),
    })
    .where(and(scope(job), eq(campaigns.status, 'sending')))
    .returning({ id: campaigns.id });
  if (paused.length === 0) return;
  await recordAudit(tx, {
    organisationId: job.organisationId,
    actorUserId: null,
    action: 'campaign.paused',
    targetType: 'campaign',
    targetId: job.campaignId,
    metadata: { automatic: true, reason, cause },
  });
}

/** Fail before anything was sent (the email cannot be rendered). */
async function failCampaign(tx: Transaction, job: CampaignDeliveryJob, reason: string) {
  const failed = await tx
    .update(campaigns)
    // Nobody received it, so it is not "started": it can still be deleted.
    .set({ status: 'failed', failureReason: reason, startedAt: null, updatedAt: new Date() })
    .where(and(scope(job), sql`${campaigns.status} in ('queued', 'sending')`))
    .returning({ id: campaigns.id });
  if (failed.length === 0) return;
  await recordAudit(tx, {
    organisationId: job.organisationId,
    actorUserId: null,
    action: 'campaign.failed',
    targetType: 'campaign',
    targetId: job.campaignId,
    metadata: { reason },
  });
}

/** Nothing claimable right now: complete the campaign, or wait for retries. */
async function finishOrWait(
  deps: DeliveryDeps,
  job: CampaignDeliveryJob,
  totals: { sent: number; failed: number; skipped: number },
  staleClaimMs: number,
): Promise<DeliveryRunOutcome> {
  const decision = await tenant(deps, job).run(async (tx) => {
    const [campaign] = await tx
      .select({
        status: campaigns.status,
        kind: campaigns.kind,
        retiredAt: campaigns.automationRetiredAt,
        abTest: campaigns.abTest,
        abDecideAt: campaigns.abDecideAt,
        abDecidedAt: campaigns.abDecidedAt,
      })
      .from(campaigns)
      .where(scope(job))
      .for('update');
    if (!campaign || campaign.status !== 'sending') return { stopped: true } as const;
    // An automation's email is not refreshed by the five-minute sweep of
    // campaigns in delivery: mark it after each run that did something.
    if (campaign.kind !== 'regular' && totals.sent + totals.failed + totals.skipped > 0) {
      await markCampaignChanged(tx, job.organisationId, job.campaignId);
    }
    // An A/B test whose time is up (ADR-0027): the best version so far wins.
    // Its results are kept; the held recipients are then claimed in batches.
    const abOpen = campaign.abTest !== null && campaign.abDecidedAt === null;
    if (abOpen && campaign.abDecideAt && campaign.abDecideAt.getTime() <= Date.now()) {
      const results = await abResults(
        tx,
        job.organisationId,
        job.campaignId,
        campaign.abTest!.versions.length + 1,
      );
      await chooseAbWinner(tx, {
        organisationId: job.organisationId,
        campaignId: job.campaignId,
        winner: pickAbWinner(results, campaign.abTest!.metric),
        byPerson: false,
        actorUserId: null,
        results,
        rates: results.map((r) => abRate(r, campaign.abTest!.metric)),
      });
      return { waitUntil: new Date() } as const;
    }
    // The wait starts once the sample has been sent, whatever paused or
    // slowed it: only retries may be left (they are not waited for).
    const startAbWait = async () => {
      const at = new Date(Date.now() + campaign.abTest!.waitHours * 3600_000);
      await tx.update(campaigns).set({ abDecideAt: at }).where(scope(job));
      return at;
    };
    const [left] = await tx
      .execute<{
        pending: number;
        due: number;
        sending: number;
        held: number;
        next_at: string | null;
        oldest_claim: string | null;
      }>(
        sql`
      select count(*) filter (where status = 'pending')::int as pending,
             count(*) filter (where status = 'pending'
                                and (next_attempt_at is null or next_attempt_at <= now()))::int as due,
             count(*) filter (where status = 'sending')::int as sending,
             count(*) filter (where status = 'held')::int as held,
             min(next_attempt_at) filter (where status = 'pending') as next_at,
             min(claimed_at) filter (where status = 'sending') as oldest_claim
      from ${campaignRecipients}
      where organisation_id = ${job.organisationId} and campaign_id = ${job.campaignId}
        and status in ('pending', 'sending', 'held')`,
      )
      .then((r) => r.rows);
    if (left && (left.pending > 0 || left.sending > 0)) {
      const retryAt = left.next_at ? new Date(left.next_at) : null;
      // An interrupted claim is resolved once it is stale (step 1 of a run).
      const claimAt = left.oldest_claim
        ? new Date(new Date(left.oldest_claim).getTime() + staleClaimMs + 1000)
        : null;
      const next = retryAt ?? claimAt ?? new Date(Date.now() + 60_000);
      // Never past an A/B test's decision; its wait starts when only retries are left.
      let decideAt = abOpen ? campaign.abDecideAt : null;
      if (abOpen && !decideAt && left.due === 0 && left.sending === 0 && left.held > 0) {
        decideAt = await startAbWait();
      }
      return { waitUntil: decideAt && decideAt < next ? decideAt : next } as const;
    }
    // The sample is done; the rest wait for the decision, or are claimed
    // once it is made.
    if (left && left.held > 0) {
      if (!abOpen) return { waitUntil: new Date() } as const;
      return { waitUntil: campaign.abDecideAt ?? (await startAbWait()) } as const;
    }
    // An automation's email stays open for the next contact, until a
    // published change or the automation's deletion retires it.
    if (campaign.kind === 'automation' && campaign.retiredAt === null) {
      return { idle: true } as const;
    }
    // A transactional email stays open for the next request until cancelled.
    if (campaign.kind === 'transactional') return { idle: true } as const;
    const counts = await tx.execute<{ status: string; n: number }>(sql`
      select status, count(*)::int as n from ${campaignRecipients}
      where organisation_id = ${job.organisationId} and campaign_id = ${job.campaignId}
      group by status`);
    const byStatus = Object.fromEntries(counts.rows.map((r) => [r.status, r.n]));
    await tx
      .update(campaigns)
      .set({ status: 'completed', completedAt: new Date(), updatedAt: new Date() })
      .where(scope(job));
    // The rendered copy is no longer needed; the design stays in sent_document.
    await tx
      .delete(campaignContents)
      .where(
        and(
          eq(campaignContents.organisationId, job.organisationId),
          eq(campaignContents.campaignId, job.campaignId),
        ),
      );
    await recordAudit(tx, {
      organisationId: job.organisationId,
      actorUserId: null,
      action: 'campaign.completed',
      targetType: 'campaign',
      targetId: job.campaignId,
      metadata: {
        sent: byStatus.sent ?? 0,
        failed: byStatus.failed ?? 0,
        skipped: byStatus.skipped ?? 0,
      },
    });
    // Outbound webhook (ADR-0015), for campaigns people send, not automation emails.
    if (campaign.kind === 'regular') {
      const [info] = (
        await tx.execute<{ name: string; subject: string }>(sql`
          select name, subject from campaigns
          where organisation_id = ${job.organisationId} and id = ${job.campaignId}`)
      ).rows;
      await emitWebhookEvents(tx, job.organisationId, [
        {
          type: 'campaign.sent',
          data: {
            campaign: {
              id: job.campaignId,
              name: info?.name ?? null,
              subject: info?.subject ?? null,
            },
            sent: byStatus.sent ?? 0,
            failed: byStatus.failed ?? 0,
            skipped: byStatus.skipped ?? 0,
          },
        },
      ]);
    }
    return { completed: true } as const;
  });
  if ('stopped' in decision) return { status: 'skipped', reason: 'no longer sending' };
  if ('completed' in decision) return { status: 'completed', ...totals };
  if ('idle' in decision) return { status: 'idle', ...totals };
  const waitSeconds = Math.max(1, Math.ceil((decision.waitUntil.getTime() - Date.now()) / 1000));
  await deps.enqueue(job, decision.waitUntil);
  return { status: 'continuing', ...totals, waitSeconds };
}
