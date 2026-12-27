import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AbVersionResult, CampaignCheck } from '@mailora/shared';
import { handleCampaignDispatch } from '../src/jobs/campaigns.js';
import {
  handleCampaignDelivery,
  type CampaignDeliveryJob,
  type DeliveryDeps,
  type DeliverySettings,
} from '../src/jobs/delivery.js';
import { QUEUES, type CampaignDispatchJob } from '../src/jobs/queue.js';
import { transactionExecutor } from '../src/jobs/tx-executor.js';
import { createMemoryProvider } from '../src/delivery/providers.js';
import { pickAbWinner } from '../src/modules/campaigns/ab.js';
import { campaignFixtures, type Seeded } from './campaign-fixtures.js';
import { testSecretBox } from './domain-fixtures.js';
import { ORIGIN, createTestContext, resetDatabase, type TestContext } from './helpers.js';
import { memberWithRole, tenant, type Tenant } from './tenant-helpers.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx.close());
beforeEach(async () => resetDatabase(ctx.owner));

const { seeded, readyCampaign, detail } = campaignFixtures(() => ctx);

const abTest = {
  versions: [{ subject: 'Last chance, {{contact.first_name|friend}}', fromName: 'Alice at Org' }],
  testPercent: 50,
  metric: 'clicks' as const,
  waitHours: 4,
};

/** 198 more subscribers: 200 recipients with ann and eve. */
async function bulk(t: Tenant, audienceId: string, n = 198) {
  await ctx.owner.query(
    `with c as (
       insert into contacts (organisation_id, email, first_name)
       select $1, 'bulk' || g || '@example.com', 'Bulk' from generate_series(1, $3::int) g
       returning id
     )
     insert into audience_memberships (organisation_id, audience_id, contact_id, status, source, subscribed_at)
     select $1, $2, id, 'subscribed', 'import', now() from c`,
    [t.orgId, audienceId, n],
  );
}

async function abCampaign(t: Tenant, s: Seeded, settings: Record<string, unknown> = abTest) {
  const id = await readyCampaign(t, s);
  const res = await t.api('PATCH', `/api/campaigns/${id}`, { abTest: settings });
  expect(res.statusCode, res.body).toBe(204);
  return id;
}

async function check(t: Tenant, id: string) {
  const res = await t.api('GET', `/api/campaigns/${id}/check`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json<CampaignCheck>();
}

async function dispatch(t: Tenant, id: string, confirmRecipients: number) {
  const res = await t.api('POST', `/api/campaigns/${id}/schedule`, {
    sendAt: 'now',
    confirmRecipients,
  });
  expect(res.statusCode, res.body).toBe(200);
  const jobs = await ctx.owner.query<{ data: CampaignDispatchJob }>(
    `select data from pgboss.job where name = $1 and data->>'campaignId' = $2`,
    [QUEUES.campaignDispatch.name, id],
  );
  return handleCampaignDispatch(ctx.database.db, jobs.rows[0]!.data, async (tx, job) => {
    await ctx.jobs.send(QUEUES.campaignDelivery.name, job, {
      singletonKey: job.campaignId,
      db: transactionExecutor(tx),
    });
  });
}

function deps(settings: Partial<DeliverySettings> = {}): DeliveryDeps & {
  provider: ReturnType<typeof createMemoryProvider>;
  enqueued: Array<{ job: CampaignDeliveryJob; startAfter?: Date }>;
} {
  const enqueued: Array<{ job: CampaignDeliveryJob; startAfter?: Date }> = [];
  return {
    db: ctx.database.db,
    provider: createMemoryProvider((m, i) => ({ ok: true, messageId: `msg-${i}-${m.to}` })),
    renderer: ctx.app.renderer,
    limiter: { take: async () => {} },
    appOrigin: ORIGIN,
    unsubscribeSecret: ctx.app.config.UNSUBSCRIBE_SECRET,
    settings: { concurrency: 1, batchSize: 500, ...settings },
    domainPolicy: 'require',
    secretBox: testSecretBox,
    enqueue: async (job, startAfter) => {
      enqueued.push({ job, startAfter });
    },
    enqueued,
  };
}

const run = (t: Tenant, d: DeliveryDeps, campaignId: string) =>
  handleCampaignDelivery(d, { organisationId: t.orgId, campaignId });

async function statuses(campaignId: string) {
  const rows = await ctx.owner.query<{
    status: string;
    variant: number | null;
    ab_sample: boolean;
    n: number;
  }>(
    `select status, variant, ab_sample, count(*)::int as n from campaign_recipients
     where campaign_id = $1 group by 1, 2, 3 order by 1, 2, 3`,
    [campaignId],
  );
  return rows.rows;
}

const subjectA = (to: string) => `Hello ${to.startsWith('bulk') ? 'Bulk' : to.split('@')[0]}`;

describe('A/B test checks', () => {
  it('needs a subject per version, different versions, a tracked metric and enough people', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    const id = await abCampaign(t, s, { ...abTest, versions: [{ subject: '' }] });
    const codes = async () => (await check(t, id)).issues.map((i) => i.code);
    expect(await codes()).toEqual(expect.arrayContaining(['AB_SUBJECT_MISSING', 'AB_TOO_FEW']));

    await t.api('PATCH', `/api/campaigns/${id}`, {
      abTest: { ...abTest, versions: [{ subject: 'Hello {{contact.first_name|there}}' }] },
    });
    expect(await codes()).toContain('AB_VERSIONS_SAME');
    // The same subject from another sender name is a different version.
    await t.api('PATCH', `/api/campaigns/${id}`, {
      abTest: {
        ...abTest,
        versions: [{ subject: 'Hello {{contact.first_name|there}}', fromName: 'Bob' }],
      },
    });
    expect(await codes()).not.toContain('AB_VERSIONS_SAME');

    await t.api('PATCH', `/api/campaigns/${id}`, {
      abTest: { ...abTest, versions: [{ subject: 'Hi {{contact.shoe_size}}' }] },
      trackClicks: false,
    });
    const issues = (await check(t, id)).issues;
    expect(issues.map((i) => i.code)).toEqual(
      expect.arrayContaining(['AB_METRIC_UNTRACKED', 'MERGE_TAG_UNKNOWN']),
    );
    expect(issues.find((i) => i.code === 'MERGE_TAG_UNKNOWN')?.message).toMatch(
      /^Version B's subject/,
    );

    // Two recipients cannot be split into a test.
    const refused = await t.api('POST', `/api/campaigns/${id}/schedule`, {
      sendAt: 'now',
      confirmRecipients: 2,
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.body).toContain('a test needs at least 25 each');

    // Limits: 1 to 2 versions after A, 10–50 %, 1–72 hours.
    for (const bad of [
      { ...abTest, versions: [] },
      { ...abTest, versions: [{ subject: 'b' }, { subject: 'c' }, { subject: 'd' }] },
      { ...abTest, testPercent: 5 },
      { ...abTest, testPercent: 60 },
      { ...abTest, waitHours: 0 },
      { ...abTest, waitHours: 73 },
      { ...abTest, metric: 'revenue' },
    ]) {
      expect((await t.api('PATCH', `/api/campaigns/${id}`, { abTest: bad })).statusCode).toBe(400);
    }
    // Back to a plain campaign.
    expect((await t.api('PATCH', `/api/campaigns/${id}`, { abTest: null })).statusCode).toBe(204);
    expect((await detail(t, id)).abTest).toBeNull();
  });

  it('picks the best rate, and A on a tie or with nothing sent', () => {
    const r = (sent: number, opened: number, clicked: number): AbVersionResult => ({
      recipients: sent,
      sent,
      opened,
      clicked,
    });
    expect(pickAbWinner([r(50, 10, 1), r(50, 20, 0)], 'opens')).toBe(1);
    expect(pickAbWinner([r(50, 10, 1), r(50, 20, 0)], 'clicks')).toBe(0);
    expect(pickAbWinner([r(50, 10, 5), r(50, 10, 5), r(50, 9, 5)], 'opens')).toBe(0);
    // Rates, not counts: 5 of 10 beats 6 of 50.
    expect(pickAbWinner([r(50, 6, 0), r(10, 5, 0)], 'opens')).toBe(1);
    expect(pickAbWinner([r(0, 0, 0), r(0, 0, 0)], 'clicks')).toBe(0);
  });
});

describe('running an A/B test', () => {
  it('tests on a random sample, holds the rest, then sends them the winner at its time', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    await bulk(t, s.newsletter);
    const id = await abCampaign(t, s);
    expect(await dispatch(t, id, 200)).toMatchObject({ status: 'queued', recipients: 200 });
    expect(await statuses(id)).toEqual([
      { status: 'held', variant: null, ab_sample: false, n: 100 },
      { status: 'pending', variant: 0, ab_sample: true, n: 50 },
      { status: 'pending', variant: 1, ab_sample: true, n: 50 },
    ]);
    // Random, not the first by id.
    // Random, not the contacts in any stored order (rows are written in the
    // random order, so compare contacts, not row ids).
    const inSample = await ctx.owner.query<{ email: string }>(
      `select c.email from campaign_recipients r join contacts c on c.id = r.contact_id
       where r.campaign_id = $1 and r.ab_sample order by c.email`,
      [id],
    );
    const firstByEmail = await ctx.owner.query<{ email: string }>(
      `select c.email from campaign_recipients r join contacts c on c.id = r.contact_id
       where r.campaign_id = $1 order by c.email limit 100`,
      [id],
    );
    expect(inSample.rows).not.toEqual(firstByEmail.rows);
    // The wait starts once the sample has gone, not at queue time.
    let d = await detail(t, id);
    expect(d.abTest!.decideAt).toBeNull();

    // The sample: each version's subject and sender name.
    const first = deps();
    expect(await run(t, first, id)).toMatchObject({ status: 'continuing', sent: 100 });
    const a = first.provider.sent.filter((m) => m.subject.startsWith('Hello'));
    const b = first.provider.sent.filter((m) => m.subject.startsWith('Last chance'));
    expect([a.length, b.length]).toEqual([50, 50]);
    expect(a.every((m) => m.from.name === 'Alice Org' && m.subject === subjectA(m.to))).toBe(true);
    expect(b.every((m) => m.from.name === 'Alice at Org')).toBe(true);
    const sampleDone = Date.now();
    d = await detail(t, id);
    expect(new Date(d.abTest!.decideAt!).getTime()).toBeGreaterThanOrEqual(
      sampleDone + 4 * 3600_000 - 60_000,
    );
    // Waits until the decision, not a minute.
    expect(first.enqueued.at(-1)!.startAfter!.getTime()).toBe(
      new Date(d.abTest!.decideAt!).getTime(),
    );
    d = await detail(t, id);
    expect(d.status).toBe('sending');
    expect(d.delivery).toMatchObject({ held: 100, sent: 100, pending: 0 });
    expect(d.abTest).toMatchObject({ winner: null, decidedAt: null });
    expect(d.abTest!.results).toEqual([
      { recipients: 50, sent: 50, opened: 0, clicked: 0 },
      { recipients: 50, sent: 50, opened: 0, clicked: 0 },
    ]);

    // Before its time a run sends nothing more.
    const early = deps();
    expect(await run(t, early, id)).toMatchObject({ status: 'continuing', sent: 0 });

    // B gets more clicks from people; A more opens (which do not count here),
    // and more clicks from a link scanner (which count for nothing).
    await ctx.owner.query(
      `update campaign_recipients set clicked_at = now(), opened_at = now()
       where id in (select id from campaign_recipients where campaign_id = $1 and variant = 0 limit 20)`,
      [id],
    );
    await ctx.owner.query(
      `update campaign_recipients set human_clicked_at = now(), clicked_at = now()
       where id in (select id from campaign_recipients where campaign_id = $1 and variant = 1 limit 6)`,
      [id],
    );
    await ctx.owner.query(
      `update campaign_recipients set human_opened_at = now(), opened_at = now()
       where id in (select id from campaign_recipients where campaign_id = $1 and variant = 0 limit 30)`,
      [id],
    );
    await ctx.owner.query(
      `update campaigns set ab_decide_at = now() - interval '1 second' where id = $1`,
      [id],
    );
    const decide = deps();
    expect(await run(t, decide, id)).toMatchObject({ status: 'continuing', sent: 0 });
    // Nothing is rewritten at once: the held are claimed in batches with the winner.
    expect(await statuses(id)).toEqual([
      { status: 'held', variant: null, ab_sample: false, n: 100 },
      { status: 'sent', variant: 0, ab_sample: true, n: 50 },
      { status: 'sent', variant: 1, ab_sample: true, n: 50 },
    ]);
    expect((await detail(t, id)).delivery).toMatchObject({ held: 0, pending: 100 });
    // A run that stops with some still to claim hands over at once.
    const part = deps({ batchSize: 30, sliceMs: 0 });
    const partly = await run(t, part, id);
    expect(partly.status).toBe('continuing');
    const sentFirst = (partly as { sent: number }).sent;
    expect(sentFirst).toBeGreaterThan(0);
    expect(part.enqueued.at(-1)!.startAfter?.getTime() ?? 0).toBeLessThanOrEqual(Date.now() + 1000);
    const rest = deps();
    expect(await run(t, rest, id)).toMatchObject({ status: 'completed', sent: 100 - sentFirst });
    expect(
      [...part.provider.sent, ...rest.provider.sent].every((m) =>
        m.subject.startsWith('Last chance'),
      ),
    ).toBe(true);
    expect(await statuses(id)).toEqual([
      { status: 'sent', variant: 0, ab_sample: true, n: 50 },
      { status: 'sent', variant: 1, ab_sample: false, n: 100 },
      { status: 'sent', variant: 1, ab_sample: true, n: 50 },
    ]);

    d = await detail(t, id);
    expect(d.abTest).toMatchObject({ winner: 1, winnerChosenByPerson: false });
    // The results are those that decided it, kept even as more people click.
    expect(d.abTest!.results![1]).toEqual({ recipients: 50, sent: 50, opened: 0, clicked: 6 });
    await ctx.owner.query(
      `update campaign_recipients set human_clicked_at = now() where campaign_id = $1 and variant = 1`,
      [id],
    );
    expect((await detail(t, id)).abTest!.results![1]!.clicked).toBe(6);
    const audit = await ctx.owner.query<{
      actor_user_id: string | null;
      metadata: Record<string, unknown>;
    }>(
      `select actor_user_id, metadata from audit_logs where action = 'campaign.ab_winner_chosen' and target_id = $1`,
      [id],
    );
    expect(audit.rows).toEqual([
      {
        actor_user_id: null,
        metadata: { version: 'B', byPerson: false, released: 100, rates: [0, 0.12] },
      },
    ]);
  });

  it('lets a sender choose the winner early, once, and keeps a paused campaign paused', async () => {
    const designer = await memberWithRole(ctx, 'designer');
    const t = designer.owner;
    const s = await seeded(t);
    await bulk(t, s.newsletter);
    const id = await abCampaign(t, s, { ...abTest, testPercent: 30 });
    expect((await t.api('POST', `/api/campaigns/${id}/ab-winner`, { version: 0 })).statusCode).toBe(
      409,
    );
    await dispatch(t, id, 200);
    expect(await statuses(id)).toEqual([
      { status: 'held', variant: null, ab_sample: false, n: 140 },
      { status: 'pending', variant: 0, ab_sample: true, n: 30 },
      { status: 'pending', variant: 1, ab_sample: true, n: 30 },
    ]);
    await run(t, deps(), id);

    // Someone without the send permission cannot choose.
    const notAllowed = await designer.api('POST', `/api/campaigns/${id}/ab-winner`, { version: 0 });
    expect(notAllowed.statusCode).toBe(403);
    expect((await t.api('POST', `/api/campaigns/${id}/ab-winner`, { version: 2 })).statusCode).toBe(
      400,
    );

    expect((await t.api('POST', `/api/campaigns/${id}/pause`)).statusCode).toBe(204);
    expect((await t.api('POST', `/api/campaigns/${id}/ab-winner`, { version: 0 })).statusCode).toBe(
      204,
    );
    expect((await t.api('POST', `/api/campaigns/${id}/ab-winner`, { version: 1 })).statusCode).toBe(
      409,
    );
    expect((await detail(t, id)).status).toBe('paused');
    expect((await detail(t, id)).abTest).toMatchObject({ winner: 0, winnerChosenByPerson: true });

    expect((await t.api('POST', `/api/campaigns/${id}/resume`)).statusCode).toBe(204);
    const rest = deps();
    expect(await run(t, rest, id)).toMatchObject({ status: 'completed', sent: 140 });
    expect(rest.provider.sent.every((m) => m.subject === subjectA(m.to))).toBe(true);
    const audit = await ctx.owner.query<{ actor_user_id: string | null }>(
      `select actor_user_id from audit_logs where action = 'campaign.ab_winner_chosen' and target_id = $1`,
      [id],
    );
    expect(audit.rows).toEqual([{ actor_user_id: t.userId }]);
    const meta = await ctx.owner.query<{ metadata: Record<string, unknown> }>(
      `select metadata from audit_logs where action = 'campaign.ab_winner_chosen' and target_id = $1`,
      [id],
    );
    expect(meta.rows[0]!.metadata).toMatchObject({ version: 'A', byPerson: true, released: 140 });
  });

  it('starts the wait after a pause, uses the campaign sender for a version without one, and wakes delivery when a winner is chosen', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    await bulk(t, s.newsletter);
    const id = await abCampaign(t, s, {
      ...abTest,
      versions: [...abTest.versions, { subject: 'Only today', fromName: '' }],
    });
    await dispatch(t, id, 200);
    // Paused before anything went: resuming much later still waits the full time.
    expect((await t.api('POST', `/api/campaigns/${id}/pause`)).statusCode).toBe(204);
    await ctx.owner.query(
      `update campaigns set queued_at = now() - interval '9 hours' where id = $1`,
      [id],
    );
    expect((await t.api('POST', `/api/campaigns/${id}/resume`)).statusCode).toBe(204);
    const first = deps();
    expect(await run(t, first, id)).toMatchObject({ status: 'continuing', sent: 100 });
    const c = first.provider.sent.filter((m) => m.subject === 'Only today');
    expect(c.length).toBeGreaterThanOrEqual(33);
    expect(c.every((m) => m.from.name === 'Alice Org')).toBe(true);
    const d = await detail(t, id);
    expect(new Date(d.abTest!.decideAt!).getTime()).toBeGreaterThan(Date.now() + 3 * 3600_000);
    expect(await run(t, deps(), id)).toMatchObject({ status: 'continuing', sent: 0 });
    expect(d.abTest!.winner).toBeNull();

    // A delivery job waiting for the decision is brought forward by a choice.
    await ctx.owner.query(
      `update pgboss.job set start_after = now() + interval '4 hours'
       where name = $1 and singleton_key = $2 and state = 'created'`,
      [QUEUES.campaignDelivery.name, id],
    );
    expect((await t.api('POST', `/api/campaigns/${id}/ab-winner`, { version: 2 })).statusCode).toBe(
      204,
    );
    const job = await ctx.owner.query<{ soon: boolean }>(
      `select start_after <= now() + interval '5 seconds' as soon from pgboss.job
       where name = $1 and singleton_key = $2 and state = 'created'`,
      [QUEUES.campaignDelivery.name, id],
    );
    expect(job.rows).toEqual([{ soon: true }]);
    const rest = deps();
    expect(await run(t, rest, id)).toMatchObject({ status: 'completed', sent: 100 });
    expect(rest.provider.sent.every((m) => m.subject === 'Only today')).toBe(true);
  });

  it('leaves held recipients unsent when a test is cancelled', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    await bulk(t, s.newsletter);
    const id = await abCampaign(t, s);
    await dispatch(t, id, 200);
    await run(t, deps(), id);
    expect((await t.api('POST', `/api/campaigns/${id}/cancel`)).statusCode).toBe(204);
    await ctx.owner.query(
      `update campaigns set ab_decide_at = now() - interval '1 second' where id = $1`,
      [id],
    );
    const after = deps();
    expect(await run(t, after, id)).toMatchObject({ status: 'skipped' });
    expect(after.provider.sent).toHaveLength(0);
    const d = await detail(t, id);
    expect(d.delivery).toMatchObject({ held: 100, sent: 100 });
    expect(d.abTest!.winner).toBeNull();
    expect((await t.api('POST', `/api/campaigns/${id}/ab-winner`, { version: 1 })).statusCode).toBe(
      409,
    );
  });

  it('fails at send time when too few people are left for the test, and duplicates keep the test', async () => {
    const t = await tenant(ctx);
    const s = await seeded(t);
    await bulk(t, s.newsletter, 98);
    const id = await abCampaign(t, s);
    const res = await t.api('POST', `/api/campaigns/${id}/schedule`, {
      sendAt: 'now',
      confirmRecipients: 100,
    });
    expect(res.statusCode, res.body).toBe(200);
    // Most people unsubscribe before it is queued.
    await ctx.owner.query(
      `update audience_memberships set status = 'unsubscribed'
       where audience_id = $1 and contact_id in (select id from contacts where email like 'bulk%' and email not like 'bulk1%')`,
      [s.newsletter],
    );
    const jobs = await ctx.owner.query<{ data: CampaignDispatchJob }>(
      `select data from pgboss.job where name = $1 and data->>'campaignId' = $2`,
      [QUEUES.campaignDispatch.name, id],
    );
    const outcome = await handleCampaignDispatch(ctx.database.db, jobs.rows[0]!.data);
    expect(outcome).toMatchObject({ status: 'failed' });
    expect((outcome as { reason: string }).reason).toMatch(/too few for an A\/B test/);
    expect(await statuses(id)).toEqual([]);

    const copy = await t.api('POST', `/api/campaigns/${id}/duplicate`);
    expect(copy.statusCode).toBe(201);
    const dup = await detail(t, copy.json<{ id: string }>().id);
    expect(dup.abTest).toMatchObject({ ...abTest, winner: null, results: null, decideAt: null });
  });
});
