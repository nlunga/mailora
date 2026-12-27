/**
 * RSS campaigns (ADR-0029). A tick finds RSS campaigns due a check, reads
 * each feed through the protected fetch, and when there are new posts creates
 * an issue: an ordinary campaign with the posts in place of the RSS block,
 * scheduled for now, so the normal dispatch path checks, freezes and sends it.
 */
import { createHash } from 'node:crypto';
import { and, eq, inArray, count, sql } from 'drizzle-orm';
import { decodeHTML } from 'entities';
import { parseFeed } from 'htmlparser2';
import {
  CAMPAIGN_LIMITS,
  RSS_LIMITS,
  cleanFeedLink,
  cleanFeedText,
  emailDocumentSchema,
  expandRssBlocks,
  nextRssSlot,
  rssSettingsSchema,
  type RssItem,
  type RssSettings,
} from '@mailora/shared';
import type { Database, Transaction } from '../db/client.js';
import { withTenant } from '../db/tenant.js';
import { campaigns, emailDesigns } from '../db/schema/index.js';
import { recordAudit } from '../lib/audit.js';
import { lockForLimit } from '../modules/contacts/service.js';
import { fetchImage, type Lookup } from '../modules/images/fetch.js';
import type { CampaignDispatchJob } from './queue.js';

/** A check that crashed is retried after this; a finished check sets the next slot. */
const LEASE_MINUTES = 10;
const FEED_TIMEOUT_MS = 15_000;

export type FeedResult =
  | {
      ok: true;
      body: Buffer;
      /** Where it was read from, after redirects: relative links resolve against it. */ url?: string;
    }
  | { ok: false; detail: string };
export type FetchFeed = (url: string) => Promise<FeedResult>;

/** Reads a feed: https only, public addresses only, at most 2 MB (the image fetch's rules). */
export function protectedFeedFetch(lookup?: Lookup): FetchFeed {
  return async (url) => {
    const res = await fetchImage(url, {
      ...(lookup ? { lookup } : {}),
      timeoutMs: FEED_TIMEOUT_MS,
      maxBytes: RSS_LIMITS.feedBytes,
      accept: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8',
      userAgent: 'Mailora-RSS/1',
    });
    if (res.ok) return { ok: true, body: res.body, url: res.finalUrl };
    // The image fetch's own wording names images.
    const detail =
      res.status === 413
        ? `The feed is larger than ${RSS_LIMITS.feedBytes / 1024 / 1024} MB.`
        : res.detail;
    return { ok: false, detail };
  };
}

/** A post's stable id, hashed so the remembered ids stay small whatever the feed uses. */
function itemKey(parts: (string | undefined)[]): string {
  return createHash('sha256')
    .update(parts.find((p) => p && p.trim()) ?? '')
    .digest('hex')
    .slice(0, 32);
}

export interface ParsedItem extends RssItem {
  published: Date | null;
}

/** The feed's text in the encoding its XML declaration names (UTF-8 otherwise). */
function decodeFeed(body: Buffer): string {
  const declared = /^\s*<\?xml[^>]*\bencoding=["']([A-Za-z0-9._-]+)["']/.exec(
    body.subarray(0, 200).toString('latin1'),
  )?.[1];
  if (declared && !/^utf-?8$/i.test(declared)) {
    try {
      return new TextDecoder(declared).decode(body);
    } catch {
      // An encoding the runtime does not know: read it as UTF-8.
    }
  }
  return body.toString('utf8');
}

/**
 * Feed text without its markup, entities decoded: descriptions are often
 * HTML in CDATA or escaped, so `&#8217;` and `&amp;` reach here encoded.
 * `cleanFeedText` then strips anything decoding revealed.
 */
function plainText(value: string | undefined): string {
  return decodeHTML((value ?? '').replace(/<[^>]*>/g, ' '));
}

/** A link resolved against the feed's address (Atom feeds often use relative links). */
function absoluteLink(link: string | undefined, baseUrl: string | undefined): string | undefined {
  if (!link) return undefined;
  try {
    return new URL(link.trim(), baseUrl).toString();
  } catch {
    return undefined;
  }
}

/**
 * The feed's posts as plain text, in feed order. Null when it is not an RSS,
 * Atom or RDF feed. Nothing from the feed reaches an email unless cleaned
 * here: titles and summaries lose their markup and cannot form merge tags,
 * and links must be plain http(s) addresses.
 */
export function parseFeedItems(body: Buffer, baseUrl?: string): ParsedItem[] | null {
  let feed: ReturnType<typeof parseFeed>;
  try {
    feed = parseFeed(decodeFeed(body), { xmlMode: true });
  } catch {
    return null;
  }
  if (!feed) return null;
  const items: ParsedItem[] = [];
  for (const raw of feed.items ?? []) {
    const link = cleanFeedLink(absoluteLink(raw.link, baseUrl));
    const title = cleanFeedText(plainText(raw.title), RSS_LIMITS.title);
    if (!title && !link) continue;
    const published =
      raw.pubDate instanceof Date && !Number.isNaN(raw.pubDate.getTime()) ? raw.pubDate : null;
    items.push({
      id: itemKey([raw.id, raw.link, raw.title]),
      title: title || 'Untitled post',
      summary: cleanFeedText(plainText(raw.description), RSS_LIMITS.summary),
      link,
      publishedAt: published?.toISOString() ?? null,
      published,
    });
    if (items.length >= 200) break;
  }
  return items;
}

/**
 * Which posts go in the next issue. A post is new if it was not seen before
 * and, when dated, was published after the campaign started. Undated posts
 * present at the first check are only remembered: they are the feed's past.
 */
export function selectNewItems(
  items: ParsedItem[],
  state: { since: Date; seen: string[]; firstCheck: boolean },
  maxItems: number,
): { send: ParsedItem[]; remember: string[] } {
  const seen = new Set(state.seen);
  const fresh: ParsedItem[] = [];
  const remember: string[] = [];
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    if (item.published) {
      if (item.published.getTime() > state.since.getTime()) fresh.push(item);
      remember.push(item.id);
    } else {
      remember.push(item.id);
      if (!state.firstCheck) fresh.push(item);
    }
  }
  // Newest first; undated posts keep their feed order after dated ones.
  const ordered = [...fresh].sort(
    (a, b) => (b.published?.getTime() ?? -Infinity) - (a.published?.getTime() ?? -Infinity),
  );
  return { send: ordered.slice(0, maxItems), remember };
}

export interface RssDeps {
  db: Database;
  fetchFeed: FetchFeed;
  /** Queues the issue's dispatch in the same transaction. */
  enqueueDispatch: (tx: Transaction, job: CampaignDispatchJob) => Promise<void>;
  now?: () => Date;
  onError?: (err: unknown, context: { campaignId: string }) => void;
}

export interface RssTickOutcome {
  checked: number;
  issues: number;
  failed: number;
}

/**
 * Checks due feeds, a few at a time, until none are due or the time budget
 * is spent (the next tick carries on). Leases keep two ticks apart.
 */
export async function handleRssTick(
  deps: RssDeps,
  options: { batchSize?: number; concurrency?: number; budgetMs?: number } = {},
): Promise<RssTickOutcome> {
  const started = Date.now();
  const budgetMs = options.budgetMs ?? 4 * 60_000;
  const concurrency = options.concurrency ?? 8;
  const totals: RssTickOutcome = { checked: 0, issues: 0, failed: 0 };
  while (Date.now() - started < budgetMs) {
    const due = (
      await deps.db.execute<{ organisation_id: string; campaign_id: string }>(
        sql`select organisation_id, campaign_id from app_due_rss_campaigns(${options.batchSize ?? 50})`,
      )
    ).rows;
    if (due.length === 0) break;
    const before = totals.checked;
    let next = 0;
    const worker = async () => {
      while (next < due.length) {
        const row = due[next++]!;
        try {
          const outcome = await checkFeed(deps, row.organisation_id, row.campaign_id);
          if (outcome === 'skipped') continue;
          totals.checked += 1;
          if (outcome === 'issue') totals.issues += 1;
          if (outcome === 'failed') totals.failed += 1;
        } catch (err) {
          totals.failed += 1;
          deps.onError?.(err, { campaignId: row.campaign_id });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, due.length) }, worker));
    // Every due campaign was held by another worker: let it work.
    if (totals.checked === before) break;
  }
  return totals;
}

type CheckOutcome = 'skipped' | 'none' | 'issue' | 'failed';

export async function checkFeed(
  deps: RssDeps,
  organisationId: string,
  campaignId: string,
): Promise<CheckOutcome> {
  const now = deps.now?.() ?? new Date();
  const ctx = { organisationId, userId: null };
  // Claim it: another worker, or a later tick, skips it until the lease ends.
  const claimed = await withTenant(deps.db, ctx, async (tx) => {
    const [row] = await tx
      .update(campaigns)
      .set({ rssNextCheckAt: sql`now() + make_interval(mins => ${LEASE_MINUTES})` })
      .where(
        and(
          eq(campaigns.organisationId, organisationId),
          eq(campaigns.id, campaignId),
          eq(campaigns.kind, 'rss'),
          eq(campaigns.status, 'sending'),
          sql`${campaigns.rssNextCheckAt} <= now()`,
        ),
      )
      .returning({ rss: campaigns.rss });
    return row;
  });
  if (!claimed) return 'skipped';
  const leased = rssSettingsSchema.safeParse(claimed.rss);
  if (!leased.success) {
    // Cannot happen through the API; never retried every lease, and said on the page.
    await recordFailure(
      deps,
      organisationId,
      campaignId,
      claimed.rss,
      new Date(now.getTime() + 24 * 3600_000),
      'The feed settings are not valid. Pause the campaign and check them.',
    );
    return 'failed';
  }

  // Outside any transaction: a slow feed holds no locks.
  const fetched = await deps.fetchFeed(leased.data.feedUrl);
  const items = fetched.ok
    ? parseFeedItems(fetched.body, fetched.url ?? leased.data.feedUrl)
    : null;
  const problem = !fetched.ok
    ? `The feed could not be read: ${fetched.detail}`
    : items === null
      ? 'The address did not return an RSS or Atom feed.'
      : null;

  const next = nextRssSlot(now, leased.data);
  try {
    return await recordCheck(deps, organisationId, campaignId, claimed.rss, leased.data, {
      now,
      next,
      items,
      problem,
    });
  } catch (err) {
    // Whatever went wrong, the page says so and the feed waits for its next slot,
    // rather than being read again at every lease.
    deps.onError?.(err, { campaignId });
    await recordFailure(
      deps,
      organisationId,
      campaignId,
      claimed.rss,
      next,
      'The new posts could not be sent because of an error in Mailora. They are tried again at the next check.',
    );
    return 'failed';
  }
}

/** Notes a failed check, unless the campaign was paused, stopped or changed meanwhile. */
async function recordFailure(
  deps: RssDeps,
  organisationId: string,
  campaignId: string,
  leasedRss: unknown,
  next: Date,
  message: string,
): Promise<void> {
  await withTenant(deps.db, { organisationId, userId: null }, async (tx) => {
    await tx
      .update(campaigns)
      .set({ rssLastError: message.slice(0, 500), rssNextCheckAt: next, updatedAt: new Date() })
      .where(
        and(
          eq(campaigns.organisationId, organisationId),
          eq(campaigns.id, campaignId),
          eq(campaigns.kind, 'rss'),
          eq(campaigns.status, 'sending'),
          sql`${campaigns.rss} = ${JSON.stringify(leasedRss)}::jsonb`,
        ),
      );
  });
}

async function recordCheck(
  deps: RssDeps,
  organisationId: string,
  campaignId: string,
  leasedRss: unknown,
  settings: RssSettings,
  read: { now: Date; next: Date; items: ParsedItem[] | null; problem: string | null },
): Promise<CheckOutcome> {
  const { now, next, items, problem } = read;
  return withTenant(deps.db, { organisationId, userId: null }, async (tx) => {
    const where = and(eq(campaigns.organisationId, organisationId), eq(campaigns.id, campaignId));
    const [campaign] = await tx.select().from(campaigns).where(where).for('update');
    // Paused, stopped or changed meanwhile: resuming sets its next check.
    if (
      !campaign ||
      campaign.kind !== 'rss' ||
      campaign.status !== 'sending' ||
      JSON.stringify(campaign.rss) !== JSON.stringify(leasedRss)
    ) {
      return 'skipped';
    }
    if (problem || !items) {
      // `rss_last_checked_at` is the last successful read: the first one only
      // remembers undated posts, whatever failed before it.
      await tx
        .update(campaigns)
        .set({
          rssLastError: (problem ?? 'The feed could not be read.').slice(0, 500),
          rssNextCheckAt: next,
          updatedAt: new Date(),
        })
        .where(where);
      return 'failed';
    }
    const { send, remember } = selectNewItems(
      items,
      {
        since: campaign.rssSince ?? campaign.startedAt ?? now,
        seen: campaign.rssSeen,
        firstCheck: campaign.rssLastCheckedAt === null,
      },
      settings.maxItems,
    );
    let error: string | null = null;
    let issueId: string | null = null;
    if (send.length > 0) {
      const made = await createIssue(tx, campaign, send, now);
      if ('error' in made) error = made.error;
      else {
        issueId = made.id;
        await deps.enqueueDispatch(tx, {
          organisationId,
          campaignId: made.id,
          scheduledAt: made.scheduledAt.toISOString(),
        });
      }
    }
    // Posts not sent because of an error are not remembered: the next check tries
    // again. The rest (the undated past, posts beyond the most per email) are.
    const unsent = new Set(error ? send.map((i) => i.id) : []);
    const seen = [...campaign.rssSeen, ...remember.filter((id) => !unsent.has(id))].slice(
      -RSS_LIMITS.seen,
    );
    await tx
      .update(campaigns)
      .set({
        rssLastCheckedAt: now,
        rssLastError: error,
        rssSeen: seen,
        rssNextCheckAt: next,
        updatedAt: new Date(),
      })
      .where(where);
    if (issueId) {
      await recordAudit(tx, {
        organisationId,
        actorUserId: null,
        action: 'campaign.rss_issue',
        targetType: 'campaign',
        targetId: campaignId,
        metadata: { issueId, posts: send.length },
      });
    }
    return issueId ? 'issue' : error ? 'failed' : 'none';
  });
}

function issueName(name: string, at: Date, timeZone: string): string {
  const date = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(at);
  const suffix = ` · ${date}`;
  // By characters (char_length), never splitting one.
  return `${Array.from(name)
    .slice(0, 120 - suffix.length)
    .join('')}${suffix}`;
}

/** The issue: a regular campaign with the parent's settings and the posts in its email. */
async function createIssue(
  tx: Transaction,
  parent: typeof campaigns.$inferSelect,
  items: ParsedItem[],
  now: Date,
): Promise<{ id: string; scheduledAt: Date } | { error: string }> {
  await lockForLimit(tx, parent.organisationId, 'campaigns');
  const [existing] = await tx
    .select({ n: count() })
    .from(campaigns)
    .where(
      and(
        eq(campaigns.organisationId, parent.organisationId),
        inArray(campaigns.kind, ['regular', 'transactional', 'rss']),
      ),
    );
  if ((existing?.n ?? 0) >= CAMPAIGN_LIMITS.campaigns) {
    return {
      error: `New posts were not sent: the organisation has ${CAMPAIGN_LIMITS.campaigns} campaigns, the most it can have. Delete old campaigns or issues.`,
    };
  }
  // The version checked when it was started or resumed (ADR-0029).
  if (!parent.sentDocument) {
    return { error: 'New posts were not sent: pause and resume the campaign to check its email.' };
  }
  const source = emailDocumentSchema.safeParse(parent.sentDocument);
  if (!source.success) return { error: 'New posts were not sent: their email could not be made.' };
  const parsed = emailDocumentSchema.safeParse(expandRssBlocks(source.data, items));
  if (!parsed.success) {
    return {
      error: `New posts were not sent: their email could not be made (${parsed.error.issues[0]?.message ?? 'not valid'}). Allow fewer posts per email.`,
    };
  }
  const settings = parent.rss as RssSettings;
  const name = issueName(parent.name, now, settings.timeZone);
  const [issueDesign] = await tx
    .insert(emailDesigns)
    .values({
      organisationId: parent.organisationId,
      kind: 'campaign',
      // An email's name is at most 80 characters (`designName`).
      name: Array.from(name).slice(0, 80).join(''),
      document: parsed.data,
      createdByUserId: parent.createdByUserId,
      updatedByUserId: parent.createdByUserId,
    })
    .returning({ id: emailDesigns.id });
  const [issue] = await tx
    .insert(campaigns)
    .values({
      organisationId: parent.organisationId,
      designId: issueDesign!.id,
      kind: 'regular',
      rssParentId: parent.id,
      name,
      status: 'scheduled',
      scheduledAt: now,
      fromName: parent.fromName,
      fromEmail: parent.fromEmail,
      replyTo: parent.replyTo,
      subject: parent.subject,
      audienceId: parent.audienceId,
      segmentId: parent.segmentId,
      excludeAudienceIds: parent.excludeAudienceIds,
      excludeSegmentIds: parent.excludeSegmentIds,
      trackOpens: parent.trackOpens,
      trackClicks: parent.trackClicks,
      createdByUserId: parent.createdByUserId,
      updatedByUserId: parent.createdByUserId,
    })
    .returning({ id: campaigns.id, scheduledAt: campaigns.scheduledAt });
  return { id: issue!.id, scheduledAt: issue!.scheduledAt! };
}
