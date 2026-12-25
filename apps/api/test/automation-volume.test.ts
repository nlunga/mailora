/**
 * Opt-in volume measurement for automations (slice 16): enrolment, the worker's
 * steps, delivery of an automation email, the builder's counts and the date sweep,
 * over an audience of MAILORA_VOLUME contacts. Not part of the normal run; see
 * PERFORMANCE_STRATEGY.md.
 *
 *   MAILORA_VOLUME=100000 npx vitest run test/automation-volume.test.ts
 *
 * The provider is in memory and webhooks are not called, so the numbers are the
 * engine's own overhead.
 */
/* eslint-disable no-console -- a measurement that reports its numbers */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AutomationDetail, AutomationEmail } from '@mailora/shared';
import { handleAutomationSweep, handleAutomationTick } from '../src/jobs/automations.js';
import { handleCampaignDelivery, type DeliveryDeps } from '../src/jobs/delivery.js';
import type { DeliveryProvider } from '../src/delivery/providers.js';
import { withTenant } from '../src/db/tenant.js';
import { recordContactEvents } from '../src/modules/contacts/service.js';
import { campaignFixtures } from './campaign-fixtures.js';
import { testSecretBox } from './domain-fixtures.js';
import { ORIGIN, createTestContext, resetDatabase, type TestContext } from './helpers.js';
import { tenant } from './tenant-helpers.js';

const VOLUME = Number(process.env.MAILORA_VOLUME ?? 0);
/** Contacts that enter the tag automation: a bulk "add tag" over a large selection. */
const ENROL = Math.min(VOLUME, 20_000);

let ctx: TestContext;
const { seeded, created, sendableDocument } = campaignFixtures(() => ctx);

async function timed<T>(label: string, fn: () => Promise<T>): Promise<T> {
  const start = performance.now();
  const result = await fn();
  console.log(`${label}: ${Math.round(performance.now() - start)} ms`);
  return result;
}

describe.runIf(VOLUME > 0)(`automations at ${VOLUME} contacts`, () => {
  beforeAll(async () => {
    ctx = await createTestContext({});
    await resetDatabase(ctx.owner);
  });
  afterAll(async () => {
    await resetDatabase(ctx.owner);
    await ctx.close();
  });

  it('enrols, runs, delivers, counts and sweeps', { timeout: 30 * 60_000 }, async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const birthday = await created(t, '/api/custom-fields', {
      label: 'Birthday',
      key: 'birthday',
      type: 'date',
    });
    // Birthdays spread over the year: about 1 in 365 is today.
    await ctx.owner.query(
      `with c as (
         insert into contacts (organisation_id, email, first_name, attributes)
         select $1, 'v' || g || '@example.com', 'Vol',
                jsonb_build_object($4::text, (date '1990-01-01' + (g % 365))::text)
         from generate_series(1, $3::int) g
         returning id
       )
       insert into audience_memberships (organisation_id, audience_id, contact_id, status, source, subscribed_at)
       select $1, $2, id, 'subscribed', 'import', now() from c`,
      [t.orgId, s.newsletter, VOLUME, birthday],
    );
    await ctx.owner.query('analyze');

    // A tag automation: email, then three instant steps, then a wait.
    const vip = await created(t, '/api/tags', { name: 'VIP' });
    const seen = await created(t, '/api/tags', { name: 'Welcomed' });
    const id = await created(t, '/api/automations', {
      name: 'VIP welcome',
      audienceId: s.newsletter,
      trigger: { type: 'tag_added', tagId: vip },
    });
    const made = await t.api('POST', `/api/automations/${id}/emails`, {});
    const email = made.json<AutomationEmail>();
    await ctx.owner.query('update email_designs set document = $1 where id = $2', [
      JSON.stringify(sendableDocument()),
      email.designId,
    ]);
    await t.api('PATCH', `/api/automations/${id}/emails/${email.campaignId}`, {
      fromName: 'Alice Org',
      fromEmail: 'news@alice.example',
      subject: 'Welcome, {{contact.first_name|there}}',
    });
    const current = await t.api('GET', `/api/automations/${id}`);
    const saved = await t.api('PATCH', `/api/automations/${id}`, {
      revision: current.json<AutomationDetail>().revision,
      graph: {
        start: 'n1',
        nodes: [
          { id: 'n1', type: 'send_email', config: { campaignId: email.campaignId }, next: 'n2' },
          { id: 'n2', type: 'add_tag', config: { tagId: seen }, next: 'n3' },
          {
            id: 'n3',
            type: 'update_field',
            config: { field: 'first_name', value: 'Welcomed' },
            next: 'n4',
          },
          { id: 'n4', type: 'remove_tag', config: { tagId: vip }, next: 'n5' },
          { id: 'n5', type: 'wait', config: { amount: 1, unit: 'days' }, next: null },
        ],
      },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    const published = await t.api('POST', `/api/automations/${id}/publish`);
    expect(published.statusCode, published.body).toBe(200);

    // Enrolment, in the chunks a bulk "add tag" job writes (1000 contacts each).
    const ids = (
      await ctx.owner.query<{ id: string }>(
        `select id from contacts where organisation_id = $1 and email like 'v%' order by id limit $2`,
        [t.orgId, ENROL],
      )
    ).rows.map((r) => r.id);
    const enrolStart = performance.now();
    for (let i = 0; i < ids.length; i += 1000) {
      const chunk = ids.slice(i, i + 1000);
      await withTenant(ctx.database.db, { organisationId: t.orgId, userId: null }, async (tx) => {
        await ctx.owner.query(
          `insert into contact_tags (organisation_id, contact_id, tag_id)
           select $1, unnest($2::uuid[]), $3 on conflict do nothing`,
          [t.orgId, chunk, vip],
        );
        await recordContactEvents(
          tx,
          { organisationId: t.orgId, actorUserId: null, ipAddress: null },
          chunk.map((contactId) => ({
            contactId,
            kind: 'tags_changed' as const,
            source: 'manual' as const,
            metadata: { added: ['VIP'] },
            trigger: { tagIdsAdded: [vip] },
          })),
        );
      });
    }
    const enrolMs = performance.now() - enrolStart;
    const entered = await ctx.owner.query<{ n: number }>(
      'select count(*)::int as n from automation_runs where automation_id = $1',
      [id],
    );
    expect(entered.rows[0]!.n).toBe(ENROL);
    console.log(
      `enrolment: ${ENROL} contacts in ${Math.round(enrolMs)} ms ` +
        `(${((enrolMs / ENROL) * 1000).toFixed(0)} µs each, history included)`,
    );

    // The worker: each run sends (queues) the email, takes three steps, then waits.
    let enqueued = 0;
    const deps = {
      db: ctx.database.db,
      secretBox: testSecretBox,
      concurrency: 2,
      enqueueDelivery: async () => {
        enqueued += 1;
      },
      sendWebhook: async () => ({ ok: true as const, status: 200 }),
    };
    const memoryBefore = process.memoryUsage().rss;
    const tickStart = performance.now();
    let runs = 0;
    let steps = 0;
    let ticks = 0;
    for (;;) {
      ticks += 1;
      const outcome = await handleAutomationTick(deps, { budgetMs: 45_000 });
      runs += outcome.runs;
      steps += outcome.steps;
      expect(outcome.errors).toBe(0);
      if (outcome.runs === 0) break;
    }
    const tickSeconds = (performance.now() - tickStart) / 1000;
    console.log(
      `worker (concurrency 2): ${runs} runs, ${steps} steps in ${tickSeconds.toFixed(1)} s over ${ticks} ticks ` +
        `(${Math.round(steps / tickSeconds)} steps/s, ${Math.round(runs / tickSeconds)} runs/s), ` +
        `RSS ${Math.round(memoryBefore / 2 ** 20)} → ${Math.round(process.memoryUsage().rss / 2 ** 20)} MB`,
    );
    const waiting = await ctx.owner.query<{ n: number }>(
      `select count(*)::int as n from automation_runs where automation_id = $1 and status = 'waiting' and node_id = 'n5'`,
      [id],
    );
    expect(waiting.rows[0]!.n).toBe(ENROL);
    expect(enqueued).toBeGreaterThan(0);

    // Delivery of the automation email to everyone queued.
    let sent = 0;
    const provider: DeliveryProvider = {
      name: 'memory',
      send: async () => {
        sent += 1;
        return { ok: true, messageId: `v-${sent}` };
      },
      close: () => {},
    };
    const delivery: DeliveryDeps = {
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
    const deliveryStart = performance.now();
    let deliveryRuns = 0;
    for (;;) {
      deliveryRuns += 1;
      const outcome = await handleCampaignDelivery(delivery, {
        organisationId: t.orgId,
        campaignId: email.campaignId,
      });
      if (outcome.status !== 'continuing') {
        expect(outcome.status).toBe('idle');
        break;
      }
    }
    const deliverySeconds = (performance.now() - deliveryStart) / 1000;
    console.log(
      `delivery: ${sent} messages in ${deliverySeconds.toFixed(1)} s over ${deliveryRuns} runs ` +
        `(${Math.round(sent / deliverySeconds)}/s engine overhead), email left idle`,
    );
    expect(sent).toBe(ENROL);

    // What people see while it runs.
    await ctx.owner.query('analyze');
    const builder = await timed('builder (counts per step and status)', () =>
      t.api('GET', `/api/automations/${id}`),
    );
    expect(builder.json<AutomationDetail>().steps.n5).toEqual({ current: ENROL, done: 0 });
    const list = await timed('automation list', () => t.api('GET', '/api/automations'));
    expect(list.statusCode).toBe(200);
    const history = await timed('history, first page', () =>
      t.api('GET', `/api/automations/${id}/runs`),
    );
    expect(history.statusCode).toBe(200);
    const filtered = await timed('history, waiting filter', () =>
      t.api('GET', `/api/automations/${id}/runs?status=waiting`),
    );
    expect(filtered.statusCode).toBe(200);
    const runId = history.json<{ runs: Array<{ id: number }> }>().runs[0]!.id;
    await timed('one run’s steps', () =>
      t.api('GET', `/api/automations/${id}/runs/${runId}/steps`),
    );
    const stepRows = await ctx.owner.query<{ n: number }>(
      'select count(*)::int as n from automation_run_steps where automation_id = $1',
      [id],
    );
    console.log(`step history rows: ${stepRows.rows[0]!.n}`);

    // The daily date sweep over the whole audience.
    const dated = await created(t, '/api/automations', {
      name: 'Birthday',
      audienceId: s.newsletter,
      trigger: { type: 'date', fieldId: birthday, yearly: true },
    });
    const d = await t.api('GET', `/api/automations/${dated}`);
    const datedSave = await t.api('PATCH', `/api/automations/${dated}`, {
      revision: d.json<AutomationDetail>().revision,
      graph: {
        start: 'nw',
        nodes: [{ id: 'nw', type: 'wait', config: { amount: 1, unit: 'hours' }, next: null }],
      },
    });
    expect(datedSave.statusCode, datedSave.body).toBe(200);
    const pd = await t.api('POST', `/api/automations/${dated}/publish`);
    expect(pd.statusCode, pd.body).toBe(200);
    const swept = await timed(`date sweep (${VOLUME} contacts)`, () =>
      handleAutomationSweep(ctx.database.db),
    );
    console.log(`date sweep started ${swept.started}`);
    expect(swept.started).toBeGreaterThan(0);
    const again = await timed('date sweep, same day again', () =>
      handleAutomationSweep(ctx.database.db),
    );
    expect(again.started).toBe(0);
  });
});
