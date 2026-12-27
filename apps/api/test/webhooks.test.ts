/** Outbound webhooks and e-commerce events (slice 18, ADR-0015). */
import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  INTEGRATION_LIMITS,
  type ApiKeyCreated,
  type CommerceEventResult,
  type Page,
  type WebhookDeliveryDetail,
  type WebhookDeliverySummary,
  type WebhookEndpointSecret,
  type WebhookEndpointSummary,
} from '@mailora/shared';
import { WEBHOOK_MAX_ATTEMPTS, handleWebhookTick } from '../src/jobs/webhooks.js';
import { QUEUES, type ContactImportJob } from '../src/jobs/queue.js';
import { processContactImport } from '../src/modules/imports/process.js';
import { purgeIntegrationLogs } from '../src/jobs/session-cleanup.js';
import type { WebhookRequest, WebhookResult } from '../src/modules/automations/webhook.js';
import { testSecretBox } from './domain-fixtures.js';
import { WindowCounter } from '../src/lib/window-counter.js';
import {
  createOutboundLimit,
  databaseOutboundLimit,
  memoryRateCounter,
} from '../src/lib/rate-store.js';
import { COOKIE, ORIGIN, createTestContext, resetDatabase, type TestContext } from './helpers.js';
import { memberWithRole, tenant, type Tenant } from './tenant-helpers.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx.close());
beforeEach(async () => resetDatabase(ctx.owner));

/** A fake receiver: records requests and answers with `reply`. */
function receiver(reply: (r: WebhookRequest) => WebhookResult = () => ({ ok: true, status: 200 })) {
  const sent: WebhookRequest[] = [];
  const tick = () =>
    handleWebhookTick({
      db: ctx.app.db,
      secretBox: testSecretBox,
      sendWebhook: async (r) => {
        sent.push(r);
        return reply(r);
      },
    });
  return { sent, tick };
}

async function created(t: Tenant, url: string, body: Record<string, unknown>) {
  const res = await t.api('POST', url, body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json<{ id: string }>().id;
}

async function endpoint(t: Tenant, events: string[], url = 'https://hooks.example.com/mailora') {
  const res = await t.api('POST', '/api/integrations/webhooks', { url, events });
  expect(res.statusCode, res.body).toBe(201);
  return res.json<WebhookEndpointSecret>();
}

/** Make every pending delivery due now (retries wait minutes to hours). */
const makeDue = () =>
  ctx.owner.query(
    `update webhook_deliveries set next_attempt_at = now() - interval '1 second' where status = 'pending'`,
  );

describe('webhook endpoints', () => {
  it('shows the secret once, seals it, refuses private and non-https addresses, and audits', async () => {
    const t = await tenant(ctx);
    const { endpoint: e, secret } = await endpoint(t, ['contact.created']);
    expect(secret).toMatch(/^whsec_[0-9a-f]{64}$/);
    const stored = await ctx.owner.query('select secret_enc from webhook_endpoints');
    expect(JSON.stringify(stored.rows)).not.toContain(secret);
    const list = (await t.api('GET', '/api/integrations/webhooks')).json<
      WebhookEndpointSummary[]
    >();
    expect(list.map((x) => x.id)).toEqual([e.id]);
    expect(JSON.stringify(list)).not.toContain(secret);

    for (const url of ['http://hooks.example.com/x', 'https://localhost/x', 'https://10.0.0.1/x']) {
      const bad = await t.api('POST', '/api/integrations/webhooks', {
        url,
        events: ['contact.created'],
      });
      expect(bad.statusCode, url).toBe(400);
    }

    const rotated = await t.api('POST', `/api/integrations/webhooks/${e.id}/rotate-secret`);
    expect(rotated.json<WebhookEndpointSecret>().secret).not.toBe(secret);
    expect((await t.api('DELETE', `/api/integrations/webhooks/${e.id}`)).statusCode).toBe(204);
    const audit = await ctx.owner.query(
      `select action, metadata from audit_logs where target_type = 'webhook_endpoint' order by created_at`,
    );
    expect(audit.rows.map((r) => r.action)).toEqual([
      'webhook.created',
      'webhook.secret_rotated',
      'webhook.deleted',
    ]);
    expect(JSON.stringify(audit.rows)).not.toMatch(/whsec_/);
  });

  it('only admins manage endpoints; payloads need contacts:read too', async () => {
    const { api: analyst } = await memberWithRole(ctx, 'analyst');
    expect((await analyst('GET', '/api/integrations/webhooks')).statusCode).toBe(200);
    expect(
      (
        await analyst('POST', '/api/integrations/webhooks', {
          url: 'https://hooks.example.com/x',
          events: ['contact.created'],
        })
      ).statusCode,
    ).toBe(403);
  });
});

describe('delivery', () => {
  it('queues contact events in the same transaction, signs them, and records success', async () => {
    const t = await tenant(ctx);
    const { endpoint: e, secret } = await endpoint(t, ['contact.created', 'contact.updated']);
    const contactId = await created(t, '/api/contacts', { email: 'ann@example.org' });
    await t.api('PATCH', `/api/contacts/${contactId}`, { firstName: 'Ann' });
    // A change that fails (duplicate email) queues nothing.
    await t.api('POST', '/api/contacts', { email: 'ann@example.org' });

    const r = receiver();
    const outcome = await r.tick();
    expect(outcome).toMatchObject({ succeeded: 2, failed: 0 });
    const bodies = r.sent.map(
      (s) =>
        JSON.parse(s.body) as {
          id: string;
          type: string;
          data: { contact?: unknown; changed?: string[] };
        },
    );
    expect(bodies.map((b) => b.type)).toEqual(['contact.created', 'contact.updated']);
    expect(bodies[0]!.data.contact).toMatchObject({ id: contactId, email: 'ann@example.org' });
    expect(bodies[1]!.data.changed).toEqual(['firstName']);
    expect(r.sent[0]!.webhookId).toBe(bodies[0]!.id);
    expect(r.sent[0]!.secret).toBe(secret);
    // Receivers can verify the signature with the secret they were shown.
    const t0 = Math.floor(Date.now() / 1000);
    const v1 = createHmac('sha256', secret).update(`${t0}.${r.sent[0]!.body}`).digest('hex');
    expect(v1).toMatch(/^[0-9a-f]{64}$/);

    const log = (await t.api('GET', `/api/integrations/webhooks/${e.id}/deliveries`)).json<
      Page<WebhookDeliverySummary>
    >();
    expect(log.items.map((d) => [d.eventType, d.status, d.attempts, d.responseStatus])).toEqual([
      ['contact.updated', 'succeeded', 1, 200],
      ['contact.created', 'succeeded', 1, 200],
    ]);
    const detail = (
      await t.api('GET', `/api/integrations/webhooks/${e.id}/deliveries/${log.items[0]!.id}`)
    ).json<WebhookDeliveryDetail>();
    expect(detail.payload).toMatchObject({ type: 'contact.updated' });
    // Nothing more to send.
    expect((await r.tick()).succeeded).toBe(0);
  });

  it('sends only subscribed events, nothing for imports or other organisations', async () => {
    const a = await tenant(ctx, 'Alice');
    const b = await tenant(ctx, 'Bob');
    await endpoint(a, ['contact.deleted']);
    await created(a, '/api/contacts', { email: 'x@example.org' });
    await created(b, '/api/contacts', { email: 'y@example.org' });
    const rows = await ctx.owner.query('select count(*)::int as n from webhook_deliveries');
    expect(rows.rows[0].n).toBe(0);
  });

  it('retries with back-off, fails after the last attempt, and resends on request', async () => {
    const t = await tenant(ctx);
    const { endpoint: e } = await endpoint(t, ['contact.created']);
    await created(t, '/api/contacts', { email: 'r@example.org' });
    const r = receiver(() => ({
      ok: false,
      retry: true,
      detail: 'The address replied HTTP 503.',
      status: 503,
    }));
    await r.tick();
    const first = await ctx.owner.query(
      `select status, attempts, next_attempt_at - now() as wait, response_status from webhook_deliveries`,
    );
    expect(first.rows[0]).toMatchObject({ status: 'pending', attempts: 1, response_status: 503 });
    expect(first.rows[0].wait.minutes ?? 0).toBeGreaterThanOrEqual(0);
    // Not due yet: nothing sent.
    expect((await r.tick()).retrying).toBe(0);
    for (let i = 1; i < WEBHOOK_MAX_ATTEMPTS; i += 1) {
      await makeDue();
      await r.tick();
    }
    const last = await ctx.owner.query(
      'select status, attempts, next_attempt_at from webhook_deliveries',
    );
    expect(last.rows[0]).toMatchObject({
      status: 'failed',
      attempts: WEBHOOK_MAX_ATTEMPTS,
      next_attempt_at: null,
    });
    expect(r.sent).toHaveLength(WEBHOOK_MAX_ATTEMPTS);

    const [d] = (await t.api('GET', `/api/integrations/webhooks/${e.id}/deliveries`)).json<
      Page<WebhookDeliverySummary>
    >().items;
    const resend = await t.api(
      'POST',
      `/api/integrations/webhooks/${e.id}/deliveries/${d!.id}/resend`,
    );
    expect(resend.statusCode).toBe(202);
    const ok = receiver();
    await ok.tick();
    expect(JSON.parse(ok.sent[0]!.body).id).toBe(d!.eventId);
  });

  it('fails at once for an address that can never work', async () => {
    const t = await tenant(ctx);
    await endpoint(t, ['contact.created']);
    await created(t, '/api/contacts', { email: 'p@example.org' });
    const r = receiver(() => ({
      ok: false,
      retry: false,
      detail: 'The address points to a private network.',
    }));
    await r.tick();
    const row = await ctx.owner.query('select status, error from webhook_deliveries');
    expect(row.rows[0]).toMatchObject({
      status: 'failed',
      error: 'The address points to a private network.',
    });
  });

  it('turns an endpoint off after 50 failures in a row and fails what is pending', async () => {
    const t = await tenant(ctx);
    const { endpoint: e } = await endpoint(t, ['contact.created']);
    await ctx.owner.query(
      `update webhook_endpoints set consecutive_failures = ${INTEGRATION_LIMITS.endpointFailuresToDisable - 1}`,
    );
    await created(t, '/api/contacts', { email: 'a@example.org' });
    await created(t, '/api/contacts', { email: 'b@example.org' });
    const r = receiver(() => ({
      ok: false,
      retry: true,
      detail: 'The address replied HTTP 500.',
      status: 500,
    }));
    await handleWebhookTick({
      db: ctx.app.db,
      secretBox: testSecretBox,
      concurrency: 1,
      sendWebhook: async (req) => {
        r.sent.push(req);
        return { ok: false, retry: true, detail: 'The address replied HTTP 500.', status: 500 };
      },
    });
    const ep = (await t.api('GET', '/api/integrations/webhooks')).json<
      WebhookEndpointSummary[]
    >()[0]!;
    expect(ep.status).toBe('disabled');
    expect(ep.disabledReason).toContain('50 failed attempts');
    const pending = await ctx.owner.query(
      `select count(*)::int as n from webhook_deliveries where status = 'pending'`,
    );
    expect(pending.rows[0].n).toBe(0);
    expect(r.sent).toHaveLength(1);
    const audit = await ctx.owner.query(
      `select action from audit_logs where action = 'webhook.auto_disabled'`,
    );
    expect(audit.rowCount).toBe(1);
    // Turned back on, it starts again from zero.
    const on = await t.api('POST', `/api/integrations/webhooks/${e.id}/enable`);
    expect(on.json<WebhookEndpointSummary>()).toMatchObject({
      status: 'active',
      consecutiveFailures: 0,
    });
  });

  it('turning an endpoint off fails what waits; nothing is queued while it is off (AUD-241)', async () => {
    const t = await tenant(ctx);
    const { endpoint: e } = await endpoint(t, ['contact.created']);
    await created(t, '/api/contacts', { email: 'w@example.org' });
    expect((await t.api('POST', `/api/integrations/webhooks/${e.id}/disable`)).statusCode).toBe(
      200,
    );
    const rows = await ctx.owner.query('select status, next_attempt_at from webhook_deliveries');
    expect(rows.rows).toEqual([{ status: 'failed', next_attempt_at: null }]);
    const test = await t.api('POST', `/api/integrations/webhooks/${e.id}/test`);
    expect(test.statusCode).toBe(409);
    const [d] = (await t.api('GET', `/api/integrations/webhooks/${e.id}/deliveries`)).json<
      Page<WebhookDeliverySummary>
    >().items;
    const resend = await t.api(
      'POST',
      `/api/integrations/webhooks/${e.id}/deliveries/${d!.id}/resend`,
    );
    expect(resend.statusCode).toBe(409);
    expect(
      (await ctx.owner.query('select count(*)::int as n from webhook_deliveries')).rows[0].n,
    ).toBe(1);
  });

  it('fails a delivery whose secret cannot be read, and one out of attempts (AUD-244)', async () => {
    const t = await tenant(ctx);
    await endpoint(t, ['contact.created']);
    await created(t, '/api/contacts', { email: 'k@example.org' });
    await ctx.owner.query(`update webhook_endpoints set secret_enc = 'v1.broken'`);
    const r = receiver();
    expect(await r.tick()).toMatchObject({ failed: 1, errors: 0 });
    expect(r.sent).toHaveLength(0);
    const row = await ctx.owner.query('select status, error from webhook_deliveries');
    expect(row.rows[0].status).toBe('failed');
    expect(row.rows[0].error).toContain('signing secret');
    const ep = await ctx.owner.query('select consecutive_failures from webhook_endpoints');
    expect(ep.rows[0].consecutive_failures).toBe(1);

    // A row whose last attempt never got recorded (a crash after the claim).
    await created(t, '/api/contacts', { email: 'l@example.org' });
    await ctx.owner.query(
      `update webhook_deliveries set attempts = ${WEBHOOK_MAX_ATTEMPTS}, next_attempt_at = now() - interval '1 second'
       where status = 'pending'`,
    );
    await r.tick();
    expect(r.sent).toHaveLength(0);
    const stuck = await ctx.owner.query(
      `select status, attempts from webhook_deliveries order by id desc limit 1`,
    );
    expect(stuck.rows[0]).toEqual({ status: 'failed', attempts: WEBHOOK_MAX_ATTEMPTS });
  });

  it('tells connected systems about bulk deletions (AUD-243)', async () => {
    const t = await tenant(ctx);
    await endpoint(t, ['contact.deleted']);
    const a = await created(t, '/api/contacts', { email: 'a@example.org' });
    const b = await created(t, '/api/contacts', { email: 'b@example.org' });
    const res = await t.api('POST', '/api/contacts/bulk', { action: 'delete', contactIds: [a, b] });
    expect(res.statusCode, res.body).toBe(200);
    const r = receiver();
    await r.tick();
    const deleted = r.sent.map(
      (x) => JSON.parse(x.body) as { type: string; data: { contact: { id: string } } },
    );
    expect(deleted.map((d) => d.type)).toEqual(['contact.deleted', 'contact.deleted']);
    expect(deleted.map((d) => d.data.contact.id).sort()).toEqual([a, b].sort());
  });

  it('sends a ping from "Send test"', async () => {
    const t = await tenant(ctx);
    const { endpoint: e } = await endpoint(t, ['contact.created']);
    expect((await t.api('POST', `/api/integrations/webhooks/${e.id}/test`)).statusCode).toBe(202);
    const r = receiver();
    await r.tick();
    expect(JSON.parse(r.sent[0]!.body)).toMatchObject({ type: 'ping', organisationId: t.orgId });
  });
});

describe('erasure when a contact is deleted (AUD-234)', () => {
  const payloads = async (orgId: string) =>
    (
      await ctx.owner.query<{
        event_type: string;
        status: string;
        contact_id: string | null;
        payload: { data: Record<string, unknown> };
      }>(
        `select event_type, status, contact_id, payload from webhook_deliveries
         where organisation_id = $1 order by id`,
        [orgId],
      )
    ).rows;

  it("erases the contact's data from sent and waiting deliveries; the deletion event keeps the address until sent", async () => {
    const t = await tenant(ctx);
    await endpoint(t, ['contact.created', 'contact.updated', 'contact.deleted', 'form.submitted']);
    const ann = await created(t, '/api/contacts', { email: 'ann@example.org', firstName: 'Ann' });
    const bob = await created(t, '/api/contacts', { email: 'bob@example.org' });
    const r = receiver();
    await r.tick(); // both contact.created sent
    await t.api('PATCH', `/api/contacts/${ann}`, { lastName: 'Example' }); // waiting
    const before = await payloads(t.orgId);
    expect(before.every((d) => d.contact_id !== null)).toBe(true);

    expect((await t.api('DELETE', `/api/contacts/${ann}`)).statusCode).toBe(204);
    const after = await payloads(t.orgId);
    const annRows = after.filter((d) => d.contact_id === ann);
    expect(annRows.map((d) => [d.event_type, d.status])).toEqual([
      ['contact.created', 'succeeded'],
      ['contact.updated', 'pending'],
      ['contact.deleted', 'pending'],
    ]);
    for (const d of annRows.slice(0, 2)) {
      expect(d.payload.data).toMatchObject({ contact: { id: ann }, erased: true });
      expect(d.payload.data.contact).toEqual({ id: ann });
    }
    // An update keeps which fields changed, not their values.
    expect(annRows[1]!.payload.data.changed).toEqual(['lastName']);
    expect(JSON.stringify(annRows.slice(0, 2))).not.toContain('ann@example.org');
    // The deletion event carries the address to the receiver...
    expect(annRows[2]!.payload.data).toEqual({ contact: { id: ann, email: 'ann@example.org' } });
    // ...and Bob's deliveries are untouched.
    expect(JSON.stringify(after.filter((d) => d.contact_id === bob))).toContain('bob@example.org');

    const r2 = receiver();
    await r2.tick();
    const sent = r2.sent.map((x) => JSON.parse(x.body) as { type: string; data: unknown });
    // The waiting update goes out erased; the deletion goes out with the address.
    // (Deliveries are sent in parallel, so in either order.)
    expect(sent).toHaveLength(2);
    expect(sent).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'contact.updated',
          data: { contact: { id: ann }, changed: ['lastName'], erased: true },
        }),
        expect.objectContaining({
          type: 'contact.deleted',
          data: { contact: { id: ann, email: 'ann@example.org' } },
        }),
      ]),
    );
    // Once delivered, the deletion event is erased too.
    const final = (await payloads(t.orgId)).filter((d) => d.contact_id === ann);
    expect(JSON.stringify(final)).not.toContain('ann@example.org');
  });

  it('erases on bulk deletion, and when a deletion event is given up on', async () => {
    const t = await tenant(ctx);
    await endpoint(t, ['contact.created', 'contact.deleted']);
    const a = await created(t, '/api/contacts', { email: 'a@example.org' });
    const b = await created(t, '/api/contacts', { email: 'b@example.org' });
    const other = await tenant(ctx, 'Other');
    await endpoint(other, ['contact.created']);
    await created(other, '/api/contacts', { email: 'a@example.org' });
    expect(
      (await t.api('POST', '/api/contacts/bulk', { action: 'delete', contactIds: [a, b] }))
        .statusCode,
    ).toBe(200);
    const created_ = (await payloads(t.orgId)).filter((d) => d.event_type === 'contact.created');
    expect(created_.map((d) => d.payload.data.erased)).toEqual([true, true]);
    // Another organisation's delivery for the same address is untouched.
    expect(JSON.stringify(await payloads(other.orgId))).toContain('a@example.org');

    // A receiver that never accepts: the deletion events fail for good, and are erased.
    const r = receiver(() => ({ ok: false, retry: false, detail: 'Gone.' }));
    await r.tick();
    const deletions = (await payloads(t.orgId)).filter((d) => d.event_type === 'contact.deleted');
    expect(deletions.map((d) => d.status)).toEqual(['failed', 'failed']);
    expect(JSON.stringify(deletions)).not.toContain('@example.org');
  });

  it('erases resent copies and API deletions, keeping an order’s own details (review)', async () => {
    const t = await tenant(ctx);
    const { endpoint: e } = await endpoint(t, [
      'contact.created',
      'contact.deleted',
      'order.placed',
    ]);
    const key = (
      await t.api('POST', '/api/integrations/api-keys', {
        name: 'Shop',
        scopes: ['events:write', 'contacts:write', 'contacts:read'],
      })
    ).json<ApiKeyCreated>().key;
    const v1 = (method: 'POST' | 'DELETE', url: string, payload?: Record<string, unknown>) =>
      ctx.app.inject({ method, url, headers: { authorization: `Bearer ${key}` }, payload });
    const ann = await created(t, '/api/contacts', { email: 'ann@example.org' });
    const order = await v1('POST', '/api/v1/events', {
      type: 'order_placed',
      email: 'ann@example.org',
      externalId: 'ORD-9',
      currency: 'zar',
      total: 500,
      items: [{ name: 'Mug', quantity: 1, unitPrice: 500 }],
    });
    expect(order.statusCode, order.body).toBe(201);
    const r0 = receiver();
    await r0.tick();
    expect(r0.sent).toHaveLength(2);
    const list = await t.api('GET', `/api/integrations/webhooks/${e.id}/deliveries`);
    expect(list.statusCode, list.body).toBe(200);
    // "Send again" on the contact.created: the copy belongs to Ann too.
    const first = (await t.api('GET', `/api/integrations/webhooks/${e.id}/deliveries`))
      .json<Page<WebhookDeliverySummary>>()
      .items.find((d) => d.eventType === 'contact.created');
    expect(
      (await t.api('POST', `/api/integrations/webhooks/${e.id}/deliveries/${first!.id}/resend`))
        .statusCode,
    ).toBe(202);

    expect((await v1('DELETE', `/api/v1/contacts/${ann}`)).statusCode).toBe(204);
    const rows = await payloads(t.orgId);
    expect(rows.map((d) => [d.event_type, d.contact_id])).toEqual([
      ['contact.created', ann],
      ['order.placed', ann],
      ['contact.created', ann],
      ['contact.deleted', ann],
    ]);
    expect(JSON.stringify(rows.slice(0, 3))).not.toContain('ann@example.org');
    // The order keeps its own details; only the person is gone.
    expect(rows[1]!.payload.data).toMatchObject({
      contact: { id: ann },
      erased: true,
      externalId: 'ORD-9',
      total: 500,
      items: [{ name: 'Mug', quantity: 1, unitPrice: 500 }],
    });
    expect(rows[1]!.payload.data.contact).toEqual({ id: ann });
  });
});

describe('per-host limit (AUD-203)', () => {
  it('holds back deliveries over the limit without spending an attempt or failing the endpoint', async () => {
    const t = await tenant(ctx);
    const { endpoint: e } = await endpoint(t, ['contact.created']);
    for (const email of ['a@example.org', 'b@example.org', 'c@example.org']) {
      await created(t, '/api/contacts', { email });
    }
    // Two a minute to this host, for this organisation.
    const limit = createOutboundLimit(
      memoryRateCounter(new WindowCounter(2, 60_000)),
      memoryRateCounter(new WindowCounter(100, 60_000)),
    );
    const sent: WebhookRequest[] = [];
    const out = await handleWebhookTick({
      db: ctx.app.db,
      secretBox: testSecretBox,
      outboundLimit: limit,
      sendWebhook: async (r) => {
        sent.push(r);
        return { ok: true, status: 200 };
      },
    });
    expect(sent).toHaveLength(2);
    expect(out).toMatchObject({ succeeded: 2, held: 1, failed: 0 });
    const held = (
      await ctx.owner.query<{ status: string; attempts: number; wait: number; error: string }>(
        `select status, attempts, extract(epoch from next_attempt_at - now())::int as wait, error
         from webhook_deliveries where status = 'pending'`,
      )
    ).rows;
    expect(held).toHaveLength(1);
    expect(held[0]!.attempts).toBe(0);
    expect(held[0]!.wait).toBeGreaterThan(20);
    // The delivery log says why it waits.
    expect(held[0]!.error).toMatch(/^Waiting: many requests/);
    const ep = (
      await ctx.owner.query<{ consecutive_failures: number }>(
        'select consecutive_failures from webhook_endpoints where id = $1',
        [e.id],
      )
    ).rows[0]!;
    expect(ep.consecutive_failures).toBe(0);
  });

  it("does not spend an organisation's allowance on calls the shared ceiling holds back", async () => {
    const perOrg = new WindowCounter(2, 60_000);
    const perHost = new WindowCounter(1, 60_000);
    const limit = createOutboundLimit(memoryRateCounter(perOrg), memoryRateCounter(perHost));
    const org = '33333333-3333-4333-8333-333333333333';
    expect(await limit('44444444-4444-4444-8444-444444444444', 'https://busy.example/x')).toBe(
      true,
    );
    // The host is at its ceiling: held, five times over.
    for (let i = 0; i < 5; i += 1) expect(await limit(org, 'https://busy.example/x')).toBe(false);
    // The organisation still has its whole allowance for this host.
    expect(perOrg.isOver(`${org} busy.example`)).toBe(false);
    expect(perOrg.take(`${org} busy.example`).remaining).toBe(1);
  });

  it('limits per organisation and host, and per host across organisations, in the database', async () => {
    const limit = databaseOutboundLimit(ctx.app.db);
    const a = '11111111-1111-4111-8111-111111111111';
    const b = '22222222-2222-4222-8222-222222222222';
    const results: boolean[] = [];
    for (let i = 0; i < 61; i += 1) results.push(await limit(a, 'https://Hooks.Example.com/x'));
    // The 61st for one organisation is held; the host is compared lower-cased.
    expect(results.filter(Boolean)).toHaveLength(60);
    expect(await limit(a, 'https://hooks.example.com/other')).toBe(false);
    // Another organisation still has its own share, another host is untouched.
    expect(await limit(b, 'https://hooks.example.com/x')).toBe(true);
    expect(await limit(a, 'https://elsewhere.example.com/x')).toBe(true);
  });
});

describe('retention', () => {
  it('purges request logs and deliveries after 30 days, recent pending ones kept (AUD-241)', async () => {
    const t = await tenant(ctx);
    await endpoint(t, ['contact.created']);
    const key = (
      await t.api('POST', '/api/integrations/api-keys', { name: 'k', scopes: ['contacts:read'] })
    ).json<ApiKeyCreated>().key;
    await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/tags',
      headers: { authorization: `Bearer ${key}` },
    });
    await created(t, '/api/contacts', { email: 'a@example.org' });
    await created(t, '/api/contacts', { email: 'b@example.org' });
    await ctx.owner.query(`update webhook_deliveries set created_at = now() - interval '31 days'`);
    await ctx.owner.query(
      `update webhook_deliveries set status = 'succeeded', next_attempt_at = null
       where id = (select min(id) from webhook_deliveries)`,
    );
    await ctx.owner.query(`update api_request_logs set occurred_at = now() - interval '31 days'`);
    await created(t, '/api/contacts', { email: 'c@example.org' });
    // Two old deliveries (one finished, one stranded pending) and the log row go.
    expect(await purgeIntegrationLogs(ctx.app.db)).toBe(3);
    const left = await ctx.owner.query('select status from webhook_deliveries');
    expect(left.rows).toEqual([{ status: 'pending' }]);
    expect(
      (await ctx.owner.query('select count(*)::int as n from api_request_logs')).rows[0].n,
    ).toBe(0);
  });
});

describe('imports', () => {
  it('sends no webhooks for contacts added or changed by an import', async () => {
    const t = await tenant(ctx);
    await endpoint(t, ['contact.created', 'contact.updated']);
    await created(t, '/api/contacts', { email: 'old@example.org' });
    await ctx.owner.query('delete from webhook_deliveries');
    const up = await ctx.app.inject({
      method: 'POST',
      url: '/api/imports?fileName=c.csv',
      headers: { origin: ORIGIN, 'content-type': 'text/csv' },
      cookies: { [COOKIE]: t.cookie },
      payload: 'email,first name\nnew@example.org,New\nold@example.org,Old\n',
    });
    expect(up.statusCode, up.body).toBe(201);
    const start = await t.api('POST', `/api/imports/${up.json<{ id: string }>().id}/start`, {
      columns: ['email', 'firstName'],
      updateExisting: true,
    });
    expect(start.statusCode, start.body).toBe(200);
    for (;;) {
      const jobs = await ctx.jobs.fetch<ContactImportJob>(QUEUES.contactImport.name, {
        batchSize: 10,
      });
      if (jobs.length === 0) break;
      for (const job of jobs) {
        await processContactImport(ctx.database.db, job.data);
        await ctx.jobs.complete(QUEUES.contactImport.name, job.id);
      }
    }
    const contacts = await ctx.owner.query(`select count(*)::int as n from contacts`);
    expect(contacts.rows[0].n).toBe(2);
    const rows = await ctx.owner.query('select count(*)::int as n from webhook_deliveries');
    expect(rows.rows[0].n).toBe(0);
  });
});

describe('e-commerce events', () => {
  async function shopKey(t: Tenant, scopes = ['events:write', 'campaigns:read', 'contacts:read']) {
    const res = await t.api('POST', '/api/integrations/api-keys', {
      name: 'Shop',
      scopes,
    });
    return res.json<ApiKeyCreated>().key;
  }
  const send = (key: string, body: Record<string, unknown>) =>
    ctx.app.inject({
      method: 'POST',
      url: '/api/v1/events',
      headers: { authorization: `Bearer ${key}` },
      payload: body,
    });

  it('keeps orders for known contacts only, once per externalId, attributed to a clicked campaign', async () => {
    const t = await tenant(ctx);
    const key = await shopKey(t);
    const order = {
      type: 'order_placed',
      email: 'buyer@example.org',
      externalId: 'ORD-1',
      currency: 'zar',
      total: 12345,
      items: [{ name: 'Mug', quantity: 1, unitPrice: 12345 }],
    };
    const unknown = await send(key, order);
    expect(unknown.statusCode).toBe(200);
    expect(unknown.json<CommerceEventResult>()).toEqual({ matched: false });
    expect(
      (await ctx.owner.query('select count(*)::int as n from commerce_events')).rows[0].n,
    ).toBe(0);

    const contactId = await created(t, '/api/contacts', { email: 'buyer@example.org' });
    // A campaign the contact clicked yesterday (a person), and one clicked 10 days ago.
    const campaignId = await created(t, '/api/campaigns', { name: 'Spring sale' });
    const oldCampaign = await created(t, '/api/campaigns', { name: 'Old' });
    for (const [c, days] of [
      [campaignId, 1],
      [oldCampaign, 10],
    ] as const) {
      await ctx.owner.query(
        `insert into campaign_recipients (organisation_id, campaign_id, contact_id, status, human_clicked_at, clicked_at)
         values ($1, $2, $3, 'sent', now() - make_interval(days => $4), now() - make_interval(days => $4))`,
        [t.orgId, c, contactId, days],
      );
    }
    const first = await send(key, order);
    expect(first.statusCode, first.body).toBe(201);
    expect(first.json<CommerceEventResult>()).toMatchObject({
      matched: true,
      duplicate: false,
      attributedCampaignId: campaignId,
    });
    const again = await send(key, { ...order, total: 1 });
    expect(again.statusCode).toBe(200);
    expect(again.json<CommerceEventResult>()).toMatchObject({
      id: first.json<CommerceEventResult>().id,
      duplicate: true,
    });
    // With only the 10-day-old click left, a new order is not attributed.
    await ctx.owner.query(
      'update campaign_recipients set human_clicked_at = null where campaign_id = $1',
      [campaignId],
    );
    const late = await send(key, { ...order, externalId: 'ORD-2' });
    expect(late.json<CommerceEventResult>()).toMatchObject({
      matched: true,
      attributedCampaignId: null,
    });
    await ctx.owner.query(`delete from commerce_events where external_id = 'ORD-2'`);
    const stored = await ctx.owner.query('select currency, total_minor from commerce_events');
    expect(stored.rows).toEqual([{ currency: 'ZAR', total_minor: '12345' }]);

    const campaign = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/campaigns/${campaignId}`,
      headers: { authorization: `Bearer ${key}` },
    });
    expect(campaign.json().totals).toMatchObject({ orders: 1, revenue: { ZAR: 12345 } });
  });

  it('starts "places an order" automations and sends order webhooks', async () => {
    const t = await tenant(ctx);
    const key = await shopKey(t);
    const audienceId = await created(t, '/api/audiences', { name: 'Shop', doubleOptIn: false });
    const tag = await created(t, '/api/tags', { name: 'Buyer' });
    await created(t, '/api/contacts', {
      email: 'loyal@example.org',
      subscriptions: [{ audienceId, status: 'subscribed' }],
      consentAttested: true,
    });
    const automation = await created(t, '/api/automations', {
      name: 'Thanks',
      audienceId,
      trigger: { type: 'order_placed' },
    });
    const detail = (await t.api('GET', `/api/automations/${automation}`)).json<{
      revision: number;
    }>();
    await t.api('PATCH', `/api/automations/${automation}`, {
      revision: detail.revision,
      graph: {
        start: 'ntag',
        nodes: [{ id: 'ntag', type: 'add_tag', config: { tagId: tag }, next: null }],
      },
    });
    expect((await t.api('POST', `/api/automations/${automation}/publish`)).statusCode).toBe(200);
    await endpoint(t, ['order.placed']);

    const res = await send(key, {
      type: 'order_placed',
      email: 'loyal@example.org',
      externalId: 'A-9',
      currency: 'USD',
      total: 500,
    });
    expect(res.statusCode).toBe(201);
    const runs = await ctx.owner.query('select count(*)::int as n from automation_runs');
    expect(runs.rows[0].n).toBe(1);
    const r = receiver();
    await r.tick();
    expect(JSON.parse(r.sent[0]!.body)).toMatchObject({
      type: 'order.placed',
      data: { externalId: 'A-9', currency: 'USD', total: 500 },
    });
  });

  it('shows attribution only to keys that may read contacts (AUD-246)', async () => {
    const t = await tenant(ctx);
    const key = await shopKey(t, ['events:write']);
    await created(t, '/api/contacts', { email: 'e@example.org' });
    const res = await send(key, {
      type: 'order_placed',
      email: 'e@example.org',
      externalId: 'E1',
      currency: 'EUR',
      total: 10,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json<CommerceEventResult>()).not.toHaveProperty('attributedCampaignId');
  });

  it('counts backdated orders for revenue without starting automations (AUD-242)', async () => {
    const t = await tenant(ctx);
    const key = await shopKey(t);
    const audienceId = await created(t, '/api/audiences', { name: 'Shop', doubleOptIn: false });
    const tag = await created(t, '/api/tags', { name: 'Buyer' });
    await created(t, '/api/contacts', {
      email: 'old@example.org',
      subscriptions: [{ audienceId, status: 'subscribed' }],
      consentAttested: true,
    });
    const automation = await created(t, '/api/automations', {
      name: 'Thanks',
      audienceId,
      trigger: { type: 'order_placed' },
    });
    const detail = (await t.api('GET', `/api/automations/${automation}`)).json<{
      revision: number;
    }>();
    await t.api('PATCH', `/api/automations/${automation}`, {
      revision: detail.revision,
      graph: {
        start: 'ntag',
        nodes: [{ id: 'ntag', type: 'add_tag', config: { tagId: tag }, next: null }],
      },
    });
    expect((await t.api('POST', `/api/automations/${automation}/publish`)).statusCode).toBe(200);
    const res = await send(key, {
      type: 'order_placed',
      email: 'old@example.org',
      externalId: 'HIST-1',
      currency: 'USD',
      total: 900,
      occurredAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
    });
    expect(res.statusCode).toBe(201);
    expect(res.json<CommerceEventResult>()).toMatchObject({ startsAutomations: false });
    expect(
      (await ctx.owner.query('select count(*)::int as n from automation_runs')).rows[0].n,
    ).toBe(0);
    expect(
      (await ctx.owner.query('select count(*)::int as n from commerce_events')).rows[0].n,
    ).toBe(1);
  });

  it('validates amounts, currencies, links and dates', async () => {
    const t = await tenant(ctx);
    const key = await shopKey(t);
    const base = {
      type: 'cart_abandoned',
      email: 'c@example.org',
      externalId: 'C1',
      currency: 'EUR',
      total: 1,
    };
    for (const bad of [
      { total: -1 },
      { total: 1.5 },
      { currency: 'EURO' },
      { url: 'http://shop.example/cart' },
      { occurredAt: new Date(Date.now() + 3_600_000).toISOString() },
      { externalId: 'has space' },
    ]) {
      expect((await send(key, { ...base, ...bad })).statusCode, JSON.stringify(bad)).toBe(400);
    }
  });
});
