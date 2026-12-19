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
  });
});
