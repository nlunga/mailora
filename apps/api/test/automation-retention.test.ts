/**
 * Step history retention (AUD-202): a finished run's step details are kept for
 * AUTOMATION_LIMITS.stepHistoryDays, and removing them leaves the per-step
 * totals alone. Apart from automations.test.ts, whose after-each check expects
 * the totals to equal the steps on record.
 */
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { AUTOMATION_LIMITS, type AutomationRunStep } from '@mailora/shared';
import { handleAutomationTick, type AutomationDeps } from '../src/jobs/automations.js';
import { purgeOldAutomationSteps } from '../src/jobs/session-cleanup.js';
import { campaignFixtures } from './campaign-fixtures.js';
import { testSecretBox } from './domain-fixtures.js';
import { createTestContext, resetDatabase, type TestContext } from './helpers.js';
import { tenant } from './tenant-helpers.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx.close());
beforeEach(async () => resetDatabase(ctx.owner));

const { seeded, created, contact } = campaignFixtures(() => ctx);

it('removes step details of runs finished over 90 days ago, keeping totals and other runs', async () => {
  expect(AUTOMATION_LIMITS.stepHistoryDays).toBe(90);
  const t = await tenant(ctx);
  const s = await seeded(t);
  const tag = await created(t, '/api/tags', { name: 'Welcomed' });
  const id = await created(t, '/api/automations', {
    name: 'Welcome',
    audienceId: s.newsletter,
    trigger: { type: 'subscribed' },
  });
  const { revision } = (await t.api('GET', `/api/automations/${id}`)).json<{ revision: number }>();
  const graph = {
    start: 'ntag',
    nodes: [
      { id: 'ntag', type: 'add_tag', config: { tagId: tag }, next: 'nwait' },
      { id: 'nwait', type: 'wait', config: { amount: 2, unit: 'days' }, next: null },
    ],
  };
  expect((await t.api('PATCH', `/api/automations/${id}`, { revision, graph })).statusCode).toBe(
    200,
  );
  expect((await t.api('POST', `/api/automations/${id}/publish`)).statusCode).toBe(200);
  for (const email of ['old@example.org', 'recent@example.org', 'waiting@example.org']) {
    await contact(t, email, [{ audienceId: s.newsletter, status: 'subscribed' }]);
  }
  const deps: AutomationDeps = {
    db: ctx.database.db,
    secretBox: testSecretBox,
    concurrency: 2,
    enqueueDelivery: async () => {},
    sendWebhook: async () => ({ ok: true, status: 200 }),
  };
  await handleAutomationTick(deps, { budgetMs: 10_000 });

  const runs = (
    await ctx.owner.query<{ id: string; email: string }>(
      `select r.id, c.email from automation_runs r join contacts c on c.id = r.contact_id
       where r.automation_id = $1`,
      [id],
    )
  ).rows;
  const runOf = (email: string) => runs.find((r) => r.email === email)!.id;
  // Every step happened long ago; two runs finished (100 and 10 days ago), one still waits.
  await ctx.owner.query(
    `update automation_run_steps set occurred_at = now() - interval '100 days' where automation_id = $1`,
    [id],
  );
  const finish = (run: string, days: number) =>
    ctx.owner.query(
      `update automation_runs set status = 'completed', node_id = null, wake_at = null,
         finished_at = now() - make_interval(days => $2) where id = $1`,
      [run, days],
    );
  await finish(runOf('old@example.org'), 100);
  await finish(runOf('recent@example.org'), 10);

  const totals = () =>
    ctx.owner
      .query(
        `select node_id, done::int as done from automation_node_counts where automation_id = $1 order by node_id`,
        [id],
      )
      .then((r) => r.rows);
  const before = await totals();
  expect(before).toEqual(expect.arrayContaining([{ node_id: 'ntag', done: 3 }]));

  // As the application role, like the worker. Asking for a shorter period than
  // 90 days changes nothing: the recent run (10 days) is not touched.
  const app = await ctx.database.pool.connect();
  try {
    await app.query('begin');
    const short = await app.query(`select app_purge_automation_steps(1, 100) as n`);
    // The old run only; the flag it sets is back off before it returns...
    expect(short.rows[0].n).toBe(1);
    const inside = await app.query(`select current_setting('mailora.step_retention', true) as v`);
    expect(inside.rows[0].v).toBe('off');
    await app.query('commit');
    // ...and does not outlive the transaction.
    const after = await app.query(`select current_setting('mailora.step_retention', true) as v`);
    expect([null, '']).toContain(after.rows[0].v);
  } finally {
    app.release();
  }
  // Already covered runs are not looked at again.
  expect(await purgeOldAutomationSteps(ctx.app.db)).toBe(0);
  expect(await totals()).toEqual(before);

  const steps = async (run: string) =>
    (await t.api('GET', `/api/automations/${id}/runs/${run}/steps`)).json<AutomationRunStep[]>();
  expect(await steps(runOf('old@example.org'))).toEqual([]);
  expect((await steps(runOf('recent@example.org'))).length).toBeGreaterThan(0);
  expect((await steps(runOf('waiting@example.org'))).length).toBeGreaterThan(0);

  // Deleting a contact still takes its kept steps out of the totals (AUD-213).
  const recentContact = (
    await ctx.owner.query(`select contact_id from automation_runs where id = $1`, [
      runOf('recent@example.org'),
    ])
  ).rows[0].contact_id as string;
  expect((await t.api('DELETE', `/api/contacts/${recentContact}`)).statusCode).toBe(204);
  expect(await totals()).toEqual(expect.arrayContaining([{ node_id: 'ntag', done: 2 }]));
});

it('walks finished runs in batches from where it stopped', async () => {
  const t = await tenant(ctx);
  const s = await seeded(t);
  const id = await created(t, '/api/automations', {
    name: 'Batches',
    audienceId: s.newsletter,
    trigger: { type: 'subscribed' },
  });
  const contacts: string[] = [];
  for (const email of ['a@example.org', 'b@example.org', 'c@example.org']) {
    contacts.push(await contact(t, email, [{ audienceId: s.newsletter, status: 'subscribed' }]));
  }
  // Three runs finished 100, 99 and 98 days ago, each with one step.
  for (const [i, c] of contacts.entries()) {
    const run = await ctx.owner.query<{ id: string }>(
      `insert into automation_runs (organisation_id, automation_id, contact_id, status, finished_at)
       values ($1, $2, $3, 'completed', now() - make_interval(days => $4)) returning id`,
      [t.orgId, id, c, 100 - i],
    );
    await ctx.owner.query(
      `insert into automation_run_steps (organisation_id, automation_id, run_id, node_id, node_type, outcome, occurred_at)
       values ($1, $2, $3, 'n1', 'add_tag', 'done', now() - interval '100 days')`,
      [t.orgId, id, run.rows[0]!.id],
    );
  }
  const left = async () =>
    Number(
      (
        await ctx.owner.query(
          'select count(*) as n from automation_run_steps where automation_id = $1',
          [id],
        )
      ).rows[0].n,
    );
  // Two runs a batch: a full batch, then the last one, then nothing.
  expect(await purgeOldAutomationSteps(ctx.app.db, { batchSize: 2, maxBatches: 1 })).toBe(2);
  expect(await left()).toBe(1);
  expect(await purgeOldAutomationSteps(ctx.app.db, { batchSize: 2 })).toBe(1);
  expect(await left()).toBe(0);
  expect(await purgeOldAutomationSteps(ctx.app.db, { batchSize: 2 })).toBe(0);
});
