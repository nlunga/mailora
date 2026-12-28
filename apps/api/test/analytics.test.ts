/** Engagement tracking and analytics (slice 15, ADR-0012). */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type {
  AnalyticsOverview,
  AudienceReportRow,
  CampaignPerformanceRow,
  CampaignReport,
} from '@mailora/shared';
import { handleAnalyticsRollup } from '../src/jobs/analytics.js';
import { engagementRates } from '../src/modules/analytics/routes.js';
import { handleCampaignDispatch } from '../src/jobs/campaigns.js';
import { handleCampaignDelivery, type DeliveryDeps } from '../src/jobs/delivery.js';
import { QUEUES, type CampaignDispatchJob } from '../src/jobs/queue.js';
import { transactionExecutor } from '../src/jobs/tx-executor.js';
import { createMemoryProvider } from '../src/delivery/providers.js';
import { signTrackingToken } from '../src/delivery/tracking.js';
import { campaignFixtures, type Seeded } from './campaign-fixtures.js';
import { testSecretBox } from './domain-fixtures.js';
import { parseCountryCsv } from '../src/delivery/geoip.js';
import { ORIGIN, createTestContext, resetDatabase, type TestContext } from './helpers.js';
import { memberWithRole, tenant, type Tenant } from './tenant-helpers.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext({}, { countryLookup: parseCountryCsv(COUNTRIES) });
});
afterAll(async () => ctx.close());
beforeEach(async () => resetDatabase(ctx.owner));

const { seeded, readyCampaign } = campaignFixtures(() => ctx);

const CHROME_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const IPHONE_MAIL =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';

function deps() {
  const provider = createMemoryProvider((m, i) => ({ ok: true, messageId: `msg-${i}-${m.to}` }));
  const d: DeliveryDeps = {
    db: ctx.database.db,
    provider,
    renderer: ctx.app.renderer,
    limiter: { take: async () => {} },
    appOrigin: ORIGIN,
    unsubscribeSecret: ctx.app.config.UNSUBSCRIBE_SECRET,
    settings: { concurrency: 1 },
    domainPolicy: 'require',
    secretBox: testSecretBox,
    enqueue: async () => {},
  };
  return { ...d, provider };
}

/** Send a campaign (ann and eve) through the memory provider. */
async function sent(
  t: Tenant,
  s: Seeded,
  tracking?: { trackOpens?: boolean; trackClicks?: boolean },
) {
  const id = await readyCampaign(t, s);
  if (tracking)
    expect((await t.api('PATCH', `/api/campaigns/${id}`, tracking)).statusCode).toBe(204);
  const res = await t.api('POST', `/api/campaigns/${id}/schedule`, {
    sendAt: 'now',
    confirmRecipients: 2,
  });
  expect(res.statusCode, res.body).toBe(200);
  const jobs = await ctx.owner.query<{ data: CampaignDispatchJob }>(
    `select data from pgboss.job where name = $1 and data->>'campaignId' = $2`,
    [QUEUES.campaignDispatch.name, id],
  );
  await handleCampaignDispatch(ctx.database.db, jobs.rows[0]!.data, async (tx, job) => {
    await ctx.jobs.send(QUEUES.campaignDelivery.name, job, {
      singletonKey: job.campaignId,
      db: transactionExecutor(tx),
    });
  });
  const d = deps();
  await handleCampaignDelivery(d, { organisationId: t.orgId, campaignId: id });
  // Past the "clicked within 10 seconds of sending" scanner rule, but on
  // today's UTC date, which the daily figures are kept by: a run just after
  // midnight UTC failed with "an hour ago" landing on yesterday. In the first
  // 15 seconds of a UTC day, wait until the rule can be met today.
  const sinceMidnight = Date.now() % 86_400_000;
  if (sinceMidnight < 15_000) await new Promise((r) => setTimeout(r, 15_000 - sinceMidnight));
  await ctx.owner.query(
    `update campaign_recipients
       set sent_at = greatest(now() - interval '1 hour', date_trunc('day', now(), 'UTC') + interval '1 second')
     where campaign_id = $1`,
    [id],
  );
  return { id, messages: d.provider.sent };
}

/** A tiny country database (ADR-0033): documentation ranges only. */
const COUNTRIES = [
  '192.0.2.0,192.0.2.255,ZA',
  '198.51.100.0,198.51.100.255,DE',
  '2001:db8::,2001:db8:ffff:ffff:ffff:ffff:ffff:ffff,FR',
].join('\n');
const SOUTH_AFRICA = '192.0.2.10';

const hit = (
  url: string,
  userAgent = CHROME_MAC,
  method: 'GET' | 'HEAD' = 'GET',
  remoteAddress = SOUTH_AFRICA,
) =>
  ctx.app.inject({
    method,
    url: url.replace(ORIGIN, ''),
    headers: { 'user-agent': userAgent },
    remoteAddress,
  });

const links = (html: string) => [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]!);
const pixel = (html: string) => /<img src="([^"]+\/api\/t\/o\/[^"]+)"/.exec(html)?.[1];

async function recipientRow(campaignId: string, email: string) {
  const r = await ctx.owner.query(
    `select r.* from campaign_recipients r join contacts c on c.id = r.contact_id
     where r.campaign_id = $1 and c.email = $2`,
    [campaignId, email],
  );
  return r.rows[0];
}

describe('tracking', () => {
  it('rewrites links and adds an open image, leaving personalised links and the text alone', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const { id, messages } = await sent(t, s);
    const ann = messages.find((m) => m.to === 'ann@example.org')!;
    const hrefs = links(ann.html);
    const tracked = hrefs.filter((h) => h.includes('/api/t/c/'));
    expect(tracked.length).toBeGreaterThan(0);
    expect(hrefs).not.toContain('https://example.com/read');
    // The unsubscribe link is personalised: never sent through tracking.
    expect(hrefs.some((h) => h.startsWith(`${ORIGIN}/unsubscribe/`))).toBe(true);
    expect(pixel(ann.html)).toMatch(/\/api\/t\/o\/[A-Za-z0-9_-]+\.gif$/);
    expect(ann.text).toContain('https://example.com/read');
    expect(ann.text).not.toContain('/api/t/');
    const stored = await ctx.owner.query(
      `select idx, url from campaign_links where campaign_id = $1`,
      [id],
    );
    expect(stored.rows.map((r) => r.url)).toContain('https://example.com/read');
    // Each recipient has their own token.
    const eve = messages.find((m) => m.to === 'eve@example.net')!;
    expect(pixel(eve.html)).not.toBe(pixel(ann.html));
  });

  it('can be turned off per campaign', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const { id, messages } = await sent(t, s, { trackOpens: false, trackClicks: false });
    const html = messages[0]!.html;
    expect(html).not.toContain('/api/t/');
    expect(html).toContain('https://example.com/read');
    expect(
      (await ctx.owner.query(`select 1 from campaign_links where campaign_id = $1`, [id])).rowCount,
    ).toBe(0);
    const detail = await t.api('GET', `/api/campaigns/${id}`);
    expect(detail.json()).toMatchObject({ trackOpens: false, trackClicks: false });
  });

  it('records opens, telling people from Apple’s privacy proxy, and always answers with the image', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const { id, messages } = await sent(t, s);
    const ann = messages.find((m) => m.to === 'ann@example.org')!;
    const eve = messages.find((m) => m.to === 'eve@example.net')!;

    const res = await hit(pixel(ann.html)!, IPHONE_MAIL);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/gif');
    expect(res.headers['cache-control']).toContain('no-store');
    expect((await hit(pixel(eve.html)!, 'Mozilla/5.0')).statusCode).toBe(200);

    expect(await recipientRow(id, 'ann@example.org')).toMatchObject({ open_count: 1 });
    expect((await recipientRow(id, 'ann@example.org')).human_opened_at).not.toBeNull();
    const eveRow = await recipientRow(id, 'eve@example.net');
    expect(eveRow.opened_at).not.toBeNull();
    expect(eveRow.human_opened_at).toBeNull();
    const events = await ctx.owner.query(
      `select agent, client, device, country from email_events where campaign_id = $1 order by id`,
      [id],
    );
    // The country of a person's address only (ADR-0033); a proxy's is not the reader's.
    expect(events.rows).toEqual([
      { agent: 'person', client: 'apple_mail', device: 'mobile', country: 'ZA' },
      { agent: 'privacy_proxy', client: 'apple_mail', device: 'unknown', country: null },
    ]);
    // Nothing identifying is stored.
    const cols = await ctx.owner.query(
      `select column_name from information_schema.columns where table_name = 'email_events'`,
    );
    expect(cols.rows.map((c) => c.column_name)).not.toEqual(
      expect.arrayContaining(['ip_address', 'user_agent']),
    );

    // A forged token gets the image too, and records nothing.
    const forged = await hit(`${ORIGIN}/api/t/o/${'A'.repeat(76)}.gif`);
    expect(forged.statusCode).toBe(200);
    expect(forged.headers['content-type']).toBe('image/gif');
    expect((await ctx.owner.query(`select 1 from email_events`)).rowCount).toBe(2);
  });

  it('redirects clicks only to the stored address, and marks scanners', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const { id, messages } = await sent(t, s);
    const ann = messages.find((m) => m.to === 'ann@example.org')!;
    const link = links(ann.html).find((h) => h.includes('/api/t/c/'))!;

    const res = await hit(link);
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('https://example.com/read');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    const row = await recipientRow(id, 'ann@example.org');
    expect(row).toMatchObject({ click_count: 1 });
    // A click counts as an open (images may have been blocked).
    expect(row.human_opened_at).not.toBeNull();
    expect(row.human_clicked_at).not.toBeNull();

    // A link checker's HEAD request still redirects, but counts as a scanner.
    const eve = messages.find((m) => m.to === 'eve@example.net')!;
    const eveLink = links(eve.html).find((h) => h.includes('/api/t/c/'))!;
    expect((await hit(eveLink, CHROME_MAC, 'HEAD')).statusCode).toBe(302);
    const eveRow = await recipientRow(id, 'eve@example.net');
    expect(eveRow.clicked_at).not.toBeNull();
    expect(eveRow.human_clicked_at).toBeNull();

    // No redirect for an unknown number, a tampered token or another campaign's number.
    expect((await hit(link.replace(/\/\d+$/, '/499'))).statusCode).toBe(404);
    const tampered = link.replace(
      /\/api\/t\/c\/(.)/,
      (_m, c: string) => `/api/t/c/${c === 'A' ? 'B' : 'A'}`,
    );
    const bad = await hit(tampered);
    expect(bad.statusCode).toBe(404);
    expect(bad.headers.location).toBeUndefined();
  });

  it('never redirects to a stored address that is not a web address', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const { id, messages } = await sent(t, s);
    await ctx.owner.query(
      `insert into campaign_links (organisation_id, campaign_id, idx, url) values ($1, $2, 499, 'javascript:alert(1)')`,
      [t.orgId, id],
    );
    const link = links(messages[0]!.html).find((h) => h.includes('/api/t/c/'))!;
    const res = await hit(link.replace(/\/\d+$/, '/499'));
    expect(res.statusCode).toBe(404);
    expect(res.headers.location).toBeUndefined();
  });

  it('redirects an older stored address with non-ASCII characters, encoded', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const { id, messages } = await sent(t, s);
    await ctx.owner.query(
      `insert into campaign_links (organisation_id, campaign_id, idx, url) values ($1, $2, 498, 'https://example.com/café')`,
      [t.orgId, id],
    );
    const link = links(messages[0]!.html).find((h) => h.includes('/api/t/c/'))!;
    const res = await hit(link.replace(/\/\d+$/, '/498'));
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('https://example.com/caf%C3%A9');
  });

  it('marks a click seconds after sending as a scanner', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const { id, messages } = await sent(t, s);
    await ctx.owner.query(`update campaign_recipients set sent_at = now() where campaign_id = $1`, [
      id,
    ]);
    const ann = messages.find((m) => m.to === 'ann@example.org')!;
    await hit(links(ann.html).find((h) => h.includes('/api/t/c/'))!);
    const events = await ctx.owner.query(
      `select agent, country from email_events where campaign_id = $1`,
      [id],
    );
    // A scanner's address is not the reader's: no country (ADR-0033).
    expect(events.rows).toEqual([{ agent: 'scanner', country: null }]);
  });

  it('records a person’s country only, from IPv4, IPv6 and mapped addresses, never the address (ADR-0033)', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const { id, messages } = await sent(t, s);
    const ann = messages.find((m) => m.to === 'ann@example.org')!;
    const eve = messages.find((m) => m.to === 'eve@example.net')!;
    await hit(pixel(ann.html)!, CHROME_MAC, 'GET', '::ffff:198.51.100.7');
    await hit(pixel(ann.html)!, CHROME_MAC, 'GET', '2001:db8::1');
    await hit(pixel(eve.html)!, CHROME_MAC, 'GET', '203.0.113.9'); // not in the database
    const events = await ctx.owner.query(
      `select country from email_events where campaign_id = $1 order by id`,
      [id],
    );
    expect(events.rows.map((r) => r.country)).toEqual(['DE', 'FR', null]);
    // Without a database, nothing is looked up.
    const before = ctx.app.countryLookup;
    (ctx.app as { countryLookup: unknown }).countryLookup = null;
    try {
      await hit(pixel(eve.html)!, CHROME_MAC, 'GET', SOUTH_AFRICA);
    } finally {
      (ctx.app as { countryLookup: unknown }).countryLookup = before;
    }
    const last = await ctx.owner.query(
      `select country from email_events where campaign_id = $1 order by id desc limit 1`,
      [id],
    );
    expect(last.rows[0].country).toBeNull();
    // The function keeps a country only for a person, and only as a code;
    // the previous release's eight-argument call still works (no country).
    const recipient = await recipientRow(id, 'ann@example.org');
    const call = (agent: string, country: string | null) =>
      ctx.owner.query(
        `select app_record_email_event($1, $2, $3, 'open', null, $4, 'other', 'desktop', $5)`,
        [t.orgId, id, recipient.id, agent, country],
      );
    await call('privacy_proxy', 'ZA');
    await call('scanner', 'ZA');
    await call('person', 'za');
    await call('person', '192.0.2.1');
    await ctx.owner.query(
      `select app_record_email_event($1, $2, $3, 'open', null, 'person', 'other', 'desktop')`,
      [t.orgId, id, recipient.id],
    );
    const direct = await ctx.owner.query(
      `select agent, country from email_events where campaign_id = $1 order by id desc limit 5`,
      [id],
    );
    expect(direct.rows.reverse()).toEqual([
      { agent: 'privacy_proxy', country: null },
      { agent: 'scanner', country: null },
      { agent: 'person', country: null },
      { agent: 'person', country: null },
      { agent: 'person', country: null },
    ]);
    // And the table refuses a country on anyone else's event, or a non-code.
    const insert = (agent: string, country: string) =>
      ctx.owner.query(
        `insert into email_events (organisation_id, campaign_id, recipient_id, kind, agent, client, device, country)
         values ($1, $2, $3, 'open', $4, 'x', 'x', $5)`,
        [t.orgId, id, recipient.id, agent, country],
      );
    await expect(insert('scanner', 'ZA')).rejects.toThrow(/email_events_country/);
    await expect(insert('person', 'zaf')).rejects.toThrow(/email_events_country/);
  });

  it('caps what one recipient can record', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const { id } = await sent(t, s);
    const row = await recipientRow(id, 'ann@example.org');
    for (let i = 0; i < 55; i += 1) {
      await ctx.owner.query(
        `select app_record_email_event($1, $2, $3, 'open', null, 'person', 'other', 'desktop', null)`,
        [t.orgId, id, row.id],
      );
    }
    expect(await recipientRow(id, 'ann@example.org')).toMatchObject({ open_count: 50 });
    const events = await ctx.owner.query(
      `select count(*)::int as n from email_events where recipient_id = $1`,
      [row.id],
    );
    expect(events.rows[0].n).toBe(50);
    // Another organisation's ids match nothing.
    const other = await tenant(ctx, 'Bob');
    const none = await ctx.owner.query(
      `select app_record_email_event($1, $2, $3, 'open', null, 'person', 'other', 'desktop', null) as url`,
      [other.orgId, id, row.id],
    );
    expect(none.rows[0].url).toBeNull();
    // A token for that recipient under the wrong organisation is refused before the database.
    const token = signTrackingToken('wrong-secret', {
      organisationId: t.orgId,
      campaignId: id,
      recipientId: Number(row.id),
    });
    await hit(`${ORIGIN}/api/t/o/${token}.gif`);
    expect(await recipientRow(id, 'ann@example.org')).toMatchObject({ open_count: 50 });
  });
});

describe('reports', () => {
  async function engaged(t: Tenant, s: Seeded) {
    const { id, messages } = await sent(t, s);
    const ann = messages.find((m) => m.to === 'ann@example.org')!;
    const eve = messages.find((m) => m.to === 'eve@example.net')!;
    await hit(pixel(ann.html)!, IPHONE_MAIL);
    await hit(pixel(ann.html)!, IPHONE_MAIL);
    await hit(pixel(eve.html)!, 'Mozilla/5.0');
    await hit(
      links(ann.html).find((h) => h.includes('/api/t/c/'))!,
      CHROME_MAC,
    );
    return id;
  }

  it('rolls figures up into campaign and daily stats, and reports them', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await engaged(t, s);
    const dirty = await ctx.owner.query(`select campaign_id from analytics_dirty`);
    expect(dirty.rows).toEqual([{ campaign_id: id }]);

    expect(await handleAnalyticsRollup(ctx.database.db)).toMatchObject({
      campaigns: 1,
      organisations: 1,
    });
    expect((await ctx.owner.query(`select 1 from analytics_dirty`)).rowCount).toBe(0);

    const res = await t.api('GET', `/api/campaigns/${id}/report`);
    expect(res.statusCode, res.body).toBe(200);
    const r = res.json<CampaignReport>();
    expect(r.totals).toMatchObject({
      sent: 2,
      delivered: null, // the SMTP relay does not report deliveries
      opensUnique: 2,
      opensHumanUnique: 1,
      opensTotal: 3,
      clicksUnique: 1,
      clicksHumanUnique: 1,
      clicksTotal: 1,
    });
    expect(r.rates.openRate).toBe(0.5);
    expect(r.rates.clickRate).toBe(0.5);
    expect(r.rates.clickToOpenRate).toBe(1);
    expect(r.links[0]).toMatchObject({
      url: 'https://example.com/read',
      clicks: 1,
      uniqueClicks: 1,
      humanUniqueClicks: 1,
    });
    expect(r.devices).toEqual({ mobile: 1 });
    expect(r.clients).toEqual({ apple_mail: 2 });
    // Ann opened and clicked from South Africa: one person. Eve's proxy is not counted.
    expect(r.countries).toEqual({ ZA: 1 });
    expect(r.timeline.reduce((n, p) => n + p.opens, 0)).toBe(1);

    const today = new Date().toISOString().slice(0, 10);
    const daily = await ctx.owner.query(
      `select sent, human_opens, human_clicks from org_daily_stats where organisation_id = $1 and day = $2`,
      [t.orgId, today],
    );
    expect(daily.rows).toEqual([{ sent: 2, human_opens: 1, human_clicks: 1 }]);
  });

  it('keeps the marks when a refresh fails, and takes them once it succeeds', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await engaged(t, s);
    await ctx.owner.query(`create function pg_temp_fail() returns trigger language plpgsql as $$
      begin raise exception 'refresh failed'; end $$`);
    await ctx.owner.query(
      `create trigger fail_stats before insert or update on campaign_stats for each row execute function pg_temp_fail()`,
    );
    try {
      await expect(handleAnalyticsRollup(ctx.database.db)).rejects.toThrow();
      expect(
        (await ctx.owner.query(`select 1 from analytics_dirty where campaign_id = $1`, [id]))
          .rowCount,
      ).toBe(1);
    } finally {
      await ctx.owner.query(`drop trigger fail_stats on campaign_stats`);
      await ctx.owner.query(`drop function pg_temp_fail()`);
    }
    await handleAnalyticsRollup(ctx.database.db);
    expect((await ctx.owner.query(`select 1 from analytics_dirty`)).rowCount).toBe(0);
  });

  it('computes period rates from the campaigns that started in it', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await engaged(t, s);
    await handleAnalyticsRollup(ctx.database.db);
    // The campaign started long ago; its opens today still count as activity,
    // but there is no campaign in the period to rate.
    await ctx.owner.query(
      `update campaigns set started_at = now() - interval '60 days' where id = $1`,
      [id],
    );
    const o = (await t.api('GET', '/api/analytics/overview')).json<AnalyticsOverview>();
    expect(o.current.humanOpens).toBe(1);
    expect(o.current.rates.openRate).toBeNull();
    expect(o.campaigns).toEqual([]);
  });

  it('shows automation activity: runs entered and finished in the period, and the busiest automations', async () => {
    const t = await tenant(ctx);
    const auto = async (name: string) =>
      (
        await ctx.owner.query<{ id: string }>(
          `insert into automations (organisation_id, name, status, trigger, graph, published_trigger, published_graph, activated_at)
           values ($1, $2, 'active', '{}', '{}', '{}', '{}', now()) returning id`,
          [t.orgId, name],
        )
      ).rows[0]!.id;
    const welcome = await auto('Welcome');
    const winback = await auto('Win-back');
    const run = async (
      automation: string,
      status: string,
      entered: string,
      finished: string | null,
    ) => {
      const c = await ctx.owner.query<{ id: string }>(
        `insert into contacts (organisation_id, email) values ($1, gen_random_uuid() || '@example.com') returning id`,
        [t.orgId],
      );
      await ctx.owner.query(
        `insert into automation_runs (organisation_id, automation_id, contact_id, status, entered_at, finished_at)
         values ($1, $2, $3, $4, now() - $5::interval, now() - $6::interval)`,
        [t.orgId, automation, c.rows[0]!.id, status, entered, finished],
      );
    };
    await run(welcome, 'completed', '2 days', '1 day');
    await run(welcome, 'waiting', '1 day', null);
    await run(welcome, 'exited', '3 days', '2 days');
    await run(winback, 'failed', '5 days', '4 days');
    // Entered in the previous period, finished in this one.
    await run(winback, 'completed', '40 days', '3 days');
    // Entirely in the previous period.
    await run(winback, 'completed', '45 days', '44 days');
    // Another organisation's runs never count.
    const other = await tenant(ctx, 'Other');
    const theirs = (
      await ctx.owner.query<{ id: string }>(
        `insert into automations (organisation_id, name, status, trigger, graph, published_trigger, published_graph, activated_at)
         values ($1, 'Theirs', 'active', '{}', '{}', '{}', '{}', now()) returning id`,
        [other.orgId],
      )
    ).rows[0]!.id;
    const oc = await ctx.owner.query<{ id: string }>(
      `insert into contacts (organisation_id, email) values ($1, 'x@example.com') returning id`,
      [other.orgId],
    );
    await ctx.owner.query(
      `insert into automation_runs (organisation_id, automation_id, contact_id, status, entered_at)
       values ($1, $2, $3, 'active', now() - interval '1 day')`,
      [other.orgId, theirs, oc.rows[0]!.id],
    );

    const o = (await t.api('GET', '/api/analytics/overview')).json<AnalyticsOverview>();
    expect(o.automations.current).toEqual({ entered: 4, completed: 2, exited: 1, failed: 1 });
    expect(o.automations.previous).toEqual({ entered: 2, completed: 1, exited: 0, failed: 0 });
    expect(o.automations.inProgress).toBe(1);
    expect(o.automations.top.map((r) => [r.name, r.entered, r.completed])).toEqual([
      ['Welcome', 3, 1],
      ['Win-back', 1, 0],
    ]);
    expect(JSON.stringify(o.automations)).not.toContain('Theirs');
  });

  it('computes a report opened before the first rollup, and refuses unsent campaigns', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await engaged(t, s);
    const r = (await t.api('GET', `/api/campaigns/${id}/report`)).json<CampaignReport>();
    expect(r.totals.opensHumanUnique).toBe(1);
    const draft = await readyCampaign(t, s);
    const res = await t.api('GET', `/api/campaigns/${draft}/report`);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('NOT_SENT');
  });

  it('recomputes a report with new activity once its figures are a few seconds old', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const { id, messages } = await sent(t, s);
    const first = (await t.api('GET', `/api/campaigns/${id}/report`)).json<CampaignReport>();
    expect(first.totals.opensUnique).toBe(0);
    await hit(pixel(messages[0]!.html)!, IPHONE_MAIL);
    // Just computed: served as is.
    const soon = (await t.api('GET', `/api/campaigns/${id}/report`)).json<CampaignReport>();
    expect(soon.totals.opensUnique).toBe(0);
    await ctx.owner.query(
      `update campaign_stats set refreshed_at = now() - interval '20 seconds' where campaign_id = $1`,
      [id],
    );
    const later = (await t.api('GET', `/api/campaigns/${id}/report`)).json<CampaignReport>();
    expect(later.totals.opensUnique).toBe(1);
    // The rollup still has the campaign to do (for the daily figures).
    expect(
      (await ctx.owner.query(`select 1 from analytics_dirty where campaign_id = $1`, [id]))
        .rowCount,
    ).toBe(1);
  });

  it('shows the dashboard with a comparison period, campaigns, growth and activity', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await engaged(t, s);
    await handleAnalyticsRollup(ctx.database.db);
    const res = await t.api('GET', '/api/analytics/overview');
    expect(res.statusCode, res.body).toBe(200);
    const o = res.json<AnalyticsOverview>();
    expect(o.days).toHaveLength(30);
    expect(o.current).toMatchObject({
      sent: 2,
      humanOpens: 1,
      humanClicks: 1,
      campaignsSent: 1,
      newContacts: 5,
    });
    expect(o.current.rates.openRate).toBe(0.5);
    expect(o.previous).toMatchObject({ sent: 0, campaignsSent: 0 });
    expect(o.previous.rates.openRate).toBeNull();
    // ann, eve and cat... only subscribed, active contacts count.
    expect(o.contacts.total).toBe(5);
    expect(o.contacts.activeSubscribers).toBeGreaterThan(0);
    expect(o.campaigns.map((c) => c.id)).toEqual([id]);
    expect(o.activity.map((a) => a.action)).toEqual(
      expect.arrayContaining(['campaign.sending', 'campaign.completed']),
    );
    expect(o.days.at(-1)).toMatchObject({ sent: 2, humanOpens: 1 });

    // Custom ranges are validated.
    expect(
      (await t.api('GET', '/api/analytics/overview?from=2026-12-10&to=2026-12-01')).statusCode,
    ).toBe(400);
    expect(
      (await t.api('GET', '/api/analytics/overview?from=2020-01-01&to=2026-12-01')).statusCode,
    ).toBe(400);
  });

  it('compares campaigns, lists performance and reports audiences, within the organisation', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await engaged(t, s);
    await handleAnalyticsRollup(ctx.database.db);
    const list = (await t.api('GET', '/api/analytics/campaigns')).json<{
      campaigns: CampaignPerformanceRow[];
    }>();
    expect(list.campaigns).toHaveLength(1);
    expect(list.campaigns[0]).toMatchObject({ id, audienceName: 'Newsletter' });

    const other = await tenant(ctx, 'Bob');
    const cmp = await t.api('GET', `/api/analytics/compare?ids=${id}`);
    expect(cmp.json<{ campaigns: CampaignPerformanceRow[] }>().campaigns.map((c) => c.id)).toEqual([
      id,
    ]);
    const theirs = await other.api('GET', `/api/analytics/compare?ids=${id}`);
    expect(theirs.json<{ campaigns: unknown[] }>().campaigns).toEqual([]);
    expect((await other.api('GET', `/api/campaigns/${id}/report`)).statusCode).toBe(404);
    expect((await t.api('GET', `/api/analytics/compare?ids=a,b`)).statusCode).toBe(400);

    const aud = (await t.api('GET', '/api/analytics/audiences')).json<{
      audiences: AudienceReportRow[];
    }>();
    const newsletter = aud.audiences.find((a) => a.name === 'Newsletter')!;
    expect(newsletter).toMatchObject({ campaignsSent: 1, openRate: 0.5 });
  });

  it('exports the report, the campaign list and (with export permission) recipient activity', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await engaged(t, s);
    await handleAnalyticsRollup(ctx.database.db);
    const report = await t.api('GET', `/api/campaigns/${id}/report.csv`);
    expect(report.statusCode).toBe(200);
    expect(report.headers['content-type']).toContain('text/csv');
    expect(report.body).toContain('unique_opens_people_estimated,1');
    expect(report.body).toContain('https://example.com/read,1,1,1');
    expect(report.body).toContain('country,people_estimated\r\nZA,1\r\n');
    expect(report.body).toContain(
      'ZA,1\r\n\r\n"IP geolocation by DB-IP (https://db-ip.com), CC BY 4.0"\r\n',
    );
    expect((await t.api('GET', '/api/analytics/campaigns.csv')).body).toContain(
      'open_rate_percent',
    );

    const activity = await t.api('GET', `/api/campaigns/${id}/activity.csv`);
    expect(activity.statusCode).toBe(200);
    const lines = activity.body.trim().split('\r\n');
    expect(lines).toHaveLength(3);
    expect(lines.find((l) => l.startsWith('ann@example.org'))).toMatch(/,yes,2,.*,yes,1$/);
    const audit = await ctx.owner.query(
      `select 1 from audit_logs where action = 'campaign.activity_exported'`,
    );
    expect(audit.rowCount).toBe(1);
  });

  it('lets members with analytics read reports, and only exporters download activity', async () => {
    const { owner, api } = await memberWithRole(ctx, 'campaign_manager');
    const s = await seeded(owner);
    const id = await engaged(owner, s);
    expect((await api('GET', `/api/campaigns/${id}/report`)).statusCode).toBe(200);
    expect((await api('GET', '/api/analytics/overview')).statusCode).toBe(200);
    expect((await api('GET', `/api/campaigns/${id}/activity.csv`)).statusCode).toBe(403);
    const analyst = await memberWithRole(ctx, 'analyst');
    expect((await analyst.api('GET', '/api/analytics/overview')).statusCode).toBe(200);
  });
});

describe('rates', () => {
  it('measures opens and clicks against emails that did not bounce', () => {
    const r = engagementRates({
      sent: 100,
      hardBounces: 15,
      softBounces: 5,
      complaints: 1,
      unsubscribes: 2,
      opens: 40,
      clicks: 8,
    });
    expect(r).toEqual({
      openRate: 0.5,
      clickRate: 0.1,
      clickToOpenRate: 0.2,
      bounceRate: 0.2,
      complaintRate: 0.01,
      unsubscribeRate: 0.02,
    });
    expect(
      engagementRates({
        sent: 0,
        hardBounces: 0,
        softBounces: 0,
        complaints: 0,
        unsubscribes: 0,
        opens: 0,
        clicks: 0,
      }).openRate,
    ).toBeNull();
  });
});

describe('date validation', () => {
  it('refuses impossible dates instead of failing', async () => {
    const t = await tenant(ctx);
    for (const q of [
      'to=2026-13-01',
      'from=2026-02-31&to=2026-03-05',
      'from=0001-01-01&to=0001-12-31',
    ]) {
      const res = await t.api('GET', `/api/analytics/overview?${q}`);
      expect(res.statusCode, q).toBe(400);
    }
  });
});
