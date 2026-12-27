/**
 * Opt-in volume measurement (AUD-147): counting, freezing, delivering and reporting a
 * 100,000-recipient campaign. Not part of the normal run; see PERFORMANCE_STRATEGY.md.
 *
 *   MAILORA_VOLUME=100000 npx vitest run test/delivery-volume.test.ts
 *
 * The provider is in memory and the rate limiter is off, so delivery numbers are the engine's
 * own overhead (claim, consent re-check, personalise, record), not a provider's speed.
 */
/* eslint-disable no-console -- a measurement that reports its numbers */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DeliverabilityOverview } from '@mailora/shared';
import type { CampaignDetail } from '@mailora/shared';
import { handleCampaignDispatch } from '../src/jobs/campaigns.js';
import { handleCampaignDelivery, type DeliveryDeps } from '../src/jobs/delivery.js';
import { QUEUES, type CampaignDispatchJob } from '../src/jobs/queue.js';
import type { DeliveryProvider } from '../src/delivery/providers.js';
import { campaignFixtures } from './campaign-fixtures.js';
import { testSecretBox } from './domain-fixtures.js';
import { ORIGIN, createTestContext, resetDatabase, type TestContext } from './helpers.js';
import { tenant } from './tenant-helpers.js';

const VOLUME = Number(process.env.MAILORA_VOLUME ?? 0);

let ctx: TestContext;
const { seeded, readyCampaign, detail } = campaignFixtures(() => ctx);

async function timed<T>(label: string, fn: () => Promise<T>): Promise<T> {
  const start = performance.now();
  const result = await fn();
  console.log(`${label}: ${Math.round(performance.now() - start)} ms`);
  return result;
}

describe.runIf(VOLUME > 0)(`delivery at ${VOLUME} recipients`, () => {
  beforeAll(async () => {
    ctx = await createTestContext({});
    await resetDatabase(ctx.owner);
  });
  afterAll(async () => {
    await resetDatabase(ctx.owner);
    await ctx.close();
  });

  it('counts, freezes, delivers and reports', { timeout: 30 * 60_000 }, async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    await ctx.owner.query(
      `with c as (
         insert into contacts (organisation_id, email, first_name)
         select $1, 'v' || g || '@example.com', 'Vol' from generate_series(1, $3::int) g
         returning id
       )
       insert into audience_memberships (organisation_id, audience_id, contact_id, status, source, subscribed_at)
       select $1, $2, id, 'subscribed', 'import', now() from c`,
      [t.orgId, s.newsletter, VOLUME],
    );
    await ctx.owner.query('analyze');
    const id = await readyCampaign(t, s);
    const expected = VOLUME + 2; // ann and eve from the fixtures

    const check = await timed('check (count recipients)', () =>
      t.api('GET', `/api/campaigns/${id}/check`),
    );
    expect(check.statusCode).toBe(200);
    expect(check.json<{ recipients: number }>().recipients).toBe(expected);

    const scheduled = await t.api('POST', `/api/campaigns/${id}/schedule`, {
      sendAt: 'now',
      confirmRecipients: expected,
    });
    expect(scheduled.statusCode, scheduled.body).toBe(200);
    const jobs = await ctx.owner.query<{ data: CampaignDispatchJob }>(
      `select data from pgboss.job where name = $1 and data->>'campaignId' = $2`,
      [QUEUES.campaignDispatch.name, id],
    );
    const dispatched = await timed('dispatch (freeze recipients)', () =>
      handleCampaignDispatch(ctx.database.db, jobs.rows[0]!.data),
    );
    expect(dispatched.status).toBe('queued');

    // Counts instead of keeping messages, so memory reflects the engine alone.
    let sent = 0;
    let bytes = 0;
    const provider: DeliveryProvider = {
      name: 'memory',
      send: async (m) => {
        sent += 1;
        bytes += m.html.length;
        return { ok: true, messageId: `v-${sent}` };
      },
      close: () => {},
    };
    const deps: DeliveryDeps = {
      db: ctx.database.db,
      provider,
      renderer: ctx.app.renderer,
      limiter: { take: async () => {} },
      appOrigin: ORIGIN,
      unsubscribeSecret: ctx.app.config.UNSUBSCRIBE_SECRET,
      settings: { sliceMs: 30_000 },
      domainPolicy: 'require',
      secretBox: testSecretBox,
      enqueue: async () => {},
    };

    // Progress while half-way: the campaign page polls this every 4 seconds.
    const memoryBefore = process.memoryUsage().rss;
    const start = performance.now();
    let runs = 0;
    let progressMs = 0;
    for (;;) {
      runs += 1;
      const outcome = await handleCampaignDelivery(deps, {
        organisationId: t.orgId,
        campaignId: id,
      });
      if (runs === 1) {
        const p = performance.now();
        await detail(t, id);
        progressMs = performance.now() - p;
      }
      if (outcome.status !== 'continuing') break;
    }
    const seconds = (performance.now() - start) / 1000;
    console.log(
      `delivery: ${sent} messages (${Math.round(bytes / sent / 1024)} KB HTML each) in ` +
        `${seconds.toFixed(1)} s over ${runs} runs (${Math.round(sent / seconds)}/s engine overhead), ` +
        `RSS ${Math.round(memoryBefore / 2 ** 20)} → ${Math.round(process.memoryUsage().rss / 2 ** 20)} MB`,
    );
    console.log(`progress during delivery (campaign detail): ${Math.round(progressMs)} ms`);
    expect(sent).toBe(expected);

    const done = await timed('campaign detail after delivery', () => detail(t, id));
    expect((done as CampaignDetail).delivery).toMatchObject({ sent: expected });
    const page = await timed('delivery log, first page', () =>
      t.api('GET', `/api/campaigns/${id}/recipients`),
    );
    expect(page.statusCode).toBe(200);
    const later = await timed('delivery log, sent filter', () =>
      t.api('GET', `/api/campaigns/${id}/recipients?status=sent`),
    );
    expect(later.statusCode).toBe(200);

    // The deliverability overview (slice 14) over 100k sends, with 2% bounced.
    await ctx.owner.query(
      `update campaign_recipients set bounced_at = now(), bounce_type = 'hard'
       where campaign_id = $1 and random() < 0.02`,
      [id],
    );
    await ctx.owner.query('analyze campaign_recipients');
    const overview = await timed('deliverability overview', () =>
      t.api('GET', '/api/deliverability'),
    );
    expect(overview.statusCode).toBe(200);
    expect(overview.json<DeliverabilityOverview>().totals.sent).toBe(expected);

    // Analytics (slice 15). Recording through the function, one call per hit,
    // as the tracking endpoints do, for a sample of recipients.
    const sample = await ctx.owner.query<{ id: string }>(
      `select id from campaign_recipients where campaign_id = $1 order by id limit 2000`,
      [id],
    );
    const recordStart = performance.now();
    for (const r of sample.rows) {
      await ctx.owner.query(
        `select app_record_email_event($1, $2, $3, 'open', null, 'person', 'apple_mail', 'mobile', null)`,
        [t.orgId, id, r.id],
      );
    }
    const recordMs = performance.now() - recordStart;
    console.log(
      `record open: ${sample.rows.length} in ${Math.round(recordMs)} ms ` +
        `(${(recordMs / sample.rows.length).toFixed(2)} ms each, sequential)`,
    );
    // Then engagement across the campaign in bulk: 40% open, 5% click.
    await ctx.owner.query(
      `with o as (
         update campaign_recipients set opened_at = sent_at + interval '1 hour',
           human_opened_at = sent_at + interval '1 hour', open_count = 1
         where campaign_id = $1 and random() < 0.4 returning id, organisation_id
       )
       insert into email_events (organisation_id, campaign_id, recipient_id, kind, agent, client, device)
       select organisation_id, $1, id, 'open', 'person', 'apple_mail', 'mobile' from o`,
      [id],
    );
    await ctx.owner.query(
      `with c as (
         update campaign_recipients set clicked_at = sent_at + interval '2 hours',
           human_clicked_at = sent_at + interval '2 hours', click_count = 1
         where campaign_id = $1 and opened_at is not null and random() < 0.125
         returning id, organisation_id
       )
       insert into email_events (organisation_id, campaign_id, recipient_id, kind, link_idx, agent, client, device)
       select organisation_id, $1, id, 'click', 0, 'person', 'browser', 'desktop' from c`,
      [id],
    );
    await ctx.owner.query('analyze');
    const events = await ctx.owner.query<{ n: number }>(
      `select count(*)::int as n from email_events where campaign_id = $1`,
      [id],
    );
    await ctx.owner.query(
      `insert into analytics_dirty (organisation_id, campaign_id) values ($1, $2) on conflict do nothing`,
      [t.orgId, id],
    );
    const { handleAnalyticsRollup } = await import('../src/jobs/analytics.js');
    const rolled = await timed(`analytics rollup (${events.rows[0]!.n} events)`, () =>
      handleAnalyticsRollup(ctx.database.db),
    );
    expect(rolled.campaigns).toBe(1);
    const report = await timed('campaign report (from rollup)', () =>
      t.api('GET', `/api/campaigns/${id}/report`),
    );
    expect(report.statusCode).toBe(200);
    await ctx.owner.query(`delete from campaign_stats where campaign_id = $1`, [id]);
    const inline = await timed('campaign report (computed on view)', () =>
      t.api('GET', `/api/campaigns/${id}/report`),
    );
    expect(inline.json().totals.sent).toBe(expected);
    const dash = await timed('analytics overview (30 days)', () =>
      t.api('GET', '/api/analytics/overview'),
    );
    expect(dash.statusCode).toBe(200);
    const year = await timed('analytics overview (366 days)', () =>
      t.api(
        'GET',
        `/api/analytics/overview?from=${new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10)}`,
      ),
    );
    expect(year.statusCode).toBe(200);
    const csvMemory = process.memoryUsage().rss;
    const csv = await timed('recipient activity CSV', () =>
      t.api('GET', `/api/campaigns/${id}/activity.csv`),
    );
    expect(csv.statusCode).toBe(200);
    console.log(
      `activity CSV: ${Math.round(csv.body.length / 2 ** 20)} MB, RSS ` +
        `${Math.round(csvMemory / 2 ** 20)} → ${Math.round(process.memoryUsage().rss / 2 ** 20)} MB (inject buffers the body)`,
    );
  });
});
