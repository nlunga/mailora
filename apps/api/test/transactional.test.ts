/** Transactional emails sent through API v1 (ADR-0028). */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type {
  ApiKeyCreated,
  CampaignCheck,
  EmailDocument,
  TransactionalMessage,
} from '@mailora/shared';
import {
  handleCampaignDelivery,
  type CampaignDeliveryJob,
  type DeliveryDeps,
} from '../src/jobs/delivery.js';
import { RenderPoolError } from '@mailora/email';
import { QUEUES } from '../src/jobs/queue.js';
import { createMemoryProvider } from '../src/delivery/providers.js';
import { campaignFixtures } from './campaign-fixtures.js';
import { insertReadyDomain, testSecretBox } from './domain-fixtures.js';
import { ORIGIN, createTestContext, resetDatabase, type TestContext } from './helpers.js';
import { memberWithRole, tenant, type Tenant } from './tenant-helpers.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx.close());
beforeEach(async () => resetDatabase(ctx.owner));

const { sendableDocument, created, contact } = campaignFixtures(() => ctx);

/**
 * A receipt: the starter email with "Order {{data.order_id}}" in its first
 * text block, and no unsubscribe link (a receipt needs none).
 */
function receiptDocument(): EmailDocument {
  const doc = JSON.parse(
    JSON.stringify(sendableDocument()).replaceAll(
      '"href":"{{unsubscribe_url}}"',
      '"href":"https://example.com/help"',
    ),
  ) as EmailDocument;
  expect(JSON.stringify(doc)).not.toContain('unsubscribe_url');
  for (const row of doc.rows) {
    for (const col of row.columns) {
      const block = col.blocks.find((b) => b.type === 'text');
      if (block && block.type === 'text') {
        block.content = [
          {
            type: 'paragraph',
            children: [{ text: 'Order {{data.order_id}}, total {{data.total|unknown}}' }],
          },
        ];
        return doc;
      }
    }
  }
  throw new Error('No text block in the starter email');
}

let ip = 0;
function v1(key: string, method: string, url: string, payload?: unknown) {
  ip += 1;
  return ctx.app.inject({
    method: method as 'GET',
    url: `/api/v1${url}`,
    remoteAddress: `198.51.100.${(ip % 250) + 1}`,
    headers: { authorization: `Bearer ${key}` },
    ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}),
  });
}

async function apiKey(t: Tenant, scopes = ['transactional:send']) {
  const res = await t.api('POST', '/api/integrations/api-keys', { name: 'Shop', scopes });
  expect(res.statusCode, res.body).toBe(201);
  return res.json<ApiKeyCreated>().key;
}

/** A transactional email with data fields order_id and total, ready to start. */
async function receipt(t: Tenant) {
  await insertReadyDomain(ctx.owner, t.orgId, 'alice.example');
  const design = await created(t, '/api/designs', { name: 'Receipt', document: receiptDocument() });
  const id = await created(t, '/api/campaigns', {
    name: 'Receipt',
    kind: 'transactional',
    source: { type: 'design', id: design },
  });
  const res = await t.api('PATCH', `/api/campaigns/${id}`, {
    fromName: 'Alice Shop',
    fromEmail: 'orders@alice.example',
    subject: 'Your order {{data.order_id}}',
    dataFields: ['order_id', 'total', 'order_id'],
  });
  expect(res.statusCode, res.body).toBe(204);
  return id;
}

async function start(t: Tenant, id: string) {
  const res = await t.api('POST', `/api/campaigns/${id}/start`);
  expect(res.statusCode, res.body).toBe(200);
}

type ProviderResult = Parameters<typeof createMemoryProvider>[0];

function deps(result?: ProviderResult): DeliveryDeps & {
  provider: ReturnType<typeof createMemoryProvider>;
  enqueued: CampaignDeliveryJob[];
} {
  const enqueued: CampaignDeliveryJob[] = [];
  return {
    db: ctx.database.db,
    provider: createMemoryProvider(
      result ?? ((m, i) => ({ ok: true, messageId: `msg-${i}-${m.to}` })),
    ),
    renderer: ctx.app.renderer,
    limiter: { take: async () => {} },
    appOrigin: ORIGIN,
    unsubscribeSecret: ctx.app.config.UNSUBSCRIBE_SECRET,
    settings: { concurrency: 1, batchSize: 500 },
    domainPolicy: 'require',
    secretBox: testSecretBox,
    enqueue: async (job) => {
      enqueued.push(job);
    },
    enqueued,
  };
}

const run = (t: Tenant, d: DeliveryDeps, campaignId: string) =>
  handleCampaignDelivery(d, { organisationId: t.orgId, campaignId });

async function deliveryJobs(campaignId: string) {
  const r = await ctx.owner.query<{ n: number }>(
    `select count(*)::int as n from pgboss.job
     where name = $1 and data->>'campaignId' = $2 and state = 'created'`,
    [QUEUES.campaignDelivery.name, campaignId],
  );
  return r.rows[0]!.n;
}

describe('transactional emails', () => {
  it('checks without an audience or unsubscribe link, and knows its data tags', async () => {
    const t = await tenant(ctx);
    const id = await receipt(t);
    const res = await t.api('GET', `/api/campaigns/${id}/check`);
    const check = res.json<CampaignCheck>();
    expect(check.ready, JSON.stringify(check.issues)).toBe(true);
    expect(check.recipients).toBeNull();
    const codes = check.issues.map((i) => i.code);
    expect(codes).not.toContain('UNSUBSCRIBE_MISSING');
    expect(codes).not.toContain('MERGE_TAG_UNKNOWN');

    // A tag for a field it does not declare is still an unknown tag.
    await t.api('PATCH', `/api/campaigns/${id}`, { dataFields: ['order_id'] });
    const again = (await t.api('GET', `/api/campaigns/${id}/check`)).json<CampaignCheck>();
    expect(again.ready).toBe(false);

    // Audiences and A/B tests are refused; data fields on a campaign too.
    const audience = await created(t, '/api/audiences', { name: 'News' });
    const refused = await t.api('PATCH', `/api/campaigns/${id}`, { audienceId: audience });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error.fieldErrors).toHaveProperty('audienceId');
    const regular = await created(t, '/api/campaigns', { name: 'News', source: { type: 'blank' } });
    const noFields = await t.api('PATCH', `/api/campaigns/${regular}`, { dataFields: ['x'] });
    expect(noFields.statusCode).toBe(400);
    // Started, not scheduled; a campaign is scheduled, not started.
    const schedule = await t.api('POST', `/api/campaigns/${id}/schedule`, {
      sendAt: 'now',
      confirmRecipients: 1,
    });
    expect(schedule.statusCode).toBe(409);
    expect(schedule.json().error.message).toContain('started, not scheduled');
    expect((await t.api('POST', `/api/campaigns/${regular}/start`)).statusCode).toBe(409);

    // Both kinds are listed, with their kind.
    const list = (await t.api('GET', '/api/campaigns')).json<{
      campaigns: Array<{ id: string; kind: string }>;
    }>().campaigns;
    expect(list.map((c) => [c.id, c.kind]).sort()).toEqual(
      [
        [id, 'transactional'],
        [regular, 'regular'],
      ].sort(),
    );
  });

  it('sends one message per request, with its data, and reports what happened', async () => {
    const t = await tenant(ctx);
    const id = await receipt(t);
    const key = await apiKey(t);
    const send = (body: Record<string, unknown>) =>
      v1(key, 'POST', `/transactional/${id}/send`, body);

    // Not yet started.
    const early = await send({ to: 'new@example.org' });
    expect(early.statusCode).toBe(409);
    expect(early.json().error.code).toBe('TRANSACTIONAL_NOT_LIVE');
    await start(t, id);

    // Unknown data fields and too-long values are refused.
    const unknown = await send({ to: 'new@example.org', data: { coupon: 'X' } });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json().error.fieldErrors).toHaveProperty(['data.coupon']);
    expect(
      (await send({ to: 'new@example.org', data: { total: 'x'.repeat(2001) } })).statusCode,
    ).toBe(400);

    // A new address becomes a contact with no audience; ann is unsubscribed
    // from everything and still gets her receipt.
    const audience = await created(t, '/api/audiences', { name: 'News' });
    const ann = await contact(t, 'ann@example.org', [
      { audienceId: audience, status: 'subscribed' },
    ]);
    await ctx.owner.query(
      `update audience_memberships set status = 'unsubscribed' where contact_id = $1`,
      [ann],
    );
    const first = await send({
      to: 'New@Example.org',
      firstName: 'Nia',
      data: { order_id: 'A-100', total: 42.5 },
      idempotencyKey: 'order-A-100',
    });
    expect(first.statusCode, first.body).toBe(202);
    const message = first.json<TransactionalMessage>();
    expect(message).toMatchObject({ status: 'pending', duplicate: false });
    expect((await send({ to: 'ann@example.org', data: { order_id: 'A-101' } })).statusCode).toBe(
      202,
    );
    // Ann orders again: one message per request, for the same contact.
    expect((await send({ to: 'ann@example.org', data: { order_id: 'A-102' } })).statusCode).toBe(
      202,
    );
    const created_ = await ctx.owner.query<{ first_name: string; n: number }>(
      `select c.first_name, (select count(*)::int from audience_memberships m where m.contact_id = c.id) as n
       from contacts c where c.organisation_id = $1 and c.email = 'new@example.org'`,
      [t.orgId],
    );
    expect(created_.rows).toEqual([{ first_name: 'Nia', n: 0 }]);

    // A retried request returns the first message and sends nothing more.
    const repeat = await send({ to: 'new@example.org', idempotencyKey: 'order-A-100' });
    expect(repeat.statusCode).toBe(200);
    expect(repeat.json<TransactionalMessage>()).toMatchObject({ id: message.id, duplicate: true });

    const d = deps();
    expect(await run(t, d, id)).toMatchObject({ status: 'idle', sent: 3 });
    expect(d.provider.sent.map((m) => [m.to, m.subject]).sort()).toEqual([
      ['ann@example.org', 'Your order A-101'],
      ['ann@example.org', 'Your order A-102'],
      ['new@example.org', 'Your order A-100'],
    ]);
    const nia = d.provider.sent.find((m) => m.to === 'new@example.org')!;
    expect(nia.html).toContain('Order A-100, total 42.5');
    expect(d.provider.sent.find((m) => m.subject.endsWith('A-101'))!.html).toContain(
      'total unknown',
    );
    // Not a list: no unsubscribe headers.
    expect(nia.headers).not.toHaveProperty('List-Unsubscribe');
    expect(nia.headers['Feedback-ID']).toContain(id);

    // Sent, and the request's data is gone.
    const status = await v1(key, 'GET', `/transactional/messages/${message.id}`);
    expect(status.statusCode).toBe(200);
    expect(status.json<TransactionalMessage>()).toMatchObject({ status: 'sent' });
    expect(status.json<TransactionalMessage>().sentAt).not.toBeNull();
    const data = await ctx.owner.query(
      `select data from campaign_recipients where campaign_id = $1 and data is not null`,
      [id],
    );
    expect(data.rows).toEqual([]);

    // Still open for the next request; usage counts each message.
    const detail = (await t.api('GET', `/api/campaigns/${id}`)).json<{
      status: string;
      delivery: { total: number; sent: number };
    }>();
    expect(detail).toMatchObject({ status: 'sending', delivery: { total: 3, sent: 3 } });
    const usage = await ctx.owner.query<{ n: number }>(
      `select coalesce(sum(emails_sent), 0)::int as n from organisation_usage where organisation_id = $1`,
      [t.orgId],
    );
    expect(usage.rows[0]!.n).toBe(3);
  });

  it('skips suppressed addresses, waits while paused and sends the changed email on resume', async () => {
    const t = await tenant(ctx);
    const id = await receipt(t);
    const key = await apiKey(t);
    await start(t, id);
    const cat = await contact(t, 'cat@example.org', []);
    await t.api('POST', `/api/contacts/${cat}/suppress`, { reason: null });
    const skipped = await v1(key, 'POST', `/transactional/${id}/send`, { to: 'cat@example.org' });
    expect(skipped.statusCode).toBe(202);
    const d = deps();
    await run(t, d, id);
    expect(d.provider.sent).toEqual([]);
    const s = await v1(key, 'GET', `/transactional/messages/${skipped.json().id}`);
    expect(s.json<TransactionalMessage>()).toMatchObject({
      status: 'skipped',
      failure: 'not_active',
    });

    // Live: the email cannot change. Paused: it can, and requests wait.
    const locked = await t.api('PATCH', `/api/campaigns/${id}`, { subject: 'Receipt' });
    expect(locked.statusCode).toBe(409);
    expect((await t.api('POST', `/api/campaigns/${id}/pause`)).statusCode).toBe(204);
    expect(
      (await t.api('PATCH', `/api/campaigns/${id}`, { subject: 'Receipt {{data.order_id}}' }))
        .statusCode,
    ).toBe(204);
    // Only a live email queues delivery.
    await ctx.owner.query(`delete from pgboss.job where data->>'campaignId' = $1`, [id]);
    const waiting = await v1(key, 'POST', `/transactional/${id}/send`, {
      to: 'dan@example.org',
      data: { order_id: 'B-1' },
    });
    expect(waiting.statusCode).toBe(202);
    expect(await deliveryJobs(id)).toBe(0);

    // A change that breaks the checks keeps it paused.
    await t.api('PATCH', `/api/campaigns/${id}`, { subject: '' });
    const notReady = await t.api('POST', `/api/campaigns/${id}/resume`);
    expect(notReady.statusCode).toBe(409);
    expect(notReady.json().error.code).toBe('CAMPAIGN_NOT_READY');
    await t.api('PATCH', `/api/campaigns/${id}`, { subject: 'Receipt {{data.order_id}}' });
    // The email itself changes too: the new version is sent after resuming.
    const { designId } = (await t.api('GET', `/api/campaigns/${id}`)).json<{ designId: string }>();
    const design = (await t.api('GET', `/api/designs/${designId}`)).json();
    const changed = receiptDocument();
    const text = JSON.stringify(changed).replace(
      'Order {{data.order_id}}',
      'Thanks for order {{data.order_id}}',
    );
    const put = await t.api('PUT', `/api/designs/${designId}`, {
      revision: design.revision,
      document: JSON.parse(text),
    });
    expect(put.statusCode, put.body).toBe(200);
    expect((await t.api('POST', `/api/campaigns/${id}/resume`)).statusCode).toBe(204);
    await run(t, d, id);
    expect(d.provider.sent.map((m) => m.subject)).toEqual(['Receipt B-1']);
    expect(d.provider.sent[0]!.html).toContain('Thanks for order B-1');

    // Cancelled: no more requests, and waiting data is cleared.
    await t.api('POST', `/api/campaigns/${id}/pause`);
    await v1(key, 'POST', `/transactional/${id}/send`, {
      to: 'eve@example.org',
      data: { order_id: 'C' },
    });
    expect((await t.api('POST', `/api/campaigns/${id}/cancel`)).statusCode).toBe(204);
    const gone = await v1(key, 'POST', `/transactional/${id}/send`, { to: 'eve@example.org' });
    expect(gone.statusCode).toBe(409);
    const data = await ctx.owner.query(
      `select id from campaign_recipients where campaign_id = $1 and data is not null`,
      [id],
    );
    expect(data.rows).toEqual([]);
  });

  it('keeps each organisation to its own emails and messages, and needs campaigns:send to start', async () => {
    const a = await tenant(ctx);
    const id = await receipt(a);
    await start(a, id);
    const keyA = await apiKey(a);
    const sent = await v1(keyA, 'POST', `/transactional/${id}/send`, { to: 'x@example.org' });
    const b = await tenant(ctx);
    const keyB = await apiKey(b);
    expect(
      (await v1(keyB, 'POST', `/transactional/${id}/send`, { to: 'y@example.org' })).statusCode,
    ).toBe(404);
    expect((await v1(keyB, 'GET', `/transactional/messages/${sent.json().id}`)).statusCode).toBe(
      404,
    );

    // A regular campaign's recipient is not a transactional message.
    const r = await ctx.owner.query<{ id: string }>(
      `select id::text from campaign_recipients where campaign_id = $1`,
      [id],
    );
    await ctx.owner.query(`update campaign_recipients set transactional = false where id = $1`, [
      r.rows[0]!.id,
    ]);
    expect((await v1(keyA, 'GET', `/transactional/messages/${r.rows[0]!.id}`)).statusCode).toBe(
      404,
    );

    const designer = await memberWithRole(ctx, 'designer');
    const theirs = await receipt(designer.owner);
    const res = await designer.api('POST', `/api/campaigns/${theirs}/start`);
    expect(res.statusCode).toBe(403);
  });

  it('refuses a request when the month’s emails are used up', async () => {
    const t = await tenant(ctx);
    const id = await receipt(t);
    await start(t, id);
    const key = await apiKey(t);
    // Plans outlive the database reset: replace this test's own.
    await ctx.owner.query(`delete from organisation_subscriptions where plan_key = 't_tx'`);
    await ctx.owner.query(`delete from plans where key = 't_tx'`);
    await ctx.owner.query(
      `insert into plans (key, name, price_minor, self_serve, limits)
       values ('t_tx', 'Test', 0, false, $1)
       `,
      [
        JSON.stringify({
          imageStorageMb: null,
          contacts: null,
          monthlyEmails: 2,
          users: null,
          audiences: null,
          automations: null,
          integrations: null,
          monthlyApiRequests: null,
        }),
      ],
    );
    await ctx.owner.query(
      `insert into organisation_subscriptions (organisation_id, plan_key, status, provider)
       values ($1, 't_tx', 'active', 'manual')
       on conflict (organisation_id) do update set plan_key = 't_tx', status = 'active'`,
      [t.orgId],
    );
    await ctx.owner.query(
      `insert into organisation_usage (organisation_id, period, emails_sent)
       values ($1, date_trunc('month', now() at time zone 'utc')::date, 2)
       on conflict (organisation_id, period) do update set emails_sent = 2`,
      [t.orgId],
    );
    const res = await v1(key, 'POST', `/transactional/${id}/send`, { to: 'x@example.org' });
    expect(res.statusCode).toBe(402);
    expect(res.json().error.code).toBe('PLAN_LIMIT');
  });
});

describe('transactional emails after the review', () => {
  const sendTo = (key: string, id: string, body: Record<string, unknown>) =>
    v1(key, 'POST', `/transactional/${id}/send`, body);

  it('takes many requests at once without a deadlock', async () => {
    const t = await tenant(ctx);
    const id = await receipt(t);
    await start(t, id);
    const key = await apiKey(t);
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        sendTo(key, id, { to: `burst${i}@example.org`, data: { order_id: `R-${i}` } }),
      ),
    );
    expect(results.map((r) => r.statusCode)).toEqual(Array(10).fill(202));
  });

  it('wakes delivery waiting for another message’s retry', async () => {
    const t = await tenant(ctx);
    const id = await receipt(t);
    await start(t, id);
    const key = await apiKey(t);
    expect((await sendTo(key, id, { to: 'a@example.org' })).statusCode).toBe(202);
    // The run that is left waits two hours for a retry.
    await ctx.owner.query(
      `update pgboss.job set start_after = now() + interval '2 hours'
       where name = $1 and singleton_key = $2 and state = 'created'`,
      [QUEUES.campaignDelivery.name, id],
    );
    expect((await sendTo(key, id, { to: 'b@example.org' })).statusCode).toBe(202);
    const due = await ctx.owner.query<{ n: number }>(
      `select count(*)::int as n from pgboss.job
       where name = $1 and singleton_key = $2 and state = 'created' and start_after <= now()`,
      [QUEUES.campaignDelivery.name, id],
    );
    expect(due.rows[0]!.n).toBe(1);
  });

  it('keeps data through a temporary failure, and escapes it in the email', async () => {
    const t = await tenant(ctx);
    const id = await receipt(t);
    await start(t, id);
    const key = await apiKey(t);
    await sendTo(key, id, { to: 'a@example.org', data: { order_id: '<b>A&1</b>' } });
    const failing = deps(() => ({ ok: false, kind: 'temporary', code: 'smtp_451' }));
    await run(t, failing, id);
    const kept = await ctx.owner.query(
      `select data from campaign_recipients where campaign_id = $1`,
      [id],
    );
    expect(kept.rows).toEqual([{ data: { order_id: '<b>A&1</b>' } }]);
    await ctx.owner.query(
      `update campaign_recipients set next_attempt_at = now() where campaign_id = $1`,
      [id],
    );
    const d = deps();
    await run(t, d, id);
    expect(d.provider.sent[0]!.html).toContain('Order &lt;b&gt;A&amp;1&lt;/b&gt;');
    expect(d.provider.sent[0]!.html).not.toContain('<b>A&1</b>');
  });

  it('deletes waiting data with its contact', async () => {
    const t = await tenant(ctx);
    const id = await receipt(t);
    await start(t, id);
    const key = await apiKey(t);
    expect((await t.api('POST', `/api/campaigns/${id}/pause`)).statusCode).toBe(204);
    await sendTo(key, id, { to: 'gone@example.org', data: { order_id: 'G-1' } });
    const [c] = (
      await ctx.owner.query<{ id: string }>(
        `select id from contacts where organisation_id = $1 and email = 'gone@example.org'`,
        [t.orgId],
      )
    ).rows;
    expect((await t.api('DELETE', `/api/contacts/${c!.id}`)).statusCode).toBe(204);
    const rows = await ctx.owner.query(
      `select contact_id, data from campaign_recipients where campaign_id = $1`,
      [id],
    );
    expect(rows.rows).toEqual([{ contact_id: null, data: null }]);
  });

  it('refuses too much data, and a key reused for another address; replays after a stop', async () => {
    const t = await tenant(ctx);
    const id = await receipt(t);
    await start(t, id);
    const key = await apiKey(t);
    // 20 values of 2,000 three-byte characters: over the byte limit, not a 500.
    const big = Object.fromEntries(
      Array.from({ length: 20 }, (_, i) => [`f${i}`, '€'.repeat(2000)]),
    );
    const tooBig = await sendTo(key, id, { to: 'a@example.org', data: big });
    expect(tooBig.statusCode).toBe(400);

    const first = await sendTo(key, id, { to: 'a@example.org', idempotencyKey: 'k-1' });
    expect(first.statusCode).toBe(202);
    const other = await sendTo(key, id, { to: 'b@example.org', idempotencyKey: 'k-1' });
    expect(other.statusCode).toBe(409);
    expect(other.json().error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect((await t.api('POST', `/api/campaigns/${id}/cancel`)).statusCode).toBe(204);
    const replay = await sendTo(key, id, { to: 'a@example.org', idempotencyKey: 'k-1' });
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toMatchObject({ id: first.json().id, duplicate: true });
  });

  it('counts waiting messages against the month’s emails', async () => {
    const t = await tenant(ctx);
    const id = await receipt(t);
    await start(t, id);
    const key = await apiKey(t);
    await ctx.owner.query(`delete from organisation_subscriptions where plan_key = 't_tx2'`);
    await ctx.owner.query(`delete from plans where key = 't_tx2'`);
    await ctx.owner.query(
      `insert into plans (key, name, price_minor, self_serve, limits) values ('t_tx2', 'Test', 0, false, $1)`,
      [
        JSON.stringify({
          imageStorageMb: null,
          contacts: null,
          monthlyEmails: 2,
          users: null,
          audiences: null,
          automations: null,
          integrations: null,
          monthlyApiRequests: null,
        }),
      ],
    );
    await ctx.owner.query(
      `insert into organisation_subscriptions (organisation_id, plan_key, status, provider)
       values ($1, 't_tx2', 'active', 'manual')
       on conflict (organisation_id) do update set plan_key = 't_tx2', status = 'active'`,
      [t.orgId],
    );
    expect((await t.api('POST', `/api/campaigns/${id}/pause`)).statusCode).toBe(204);
    expect((await sendTo(key, id, { to: 'a@example.org' })).statusCode).toBe(202);
    expect((await sendTo(key, id, { to: 'b@example.org' })).statusCode).toBe(202);
    const third = await sendTo(key, id, { to: 'c@example.org' });
    expect(third.statusCode).toBe(402);
  });

  it('cannot be changed while Mailora resumes it by itself', async () => {
    const t = await tenant(ctx);
    const id = await receipt(t);
    await start(t, id);
    await ctx.owner.query(
      `update campaigns set status = 'paused', pause_cause = 'plan_limit', pause_reason = 'Paused: no emails left'
       where id = $1`,
      [id],
    );
    const res = await t.api('PATCH', `/api/campaigns/${id}`, { subject: 'Changed' });
    expect(res.statusCode).toBe(409);
    const detail = (await t.api('GET', `/api/campaigns/${id}`)).json<{
      designId: string;
      pauseCause: string | null;
    }>();
    expect(detail.pauseCause).toBe('plan_limit');
    const design = (await t.api('GET', `/api/designs/${detail.designId}`)).json();
    expect(design.campaign.editable).toBe(false);
    const put = await t.api('PUT', `/api/designs/${detail.designId}`, {
      revision: design.revision,
      name: 'Changed',
    });
    expect(put.statusCode).toBe(409);
  });

  it('keeps each link’s number when the email changes, and pauses when it cannot be prepared', async () => {
    const t = await tenant(ctx);
    const id = await receipt(t);
    await start(t, id);
    const key = await apiKey(t);
    const d = deps();
    await sendTo(key, id, { to: 'a@example.org' });
    await run(t, d, id);
    const before = await ctx.owner.query<{ idx: number; url: string }>(
      `select idx, url from campaign_links where campaign_id = $1 order by idx`,
      [id],
    );
    expect(before.rows.length).toBeGreaterThan(0);

    // The button moves to a new address while paused; the old address stays
    // as a help link in the text.
    expect((await t.api('POST', `/api/campaigns/${id}/pause`)).statusCode).toBe(204);
    const { designId } = (await t.api('GET', `/api/campaigns/${id}`)).json<{ designId: string }>();
    const design = (await t.api('GET', `/api/designs/${designId}`)).json();
    const moved = JSON.parse(
      JSON.stringify(design.document)
        .replaceAll('https://example.com/read', 'https://example.com/reset')
        .replace(
          '{"text":"Order {{data.order_id}}, total {{data.total|unknown}}"}',
          '{"text":"Order {{data.order_id}}, total {{data.total|unknown}}"},{"text":" Help","href":"https://example.com/read"}',
        ),
    );
    expect(JSON.stringify(moved)).toContain('"href":"https://example.com/read"');
    expect(
      (
        await t.api('PUT', `/api/designs/${designId}`, {
          revision: design.revision,
          document: moved,
        })
      ).statusCode,
    ).toBe(200);
    expect((await t.api('POST', `/api/campaigns/${id}/resume`)).statusCode).toBe(204);
    await sendTo(key, id, { to: 'b@example.org' });
    await run(t, d, id);
    const after = await ctx.owner.query<{ idx: number; url: string }>(
      `select idx, url from campaign_links where campaign_id = $1 order by idx`,
      [id],
    );
    // Earlier links keep their numbers; the new address is numbered after them.
    expect(after.rows.slice(0, before.rows.length)).toEqual(before.rows);
    const reset = after.rows.find((l) => l.url === 'https://example.com/reset');
    expect(reset?.idx).toBe(Math.max(...before.rows.map((l) => l.idx)) + 1);
    expect(d.provider.sent[1]!.html).toContain(`/${reset!.idx}"`);
    // A URL is numbered once: the help link reuses the button's old number.
    expect(new Set(after.rows.map((l) => l.url)).size).toBe(after.rows.length);
    const read = before.rows.find((l) => l.url === 'https://example.com/read')!;
    expect(d.provider.sent[1]!.html).toContain(`/${read.idx}"`);

    // An email that cannot be prepared pauses; nothing is failed or forgotten.
    expect((await t.api('POST', `/api/campaigns/${id}/pause`)).statusCode).toBe(204);
    expect((await t.api('POST', `/api/campaigns/${id}/resume`)).statusCode).toBe(204);
    await sendTo(key, id, { to: 'c@example.org', data: { order_id: 'C-1' } });
    const broken = {
      ...deps(),
      renderer: {
        ...ctx.app.renderer,
        render: () => Promise.reject(new RenderPoolError('RENDER_FAILED', 'broken')),
      },
    } as DeliveryDeps;
    expect(await run(t, broken, id)).toMatchObject({ status: 'paused', reason: 'content' });
    const detail = (await t.api('GET', `/api/campaigns/${id}`)).json<{
      status: string;
      pauseCause: string | null;
      delivery: { startedAt: string | null };
    }>();
    expect(detail).toMatchObject({ status: 'paused', pauseCause: 'content' });
    expect(detail.delivery.startedAt).not.toBeNull();
    // Paused for its content: it can be changed, then resumed.
    expect((await t.api('PATCH', `/api/campaigns/${id}`, { subject: 'Receipt' })).statusCode).toBe(
      204,
    );
    expect((await t.api('DELETE', `/api/campaigns/${id}`)).statusCode).toBe(409);
  });

  it('never sends a version replaced while it was being prepared or sent', async () => {
    const t = await tenant(ctx);
    const id = await receipt(t);
    await start(t, id);
    const key = await apiKey(t);
    await sendTo(key, id, { to: 'a@example.org' });
    await sendTo(key, id, { to: 'b@example.org' });

    // Changed (published again) while this run renders: its render is not kept.
    const changing = {
      ...deps(),
      renderer: {
        ...ctx.app.renderer,
        render: async (...args: Parameters<typeof ctx.app.renderer.render>) => {
          const out = await ctx.app.renderer.render(...args);
          await ctx.owner.query(
            `update campaigns set sent_document = jsonb_set(sent_document, '{settings,width}', '640') where id = $1`,
            [id],
          );
          return out;
        },
      },
    } as DeliveryDeps & { provider: ReturnType<typeof createMemoryProvider> };
    expect(await run(t, changing, id)).toMatchObject({ status: 'skipped' });
    expect(changing.provider.sent).toEqual([]);
    const none = await ctx.owner.query(`select 1 from campaign_contents where campaign_id = $1`, [
      id,
    ]);
    expect(none.rows).toEqual([]);

    // Replaced by a newer version while sending: the run stops after its batch.
    const replacing = deps(async (m, i) => {
      await ctx.owner.query(
        `update campaign_contents set created_at = created_at + interval '1 second' where campaign_id = $1`,
        [id],
      );
      return { ok: true, messageId: `msg-${i}-${m.to}` };
    });
    replacing.settings = { ...replacing.settings, batchSize: 1 };
    expect(await run(t, replacing, id)).toMatchObject({
      status: 'skipped',
      reason: 'the email changed',
    });
    expect(replacing.provider.sent).toHaveLength(1);
  });

  it('sends the render another run stored first', async () => {
    const t = await tenant(ctx);
    const id = await receipt(t);
    await start(t, id);
    const key = await apiKey(t);
    await sendTo(key, id, { to: 'a@example.org' });
    const racing = {
      ...deps(),
      renderer: {
        ...ctx.app.renderer,
        render: async (...args: Parameters<typeof ctx.app.renderer.render>) => {
          const out = await ctx.app.renderer.render(...args);
          await ctx.owner.query(
            `insert into campaign_contents (organisation_id, campaign_id, html, text, merge)
             values ($1, $2, $3, $4, $5)`,
            [
              t.orgId,
              id,
              out.html.replace('Order', 'Stored by the other run. Order'),
              out.text,
              JSON.stringify(out.merge),
            ],
          );
          return out;
        },
      },
    } as DeliveryDeps & { provider: ReturnType<typeof createMemoryProvider> };
    expect(await run(t, racing, id)).toMatchObject({ status: 'idle' });
    expect(racing.provider.sent.map((m) => m.html)).toEqual([
      expect.stringContaining('Stored by the other run'),
    ]);
  });

  it('previews with its data tags and without asking for an unsubscribe link', async () => {
    const t = await tenant(ctx);
    const id = await receipt(t);
    const { designId } = (await t.api('GET', `/api/campaigns/${id}`)).json<{ designId: string }>();
    const codes = async (body: Record<string, unknown>) => {
      const res = await t.api('POST', '/api/email/preview', body);
      expect(res.statusCode, res.body).toBe(200);
      return res.json<{ issues: Array<{ code: string }> }>().issues.map((i) => i.code);
    };
    const document = receiptDocument();
    const plain = await codes({ document });
    expect(plain).toEqual(expect.arrayContaining(['UNSUBSCRIBE_MISSING', 'MERGE_TAG_UNKNOWN']));
    const asReceipt = await codes({ document, designId });
    expect(asReceipt).not.toContain('UNSUBSCRIBE_MISSING');
    expect(asReceipt).not.toContain('MERGE_TAG_UNKNOWN');
    // Another organisation's design id changes nothing.
    const other = await tenant(ctx);
    const res = await other.api('POST', '/api/email/preview', { document, designId });
    expect(res.json<{ issues: Array<{ code: string }> }>().issues.map((i) => i.code)).toContain(
      'UNSUBSCRIBE_MISSING',
    );
  });
});
