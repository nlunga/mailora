/** RSS campaigns (ADR-0029). */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  CAMPAIGN_LIMITS,
  starterDocument,
  withRssBlock,
  type CampaignCheck,
  type CampaignDetail,
  type CampaignSummary,
  type EmailDocument,
} from '@mailora/shared';
import { withTenant } from '../src/db/tenant.js';
import { checkCampaign } from '../src/modules/campaigns/check.js';
import { handleCampaignDispatch } from '../src/jobs/campaigns.js';
import { handleCampaignDelivery } from '../src/jobs/delivery.js';
import { QUEUES, type CampaignDispatchJob } from '../src/jobs/queue.js';
import {
  checkFeed,
  handleRssTick,
  parseFeedItems,
  protectedFeedFetch,
  selectNewItems,
  type FeedResult,
  type RssDeps,
} from '../src/jobs/rss.js';
import { createMemoryProvider } from '../src/delivery/providers.js';
import { campaignFixtures, type Seeded } from './campaign-fixtures.js';
import { testSecretBox } from './domain-fixtures.js';
import { ORIGIN, createTestContext, resetDatabase, type TestContext } from './helpers.js';
import { tenant, type Tenant } from './tenant-helpers.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx.close());
beforeEach(async () => resetDatabase(ctx.owner));

const { created, seeded, detail } = campaignFixtures(() => ctx);

const FEED = 'https://blog.example/feed.xml';

function rssFeed(
  items: { title: string; link?: string; date?: Date; guid?: string; body?: string }[],
) {
  const entries = items
    .map(
      (i) => `<item>
  <title>${i.title}</title>
  ${i.link ? `<link>${i.link}</link>` : ''}
  ${i.guid ? `<guid>${i.guid}</guid>` : ''}
  ${i.date ? `<pubDate>${i.date.toUTCString()}</pubDate>` : ''}
  <description>${i.body ?? 'A post.'}</description>
</item>`,
    )
    .join('\n');
  return Buffer.from(
    `<?xml version="1.0"?><rss version="2.0"><channel><title>Blog</title>${entries}</channel></rss>`,
  );
}

/** An RSS campaign to the Newsletter audience, ready to start. */
async function rssCampaign(t: Tenant, s: Seeded) {
  const id = await created(t, '/api/campaigns', {
    name: 'Blog digest',
    kind: 'rss',
    timeZone: 'Africa/Johannesburg',
    source: { type: 'design', id: s.design },
  });
  const res = await t.api('PATCH', `/api/campaigns/${id}`, {
    fromName: 'Alice Org',
    fromEmail: 'news@alice.example',
    subject: 'New on the blog',
    audienceId: s.newsletter,
    rss: {
      feedUrl: FEED,
      frequency: 'weekly',
      weekday: 1,
      hour: 9,
      timeZone: 'Africa/Johannesburg',
      maxItems: 2,
    },
  });
  expect(res.statusCode, res.body).toBe(204);
  return id;
}

async function start(t: Tenant, id: string) {
  const res = await t.api('POST', `/api/campaigns/${id}/start`);
  expect(res.statusCode, res.body).toBe(200);
}

/** Make the campaign due now, as if its slot had come. */
async function makeDue(id: string) {
  await ctx.owner.query(
    `update campaigns set rss_next_check_at = now() - interval '1 second' where id = $1`,
    [id],
  );
}

function deps(feed: () => FeedResult | Promise<FeedResult>) {
  const dispatched: CampaignDispatchJob[] = [];
  const fetched: string[] = [];
  const d: RssDeps = {
    db: ctx.database.db,
    fetchFeed: async (url) => {
      fetched.push(url);
      return feed();
    },
    enqueueDispatch: async (_tx, job) => {
      dispatched.push(job);
    },
  };
  return { deps: d, dispatched, fetched };
}

async function startedAt(id: string): Promise<Date> {
  const r = await ctx.owner.query<{ started_at: Date }>(
    'select started_at from campaigns where id = $1',
    [id],
  );
  return r.rows[0]!.started_at;
}

async function issueRows(parentId: string) {
  return (
    await ctx.owner.query<{
      id: string;
      kind: string;
      status: string;
      name: string;
      audience_id: string;
      document: EmailDocument;
    }>(
      `select c.id, c.kind, c.status, c.name, c.audience_id, d.document
       from campaigns c join email_designs d on d.id = c.design_id
       where c.rss_parent_id = $1 order by c.created_at`,
      [parentId],
    )
  ).rows;
}

describe('feed parsing', () => {
  it('reads RSS and Atom posts as plain text with safe links', () => {
    const items = parseFeedItems(
      rssFeed([
        {
          title: 'Hello <b>there</b> {{unsubscribe_url}}',
          link: 'https://blog.example/hello',
          date: new Date('2027-01-02T10:00:00Z'),
          body: '<p>Some <a href="javascript:x">markup</a></p>',
        },
        { title: 'Bad link', link: 'javascript:alert(1)' },
      ]),
    )!;
    expect(items).toHaveLength(2);
    expect(items[0]!.title).toBe('Hello there { {unsubscribe_url} }');
    expect(items[0]!.summary).toBe('Some markup');
    expect(items[0]!.link).toBe('https://blog.example/hello');
    expect(items[0]!.published?.toISOString()).toBe('2027-01-02T10:00:00.000Z');
    expect(items[1]!.link).toBeNull();
    const atom = parseFeedItems(
      Buffer.from(`<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>A</title>
        <entry><id>tag:a,1</id><title>Atom post</title><link href="https://a.example/1"/>
        <updated>2027-01-03T00:00:00Z</updated><summary>Short</summary></entry></feed>`),
    )!;
    expect(atom[0]).toMatchObject({ title: 'Atom post', link: 'https://a.example/1' });
    expect(parseFeedItems(Buffer.from('<html><body>Not a feed</body></html>'))).toBeNull();
  });

  it('sends only posts published since it started and not sent before, newest first', () => {
    const since = new Date('2027-01-01T00:00:00Z');
    const items = parseFeedItems(
      rssFeed([
        { title: 'Old', guid: 'old', date: new Date('2026-12-30T00:00:00Z') },
        { title: 'Newer', guid: 'n2', date: new Date('2027-01-03T00:00:00Z') },
        { title: 'New', guid: 'n1', date: new Date('2027-01-02T00:00:00Z') },
        { title: 'Newest', guid: 'n3', date: new Date('2027-01-04T00:00:00Z') },
        { title: 'Undated', guid: 'u' },
      ]),
    )!;
    // Nothing from before it started, even with room for it.
    expect(
      selectNewItems(items, { since, seen: [], firstCheck: true }, 10).send.map((i) => i.title),
    ).toEqual(['Newest', 'Newer', 'New']);
    const first = selectNewItems(items, { since, seen: [], firstCheck: true }, 2);
    expect(first.send.map((i) => i.title)).toEqual(['Newest', 'Newer']);
    // Everything is remembered, including what did not fit and the undated past.
    expect(first.remember).toHaveLength(5);
    const later = selectNewItems(
      items,
      { since, seen: first.remember.slice(0, 4), firstCheck: false },
      5,
    );
    expect(later.send.map((i) => i.title)).toEqual(['Undated']);
  });

  it('reads feeds only from public https addresses', async () => {
    const fetchFeed = protectedFeedFetch();
    expect((await fetchFeed('http://blog.example/feed')).ok).toBe(false);
    const local = await fetchFeed('https://127.0.0.1/feed');
    expect(local.ok).toBe(false);
  });
});

describe('RSS campaigns', () => {
  it('are created with the posts block and the creator’s time zone, and checked', async () => {
    const t = await tenant(ctx, 'alice');
    const s = await seeded(t);
    const id = await created(t, '/api/campaigns', {
      name: 'Digest',
      kind: 'rss',
      timeZone: 'Africa/Johannesburg',
    });
    const d = await detail(t, id);
    expect(d.kind).toBe('rss');
    expect(d.rss?.settings).toMatchObject({ feedUrl: '', timeZone: 'Africa/Johannesburg' });
    const design = await t.api('GET', `/api/designs/${d.designId}`);
    expect(JSON.stringify(design.json())).toContain('"type":"rss"');
    const check = (await t.api('GET', `/api/campaigns/${id}/check`)).json<CampaignCheck>();
    expect(check.issues.map((i) => i.code)).toContain('RSS_FEED_MISSING');
    // Settings of other kinds are refused, and an RSS campaign is not scheduled.
    const ab = await t.api('PATCH', `/api/campaigns/${id}`, { dataFields: ['x'] });
    expect(ab.statusCode).toBe(400);
    const other = await rssCampaign(t, s);
    const schedule = await t.api('POST', `/api/campaigns/${other}/schedule`, {
      sendAt: new Date(Date.now() + 3600_000).toISOString(),
      confirmRecipients: 2,
    });
    expect(schedule.statusCode).toBe(409);
    expect(schedule.json().error.message).toContain('An RSS campaign is started');
    const list = (await t.api('GET', '/api/campaigns')).json<{ campaigns: CampaignSummary[] }>();
    expect(list.campaigns.find((c) => c.id === id)?.kind).toBe('rss');
  });

  it('refuses a feed on other kinds, and the posts block in their emails', async () => {
    const t = await tenant(ctx, 'alice');
    const s = await seeded(t);
    const regular = await created(t, '/api/campaigns', {
      name: 'News',
      source: { type: 'design', id: s.design },
    });
    const res = await t.api('PATCH', `/api/campaigns/${regular}`, {
      rss: { feedUrl: FEED, frequency: 'daily', weekday: 0, hour: 9, timeZone: 'UTC', maxItems: 3 },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toBe('A feed belongs to RSS campaigns.');
    const rss = await rssCampaign(t, s);
    const rssDesign = (await detail(t, rss)).designId;
    const doc = (await t.api('GET', `/api/designs/${rssDesign}`)).json<{
      document: EmailDocument;
    }>().document;
    const d = await detail(t, regular);
    const put = await t.api('PUT', `/api/designs/${d.designId}`, {
      document: doc,
      revision: (await t.api('GET', `/api/designs/${d.designId}`)).json<{ revision: number }>()
        .revision,
    });
    expect(put.statusCode, put.body).toBe(200);
    const check = (await t.api('GET', `/api/campaigns/${regular}/check`)).json<CampaignCheck>();
    expect(check.issues.find((i) => i.code === 'RSS_BLOCK_NOT_HERE')?.severity).toBe('error');
  });

  it('starts, then each check with new posts sends an issue through dispatch', async () => {
    const t = await tenant(ctx, 'alice');
    const s = await seeded(t);
    const id = await rssCampaign(t, s);
    const before = (await t.api('GET', `/api/campaigns/${id}/check`)).json<CampaignCheck>();
    expect(before.ready, JSON.stringify(before.issues)).toBe(true);
    await start(t, id);
    const live = await detail(t, id);
    expect(live.status).toBe('sending');
    expect(Date.parse(live.rss!.nextCheckAt!)).toBeGreaterThan(Date.now());
    // Changing it means pausing first.
    const locked = await t.api('PATCH', `/api/campaigns/${id}`, { subject: 'Other' });
    expect(locked.statusCode).toBe(409);

    // Not due yet: nothing is read.
    const idle = deps(() => ({ ok: true, body: rssFeed([]) }));
    expect(await handleRssTick(idle.deps)).toEqual({ checked: 0, issues: 0, failed: 0 });
    expect(idle.fetched).toHaveLength(0);

    const since = await startedAt(id);
    const posted = (minutes: number) => new Date(since.getTime() + minutes * 60_000);
    const feed = rssFeed([
      { title: 'Before it started', guid: 'p0', link: 'https://blog.example/0', date: posted(-60) },
      { title: 'Second post', guid: 'p2', link: 'https://blog.example/2', date: posted(2) },
      { title: 'First post', guid: 'p1', link: 'https://blog.example/1', date: posted(1) },
    ]);
    await makeDue(id);
    const run = deps(() => ({ ok: true, body: feed }));
    expect(await handleRssTick(run.deps)).toEqual({ checked: 1, issues: 1, failed: 0 });
    expect(run.fetched).toEqual([FEED]);

    const [issue, ...more] = await issueRows(id);
    expect(more).toHaveLength(0);
    expect(issue).toMatchObject({
      kind: 'regular',
      status: 'scheduled',
      audience_id: s.newsletter,
    });
    const json = JSON.stringify(issue!.document);
    expect(json).toContain('Second post');
    expect(json).toContain('https://blog.example/1');
    expect(json).not.toContain('Before it started');
    expect(json).not.toContain('"type":"rss"');
    expect(json.indexOf('Second post')).toBeLessThan(json.indexOf('First post'));
    expect(run.dispatched).toEqual([
      expect.objectContaining({ organisationId: t.orgId, campaignId: issue!.id }),
    ]);

    // The parent: checked, next slot set, issue listed; issues stay off the main list.
    const parent = await detail(t, id);
    expect(parent.rss!.lastError).toBeNull();
    expect(Date.parse(parent.rss!.nextCheckAt!)).toBeGreaterThan(Date.now());
    expect(parent.rss!.issues.map((i) => i.id)).toEqual([issue!.id]);
    expect(parent.rss!.issueCount).toBe(1);
    const list = (await t.api('GET', '/api/campaigns')).json<{ campaigns: CampaignSummary[] }>();
    expect(list.campaigns.map((c) => c.id)).not.toContain(issue!.id);
    const issueDetail = await detail(t, issue!.id);
    expect(issueDetail.rssParent).toEqual({ id, name: 'Blog digest' });
    expect(issueDetail.rss).toBeNull();

    // Dispatch checks and freezes the issue like any campaign.
    const outcome = await handleCampaignDispatch(
      ctx.database.db,
      run.dispatched[0]!,
      async () => {},
    );
    expect(outcome).toEqual({ status: 'queued', recipients: 2 });

    // The same posts again: nothing new, no issue.
    await makeDue(id);
    const again = deps(() => ({ ok: true, body: feed }));
    expect(await handleRssTick(again.deps)).toEqual({ checked: 1, issues: 0, failed: 0 });
    expect(again.dispatched).toHaveLength(0);
    expect(await issueRows(id)).toHaveLength(1);

    const audit = await ctx.owner.query(
      `select metadata from audit_logs where action = 'campaign.rss_issue' and target_id = $1`,
      [id],
    );
    expect(audit.rows).toEqual([{ metadata: { issueId: issue!.id, posts: 2 } }]);
  });

  it('records a feed that cannot be read, and tries again at the next slot', async () => {
    const t = await tenant(ctx, 'alice');
    const s = await seeded(t);
    const id = await rssCampaign(t, s);
    await start(t, id);
    await makeDue(id);
    const run = deps(() => ({ ok: false, detail: 'The address replied HTTP 500.' }));
    expect(await handleRssTick(run.deps)).toEqual({ checked: 1, issues: 0, failed: 1 });
    const d = await detail(t, id);
    expect(d.rss!.lastError).toBe('The feed could not be read: The address replied HTTP 500.');
    expect(Date.parse(d.rss!.nextCheckAt!)).toBeGreaterThan(Date.now());
    // Only a successful read counts as checked.
    expect(d.rss!.lastCheckedAt).toBeNull();

    await makeDue(id);
    const html = deps(() => ({ ok: true, body: Buffer.from('<html>no</html>') }));
    await handleRssTick(html.deps);
    expect((await detail(t, id)).rss!.lastError).toBe(
      'The address did not return an RSS or Atom feed.',
    );

    // Readable again: the error clears.
    await makeDue(id);
    await handleRssTick(deps(() => ({ ok: true, body: rssFeed([]) })).deps);
    expect((await detail(t, id)).rss!.lastError).toBeNull();
  });

  it('makes no issue when paused or changed while the feed was read', async () => {
    const t = await tenant(ctx, 'alice');
    const s = await seeded(t);
    const id = await rssCampaign(t, s);
    await start(t, id);
    const since = await startedAt(id);
    const feed = rssFeed([
      {
        title: 'New',
        guid: 'n',
        link: 'https://blog.example/n',
        date: new Date(since.getTime() + 60_000),
      },
    ]);
    await makeDue(id);
    const run = deps(async () => {
      expect((await t.api('POST', `/api/campaigns/${id}/pause`)).statusCode).toBe(204);
      return { ok: true, body: feed };
    });
    expect(await handleRssTick(run.deps)).toEqual({ checked: 0, issues: 0, failed: 0 });
    expect(await issueRows(id)).toHaveLength(0);

    // A claimed campaign is not read twice: a second check finds it leased.
    await t.api('POST', `/api/campaigns/${id}/resume`);
    await makeDue(id);
    let second: string | undefined;
    const lease = deps(async () => {
      second = await checkFeed(deps(() => ({ ok: true, body: feed })).deps, t.orgId, id);
      return { ok: true, body: feed };
    });
    await handleRssTick(lease.deps);
    expect(second).toBe('skipped');
    expect(await issueRows(id)).toHaveLength(1);
  });

  it('resumes on schedule without a delivery job, and delivery never sends it', async () => {
    const t = await tenant(ctx, 'alice');
    const s = await seeded(t);
    const id = await rssCampaign(t, s);
    await start(t, id);
    expect((await t.api('POST', `/api/campaigns/${id}/pause`)).statusCode).toBe(204);
    // Paused: it can change, and its checks run again on resume.
    const edit = await t.api('PATCH', `/api/campaigns/${id}`, { subject: 'Fresh posts' });
    expect(edit.statusCode, edit.body).toBe(204);
    await ctx.owner.query(
      `update campaigns set rss_next_check_at = now() - interval '3 days' where id = $1`,
      [id],
    );
    await ctx.owner.query(`delete from pgboss.job where name = $1`, [QUEUES.campaignDelivery.name]);
    expect((await t.api('POST', `/api/campaigns/${id}/resume`)).statusCode).toBe(204);
    const d = await detail(t, id);
    expect(d.status).toBe('sending');
    // A missed check is not made up at once.
    expect(Date.parse(d.rss!.nextCheckAt!)).toBeGreaterThan(Date.now());
    const jobs = await ctx.owner.query(
      `select 1 from pgboss.job where name = $1 and singleton_key = $2`,
      [QUEUES.campaignDelivery.name, id],
    );
    expect(jobs.rows).toHaveLength(0);
    const outcome = await handleCampaignDelivery(
      {
        db: ctx.database.db,
        provider: createMemoryProvider(() => ({ ok: true, messageId: 'x' })),
        renderer: ctx.app.renderer,
        limiter: { take: async () => {} },
        appOrigin: ORIGIN,
        unsubscribeSecret: ctx.app.config.UNSUBSCRIBE_SECRET,
        settings: { concurrency: 1, batchSize: 500 },
        domainPolicy: 'require',
        secretBox: testSecretBox,
        enqueue: async () => {},
      },
      { organisationId: t.orgId, campaignId: id },
    );
    expect(outcome).toMatchObject({ status: 'skipped' });
    expect((await detail(t, id)).status).toBe('sending');

    // Stopped for good: never checked again.
    expect((await t.api('POST', `/api/campaigns/${id}/cancel`)).statusCode).toBe(204);
    await makeDue(id);
    const run = deps(() => ({ ok: true, body: rssFeed([]) }));
    expect(await handleRssTick(run.deps)).toEqual({ checked: 0, issues: 0, failed: 0 });
  });

  it('keeps issues when their RSS campaign is deleted', async () => {
    const t = await tenant(ctx, 'alice');
    const s = await seeded(t);
    const id = await rssCampaign(t, s);
    await start(t, id);
    const since = await startedAt(id);
    await makeDue(id);
    await handleRssTick(
      deps(() => ({
        ok: true,
        body: rssFeed([{ title: 'New', guid: 'n', date: new Date(since.getTime() + 1000) }]),
      })).deps,
    );
    const [issue] = await issueRows(id);
    await ctx.owner.query('delete from campaigns where id = $1', [id]);
    const d: CampaignDetail = await detail(t, issue!.id);
    expect(d.rssParent).toBeNull();
  });

  /** Started, due, and the time it started (posts must be dated after it). */
  async function live(t: Tenant, s: Seeded, name?: string) {
    const id = await rssCampaign(t, s);
    if (name) {
      const res = await t.api('PATCH', `/api/campaigns/${id}`, { name });
      expect(res.statusCode, res.body).toBe(204);
    }
    await start(t, id);
    await makeDue(id);
    return { id, since: await startedAt(id) };
  }

  it('reads entities, CDATA, escaped HTML, relative links and a declared encoding', () => {
    const items = parseFeedItems(
      Buffer.from(`<?xml version="1.0"?><rss version="2.0"><channel><title>B</title>
        <item><title><![CDATA[Q&amp;A]]></title><link>https://b.example/q</link>
          <description><![CDATA[<p>Some text&#8230; and &amp; more&nbsp;x</p>]]></description></item>
        <item><title>Escaped</title><link>https://b.example/e</link>
          <description>&lt;p&gt;Escaped &amp;amp; html&lt;/p&gt;</description></item>
      </channel></rss>`),
    )!;
    expect(items[0]).toMatchObject({ title: 'Q&A', summary: 'Some text… and & more x' });
    expect(items[1]!.summary).toBe('Escaped & html');
    const atom = parseFeedItems(
      Buffer.from(`<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>A</title>
        <entry><id>1</id><title>Rel</title><link rel="alternate" href="/posts/1"/></entry></feed>`),
      'https://a.example/blog/feed.xml',
    )!;
    expect(atom[0]!.link).toBe('https://a.example/posts/1');
    const latin = Buffer.concat([
      Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><rss><channel><item><title>Caf'),
      Buffer.from([0xe9]),
      Buffer.from('</title><link>https://b.example/c</link></item></channel></rss>'),
    ]);
    expect(parseFeedItems(latin)![0]!.title).toBe('Café');
  });

  it('treats the first successful read as the first check, after a failed one', async () => {
    const t = await tenant(ctx, 'alice');
    const s = await seeded(t);
    const { id } = await live(t, s);
    await handleRssTick(deps(() => ({ ok: false, detail: 'down' })).deps);
    expect((await detail(t, id)).rss!.lastCheckedAt).toBeNull();
    await makeDue(id);
    const undated = rssFeed([
      { title: 'Archive 1', guid: 'a1', link: 'https://blog.example/a1' },
      { title: 'Archive 2', guid: 'a2', link: 'https://blog.example/a2' },
    ]);
    expect(await handleRssTick(deps(() => ({ ok: true, body: undated })).deps)).toEqual({
      checked: 1,
      issues: 0,
      failed: 0,
    });
    expect(await issueRows(id)).toHaveLength(0);
  });

  it('names issues of a long-named campaign within the limits', async () => {
    const t = await tenant(ctx, 'alice');
    const s = await seeded(t);
    const { id, since } = await live(t, s, 'D'.repeat(120));
    const out = await handleRssTick(
      deps(() => ({
        ok: true,
        body: rssFeed([{ title: 'New', guid: 'n', date: new Date(since.getTime() + 1000) }]),
      })).deps,
    );
    expect(out).toEqual({ checked: 1, issues: 1, failed: 0 });
    const [issue] = await issueRows(id);
    expect(Array.from(issue!.name)).toHaveLength(120);
  });

  it('records an unexpected error and waits for the next slot', async () => {
    const t = await tenant(ctx, 'alice');
    const s = await seeded(t);
    const { id, since } = await live(t, s);
    const run = deps(() => ({
      ok: true,
      body: rssFeed([{ title: 'New', guid: 'n', date: new Date(since.getTime() + 1000) }]),
    }));
    const errors: unknown[] = [];
    run.deps.enqueueDispatch = async () => {
      throw new Error('queue down');
    };
    run.deps.onError = (err) => errors.push(err);
    expect(await handleRssTick(run.deps)).toEqual({ checked: 1, issues: 0, failed: 1 });
    expect(errors).toHaveLength(1);
    const d = await detail(t, id);
    expect(d.rss!.lastError).toMatch(/error in Mailora/);
    // The next slot, not the 10-minute lease.
    expect(Date.parse(d.rss!.nextCheckAt!) - Date.now()).toBeGreaterThan(3600_000);
    expect(await issueRows(id)).toHaveLength(0);
  });

  it('keeps the posts for the next check when the campaign limit is reached', async () => {
    const t = await tenant(ctx, 'alice');
    const s = await seeded(t);
    const { id, since } = await live(t, s);
    await ctx.owner.query(
      `with d as (
         insert into email_designs (organisation_id, kind, name, document)
         select $1, 'campaign', 'Filler ' || g, $2::jsonb from generate_series(1, $3) g
         returning id)
       insert into campaigns (organisation_id, name, design_id)
       select $1, 'Filler', id from d`,
      [t.orgId, JSON.stringify(starterDocument()), CAMPAIGN_LIMITS.campaigns - 1],
    );
    const feed = rssFeed([{ title: 'New', guid: 'n', date: new Date(since.getTime() + 1000) }]);
    expect(await handleRssTick(deps(() => ({ ok: true, body: feed })).deps)).toEqual({
      checked: 1,
      issues: 0,
      failed: 1,
    });
    expect((await detail(t, id)).rss!.lastError).toMatch(/most it can have/);
    // Room again: the same post is still new.
    await ctx.owner.query(`delete from campaigns where name = 'Filler' and organisation_id = $1`, [
      t.orgId,
    ]);
    await makeDue(id);
    expect(await handleRssTick(deps(() => ({ ok: true, body: feed })).deps)).toMatchObject({
      issues: 1,
    });
  });

  it('waits while the organisation is suspended', async () => {
    const t = await tenant(ctx, 'alice');
    const s = await seeded(t);
    await live(t, s);
    await ctx.owner.query(`update organisations set status = 'suspended' where id = $1`, [t.orgId]);
    const run = deps(() => ({ ok: true, body: rssFeed([]) }));
    expect(await handleRssTick(run.deps)).toEqual({ checked: 0, issues: 0, failed: 0 });
    expect(run.fetched).toHaveLength(0);
  });

  it('refuses an email that would be too large with the most posts', async () => {
    const t = await tenant(ctx, 'alice');
    const s = await seeded(t);
    const id = await rssCampaign(t, s);
    const { designId } = await detail(t, id);
    const design = (await t.api('GET', `/api/designs/${designId}`)).json<{
      document: EmailDocument;
      revision: number;
    }>();
    const col = design.document.rows
      .flatMap((r) => r.columns)
      .find((c) => c.blocks.some((b) => b.type === 'rss'))!;
    for (let i = 0; i < 20; i += 1) {
      col.blocks.push({
        id: `sp${i}`,
        type: 'spacer',
        height: 8,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      });
    }
    const put = await t.api('PUT', `/api/designs/${designId}`, {
      document: design.document,
      revision: design.revision,
    });
    expect(put.statusCode, put.body).toBe(200);
    const patch = await t.api('PATCH', `/api/campaigns/${id}`, {
      rss: { ...(await detail(t, id)).rss!.settings, maxItems: 10 },
    });
    expect(patch.statusCode).toBe(204);
    const check = (await t.api('GET', `/api/campaigns/${id}/check`)).json<CampaignCheck>();
    expect(check.issues.find((i) => i.code === 'RSS_EMAIL_TOO_LARGE')?.severity).toBe('error');
  });

  it('refuses the posts block in an automation email', async () => {
    const t = await tenant(ctx, 'alice');
    const check = await withTenant(
      ctx.database.db,
      { organisationId: t.orgId, userId: null },
      (tx) =>
        checkCampaign(
          tx,
          t.orgId,
          {
            kind: 'automation',
            fromName: 'A',
            fromEmail: 'a@alice.example',
            replyTo: '',
            subject: 'Hi',
            audienceId: null,
            segmentId: null,
            excludeAudienceIds: [],
            excludeSegmentIds: [],
          },
          withRssBlock(starterDocument()),
          { countRecipients: false },
        ),
    );
    expect(check.issues.map((i) => i.code)).toContain('RSS_BLOCK_NOT_HERE');
  });
});
