/**
 * Billing, plans and plan limits (ADR-0016): limits on every growth path,
 * checkout with the fake provider, plan changes, signed provider webhooks,
 * billing emails and tenant isolation.
 */
import { createHmac } from 'node:crypto';
import type { MeResponse } from '@mailora/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FORM_TEMPLATES } from '@mailora/shared';
import type {
  ApiErrorBody,
  ApiKeyCreated,
  BillingOverview,
  CampaignCheck,
  InvoiceDetail,
  InvoiceSummary,
  PlanLimits,
  PublicPlans,
} from '@mailora/shared';
import { handleBillingTick } from '../src/jobs/billing.js';
import { handleCampaignDispatch } from '../src/jobs/campaigns.js';
import { handleCampaignDelivery, type DeliveryDeps } from '../src/jobs/delivery.js';
import {
  QUEUES,
  type BillingEventJob,
  type CampaignDispatchJob,
  type JobSender,
} from '../src/jobs/queue.js';
import { transactionExecutor } from '../src/jobs/tx-executor.js';
import { createMemoryProvider } from '../src/delivery/providers.js';
import { signFormToken } from '../src/modules/forms/form-token.js';
import { processContactImport } from '../src/modules/imports/process.js';
import { BillingProviderError, FakeBillingProvider } from '../src/modules/billing/provider.js';
import { processBillingEvent } from '../src/modules/billing/service.js';
import { reserveContacts } from '../src/modules/billing/entitlements.js';
import { withTenant } from '../src/db/tenant.js';
import { sql } from 'drizzle-orm';
import { campaignFixtures } from './campaign-fixtures.js';
import { testSecretBox } from './domain-fixtures.js';
import {
  COOKIE,
  MemoryMailer,
  ORIGIN,
  as,
  createTestContext,
  deliverQueuedEmails,
  register,
  resetDatabase,
  uniqueEmail,
  type TestContext,
} from './helpers.js';
import { memberWithRole, tenant, type Tenant } from './tenant-helpers.js';

const fake = new FakeBillingProvider(ORIGIN);
let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext({ BILLING_VAT_RATE: '0.15' }, { billingProvider: fake });
});
afterAll(async () => ctx.close());
beforeEach(async () => {
  await resetDatabase(ctx.owner);
  await ctx.owner.query(`delete from plans where key like 't\\_%'`);
  fake.transactions.clear();
  fake.subscriptions.clear();
  fake.calls.length = 0;
  fake.failNext = null;
  fake.failOp = null;
  fake.holdSubscriptions = false;
  fake.releaseSubscriptions();
  fake.subscriptions.clear();
});

const { created, contact, seeded, readyCampaign } = campaignFixtures(() => ctx);
const billingDeps = () => ({ ...ctx.billing, jobs: ctx.jobs as unknown as JobSender });

/** An organisation on the Free plan, like a real new one, with a verified owner. */
async function freeTenant(name = 'Fiona'): Promise<Tenant> {
  const r = await register(ctx.app, { name, organisationName: `Free plan ${name}` });
  const t = {
    ...r,
    orgId: r.me.activeOrganisation!.id,
    userId: r.me.user.id,
    api: as(ctx.app, r.cookie),
  };
  await ctx.owner.query('update users set email_verified_at = now() where id = $1', [t.userId]);
  return t;
}

let planCounter = 0;
const NO_LIMITS: PlanLimits = {
  imageStorageMb: null,
  contacts: null,
  monthlyEmails: null,
  users: null,
  audiences: null,
  automations: null,
  integrations: null,
  monthlyApiRequests: null,
};

/** Put an organisation on a plan made for the test (arranged by hand). */
async function onPlan(t: Tenant, limits: Partial<PlanLimits>): Promise<string> {
  planCounter += 1;
  const key = `t_${planCounter}`;
  await ctx.owner.query(
    `insert into plans (key, name, price_minor, self_serve, limits) values ($1, $2, 0, false, $3)`,
    [key, `Test ${planCounter}`, JSON.stringify({ ...NO_LIMITS, ...limits })],
  );
  await ctx.owner.query(
    `insert into organisation_subscriptions (organisation_id, plan_key, status, provider)
     values ($1, $2, 'active', 'manual')
     on conflict (organisation_id) do update set plan_key = excluded.plan_key, status = 'active'`,
    [t.orgId, key],
  );
  return key;
}

async function setLimits(key: string, limits: Partial<PlanLimits>) {
  await ctx.owner.query(`update plans set limits = $2 where key = $1`, [
    key,
    JSON.stringify({ ...NO_LIMITS, ...limits }),
  ]);
}

const errorOf = (res: { body: string }) => JSON.parse(res.body) as ApiErrorBody;

async function overview(t: Tenant): Promise<BillingOverview> {
  const res = await t.api('GET', '/api/billing');
  expect(res.statusCode, res.body).toBe(200);
  return res.json<BillingOverview>();
}

async function subscription(orgId: string) {
  const { rows } = await ctx.owner.query<{
    plan_key: string;
    status: string;
    provider_subscription_code: string | null;
    pending_plan_key: string | null;
    current_period_end: Date | null;
    grace_until: Date | null;
  }>(`select * from organisation_subscriptions where organisation_id = $1`, [orgId]);
  return rows[0] ?? null;
}

/** Checkout through the fake payment page; returns the reference. */
async function pay(t: Tenant, planKey: string, outcome: 'success' | 'failed' = 'success') {
  const start = await t.api('POST', '/api/billing/checkout', { planKey });
  expect(start.statusCode, start.body).toBe(200);
  const { reference, authorizationUrl } = start.json<{
    reference: string;
    authorizationUrl: string;
  }>();
  expect(authorizationUrl).toBe(
    `${ORIGIN}/app/settings/billing/fake-checkout?reference=${reference}`,
  );
  const settle = await t.api('POST', `/api/billing/fake/${reference}`, { outcome });
  expect(settle.statusCode, settle.body).toBe(204);
  return reference;
}

async function complete(t: Tenant, reference: string) {
  const res = await t.api('POST', `/api/billing/checkout/${reference}/complete`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json<{ status: string; planKey?: string }>();
}

const sign = (body: string, secret = fake.webhookSecret) =>
  createHmac('sha512', secret).update(body).digest('hex');

function webhook(payload: unknown, signature?: string) {
  const body = JSON.stringify(payload);
  return ctx.app.inject({
    method: 'POST',
    url: '/api/webhooks/paystack',
    headers: {
      'content-type': 'application/json',
      'x-paystack-signature': signature ?? sign(body),
    },
    payload: body,
  });
}

/** Process every queued provider event the way the worker does. */
async function processEvents() {
  const outcomes: Array<{ status: string; reason?: string }> = [];
  for (;;) {
    const jobs = await ctx.jobs.fetch<BillingEventJob>(QUEUES.billingEvent.name, { batchSize: 10 });
    if (jobs.length === 0) return outcomes;
    for (const job of jobs) {
      outcomes.push(await processBillingEvent(billingDeps(), ctx.database.db, job.data.eventId));
      await ctx.jobs.complete(QUEUES.billingEvent.name, job.id);
    }
  }
}

describe('plans and usage', () => {
  it('lists the plans on sale to anyone, without provider codes', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/plans' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=300');
    const body = res.json<PublicPlans>();
    expect(body.vatIncluded).toBe(true);
    expect(body.plans.map((p) => p.key)).toEqual(['free', 'starter', 'professional', 'business']);
    expect(Object.keys(body.plans[0]!).sort()).toEqual(
      ['currency', 'key', 'limits', 'name', 'priceMinor', 'selfServe'].sort(),
    );
  });

  it('starts a new organisation on Free, showing usage against its limits', async () => {
    const t = await freeTenant();
    const o = await overview(t);
    expect(o.plan.key).toBe('free');
    expect(o.subscribedPlanKey).toBeNull();
    expect(o.status).toBeNull();
    expect(o.meters.find((m) => m.key === 'contacts')).toMatchObject({ used: 0, limit: 500 });
    expect(o.meters.find((m) => m.key === 'users')).toMatchObject({ used: 1, limit: 1, share: 1 });
    expect(o.plans.map((p) => p.key)).toEqual([
      'free',
      'starter',
      'professional',
      'business',
      'enterprise',
    ]);
    // Provider plan codes stay on the server.
    expect(JSON.stringify(o.plans)).not.toContain('paystack');
    expect(o.vatRate).toBe(0.15);
    expect(new Date(o.usageResetsAt).getUTCDate()).toBe(1);
  });

  it('lets owners and admins see billing, owners alone change it, and nobody else', async () => {
    const { owner, api: admin } = await memberWithRole(ctx, 'admin');
    expect((await admin('GET', '/api/billing')).statusCode).toBe(200);
    expect((await admin('GET', '/api/billing/invoices')).statusCode).toBe(200);
    expect((await admin('POST', '/api/billing/checkout', { planKey: 'starter' })).statusCode).toBe(
      403,
    );
    expect((await admin('POST', '/api/billing/cancel')).statusCode).toBe(403);
    expect((await admin('PUT', '/api/billing/profile', { legalName: 'X' })).statusCode).toBe(403);
    const { api: analyst } = await memberWithRole(ctx, 'analyst');
    expect((await analyst('GET', '/api/billing')).statusCode).toBe(403);
    expect(
      (await owner.api('PUT', '/api/billing/profile', { legalName: 'Olive Ltd' })).statusCode,
    ).toBe(200);
  });
});

describe('plan limits', () => {
  it('refuses audiences, automations, integrations and users past the Free plan', async () => {
    const t = await freeTenant();
    const audience = await created(t, '/api/audiences', { name: 'One' });
    const second = await t.api('POST', '/api/audiences', { name: 'Two' });
    expect(second.statusCode).toBe(402);
    expect(errorOf(second).error).toMatchObject({
      code: 'PLAN_LIMIT',
      details: { limit: 'audiences', allowed: 1, planKey: 'free' },
    });
    expect(errorOf(second).error.message).toContain('Free plan allows 1 audiences');

    const automation = { name: 'Welcome', audienceId: audience, trigger: { type: 'subscribed' } };
    expect((await t.api('POST', '/api/automations', automation)).statusCode).toBe(201);
    expect((await t.api('POST', '/api/automations', automation)).statusCode).toBe(402);

    const key = await t.api('POST', '/api/integrations/api-keys', {
      name: 'K',
      scopes: ['contacts:read'],
    });
    expect(key.statusCode).toBe(402);
    expect(errorOf(key).error.message).toContain('does not include integrations');
    const hook = await t.api('POST', '/api/integrations/webhooks', {
      url: 'https://hooks.example.com/in',
      events: ['contact.created'],
    });
    expect(hook.statusCode).toBe(402);

    const invite = await t.api('POST', '/api/organisation/invitations', {
      email: uniqueEmail('mate'),
      role: 'analyst',
    });
    expect(invite.statusCode).toBe(402);
    expect(errorOf(invite).error.details).toMatchObject({ limit: 'users', allowed: 1 });
  });

  it('counts API keys and webhook endpoints together as integrations', async () => {
    const t = await tenant(ctx);
    await onPlan(t, { integrations: 2 });
    const key = (n: string) =>
      t.api('POST', '/api/integrations/api-keys', { name: n, scopes: ['contacts:read'] });
    expect((await key('A')).statusCode).toBe(201);
    const hook = await t.api('POST', '/api/integrations/webhooks', {
      url: 'https://hooks.example.com/in',
      events: ['contact.created'],
    });
    expect(hook.statusCode, hook.body).toBe(201);
    expect((await key('B')).statusCode).toBe(402);
  });

  it('stops new contacts at the limit from the app, the API, forms and imports', async () => {
    const t = await tenant(ctx);
    await onPlan(t, { contacts: 3 });
    const news = await created(t, '/api/audiences', { name: 'News', doubleOptIn: false });
    for (const n of [1, 2]) await contact(t, `c${n}@example.com`, []);
    // Imports take what fits and report the rest.
    const csv = ['Email', 'i1@example.com', 'i2@example.com', 'c1@example.com'].join('\n');
    const up = await ctx.app.inject({
      method: 'POST',
      url: '/api/imports?fileName=c.csv',
      headers: { origin: ORIGIN, 'content-type': 'text/csv' },
      cookies: { [COOKIE]: t.cookie },
      payload: csv,
    });
    expect(up.statusCode, up.body).toBe(201);
    const importId = up.json<{ id: string }>().id;
    const started = await t.api('POST', `/api/imports/${importId}/start`, {
      columns: ['email'],
      updateExisting: false,
    });
    expect(started.statusCode, started.body).toBe(200);
    for (;;) {
      const jobs = await ctx.jobs.fetch<{ organisationId: string; importId: string }>(
        QUEUES.contactImport.name,
        { batchSize: 10 },
      );
      if (jobs.length === 0) break;
      for (const job of jobs) {
        await processContactImport(ctx.database.db, job.data);
        await ctx.jobs.complete(QUEUES.contactImport.name, job.id);
      }
    }
    const imp = (await t.api('GET', `/api/imports/${importId}`)).json<{
      counts: { created: number; failed: number; unchanged: number };
    }>();
    expect(imp.counts).toMatchObject({ created: 1, failed: 1, unchanged: 1 });
    const { rows: failedRows } = await ctx.owner.query<{ error: string }>(
      `select error from contact_import_rows where import_id = $1 and outcome = 'failed'`,
      [importId],
    );
    expect(failedRows[0]!.error).toMatch(/plan's limit of 3 contacts/);

    // The app.
    const app = await t.api('POST', '/api/contacts', {
      email: 'late@example.com',
      subscriptions: [],
    });
    expect(app.statusCode).toBe(402);
    expect(errorOf(app).error.details).toMatchObject({ limit: 'contacts', allowed: 3 });
    // Existing contacts can still be edited.
    const first = (
      await ctx.owner.query<{ id: string }>(
        `select id from contacts where organisation_id = $1 limit 1`,
        [t.orgId],
      )
    ).rows[0]!;
    expect(
      (await t.api('PATCH', `/api/contacts/${first.id}`, { firstName: 'Still' })).statusCode,
    ).toBe(200);

    // The public API.
    const key = (
      await t.api('POST', '/api/integrations/api-keys', { name: 'K', scopes: ['contacts:write'] })
    ).json<ApiKeyCreated>().key;
    const v1 = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/contacts',
      headers: { authorization: `Bearer ${key}` },
      payload: { email: 'api@example.com' },
    });
    expect(v1.statusCode).toBe(402);
    expect(errorOf(v1).error.code).toBe('PLAN_LIMIT');

    // A form tells the visitor nothing about the plan.
    const template = FORM_TEMPLATES.find((x) => x.key === 'newsletter')!;
    const formId = await created(t, '/api/forms', {
      name: 'Sign-up',
      audienceId: news,
      tagIds: [],
      ...template.build(),
    });
    const pub = await t.api('POST', `/api/forms/${formId}/publish`);
    expect(pub.statusCode, pub.body).toBe(200);
    const publicId = pub.json<{ publicId: string }>().publicId;
    const submitAs = (email: string) =>
      ctx.app.inject({
        method: 'POST',
        url: `/api/f/${publicId}`,
        remoteAddress: '198.51.100.7',
        payload: {
          mlr_token: signFormToken(ctx.app.config.UNSUBSCRIBE_SECRET, publicId, Date.now() - 5000),
          email,
        },
      });
    // The same answer for a new address as for one already on the list, so
    // a full form never tells anyone who is a contact.
    const known = (
      await ctx.owner.query<{ email: string }>(
        `select email from contacts where organisation_id = $1 limit 1`,
        [t.orgId],
      )
    ).rows[0]!.email;
    const forKnown = await submitAs(known);
    const forNew = await submitAs('visitor@example.com');
    expect(forNew.statusCode, forNew.body).toBe(200);
    expect(forNew.body).toBe(forKnown.body);
    expect(forNew.body).not.toMatch(/plan/i);

    const { rows } = await ctx.owner.query<{ n: number }>(
      `select count(*)::int as n from contacts where organisation_id = $1`,
      [t.orgId],
    );
    expect(rows[0]!.n).toBe(3);
  });

  it('makes a second check wait for the first one’s transaction', async () => {
    const t = await tenant(ctx);
    await onPlan(t, { contacts: 1 });
    const tenantCtx = { organisationId: t.orgId, userId: null };
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let firstHasLock!: () => void;
    const locked = new Promise<void>((r) => (firstHasLock = r));
    const first = withTenant(ctx.database.db, tenantCtx, async (tx) => {
      const room = await reserveContacts(tx, t.orgId, 1);
      expect(room.allowed).toBe(1);
      await tx.execute(
        sql`insert into contacts (organisation_id, email) values (${t.orgId}, 'first@example.com')`,
      );
      firstHasLock();
      await held;
    });
    await locked;
    const second = withTenant(ctx.database.db, tenantCtx, (tx) => reserveContacts(tx, t.orgId, 1));
    // Still waiting for the first transaction's lock.
    const early = await Promise.race([
      second.then(() => 'done'),
      new Promise((r) => setTimeout(() => r('waiting'), 300)),
    ]);
    expect(early).toBe('waiting');
    release();
    await first;
    expect((await second).allowed).toBe(0);
  });

  it('never lets parallel creates overshoot the contact limit', async () => {
    const t = await tenant(ctx);
    await onPlan(t, { contacts: 5 });
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        t.api('POST', '/api/contacts', { email: `p${i}@example.com`, subscriptions: [] }),
      ),
    );
    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(5);
    expect(results.filter((r) => r.statusCode === 402)).toHaveLength(5);
  });

  it('counts pending invitations when inviting, and members when accepting', async () => {
    const t = await tenant(ctx);
    await ctx.owner.query('update users set email_verified_at = now() where id = $1', [t.userId]);
    const plan = await onPlan(t, { users: 2 });
    const email = uniqueEmail('mate');
    expect(
      (await t.api('POST', '/api/organisation/invitations', { email, role: 'analyst' })).statusCode,
    ).toBe(201);
    const again = await t.api('POST', '/api/organisation/invitations', {
      email: uniqueEmail('other'),
      role: 'analyst',
    });
    expect(again.statusCode).toBe(402);
    // The plan shrank meanwhile: accepting would go over it.
    await setLimits(plan, { users: 1 });
    const mailer = new MemoryMailer();
    await deliverQueuedEmails(ctx, mailer);
    const accept = await ctx.app.inject({
      method: 'POST',
      url: '/api/invitations/accept-new',
      headers: { origin: ORIGIN },
      payload: {
        token: mailer.token(email, '/invite'),
        name: 'Mate',
        password: 'a-long-enough-passphrase',
      },
    });
    expect(accept.statusCode).toBe(402);
    const { rows } = await ctx.owner.query<{ n: number }>(
      `select count(*)::int as n from memberships where organisation_id = $1`,
      [t.orgId],
    );
    expect(rows[0]!.n).toBe(1);
  });

  it('needs room again to renew an expired invitation', async () => {
    const t = await tenant(ctx);
    await ctx.owner.query('update users set email_verified_at = now() where id = $1', [t.userId]);
    await onPlan(t, { users: 2 });
    const first = await t.api('POST', '/api/organisation/invitations', {
      email: uniqueEmail('first'),
      role: 'analyst',
    });
    expect(first.statusCode, first.body).toBe(201);
    const firstId = first.json<{ id: string }>().id;
    // It expires, so it no longer counts, and another is sent in its place.
    await ctx.owner.query(
      `update invitations set expires_at = now() - interval '1 minute',
         updated_at = now() - interval '1 hour', last_sent_at = now() - interval '1 hour'
       where id = $1`,
      [firstId],
    );
    expect(
      (
        await t.api('POST', '/api/organisation/invitations', {
          email: uniqueEmail('second'),
          role: 'analyst',
        })
      ).statusCode,
    ).toBe(201);
    const resend = await t.api('POST', `/api/organisation/invitations/${firstId}/resend`);
    expect(resend.statusCode, resend.body).toBe(402);
    expect(errorOf(resend).error.code).toBe('PLAN_LIMIT');
  });

  it('counts API requests a month and refuses past the limit', async () => {
    const t = await tenant(ctx);
    await onPlan(t, { monthlyApiRequests: 3 });
    const key = (
      await t.api('POST', '/api/integrations/api-keys', { name: 'K', scopes: ['contacts:read'] })
    ).json<ApiKeyCreated>().key;
    const call = () =>
      ctx.app.inject({
        method: 'GET',
        url: '/api/v1/contacts',
        headers: { authorization: `Bearer ${key}` },
      });
    for (let i = 0; i < 3; i += 1) expect((await call()).statusCode).toBe(200);
    const over = await call();
    expect(over.statusCode).toBe(429);
    expect(errorOf(over).error).toMatchObject({
      code: 'PLAN_LIMIT',
      details: { limit: 'monthlyApiRequests', allowed: 3 },
    });
    expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);
    await call();
    const usage = await ctx.owner.query<{ requests: number }>(
      `select requests from organisation_api_usage where organisation_id = $1`,
      [t.orgId],
    );
    expect(usage.rows[0]!.requests).toBe(3);
    // One refusal logged, not one per request.
    const logs = await ctx.owner.query<{ n: number }>(
      `select count(*)::int as n from api_request_logs where organisation_id = $1 and status = 429`,
      [t.orgId],
    );
    expect(logs.rows[0]!.n).toBe(1);
  });
});

describe('monthly emails', () => {
  function deliveryDeps(): DeliveryDeps & { provider: ReturnType<typeof createMemoryProvider> } {
    const provider = createMemoryProvider((m, i) => ({ ok: true, messageId: `msg-${i}-${m.to}` }));
    return {
      db: ctx.database.db,
      provider,
      renderer: ctx.app.renderer,
      limiter: { take: async () => {} },
      appOrigin: ORIGIN,
      unsubscribeSecret: ctx.app.config.UNSUBSCRIBE_SECRET,
      settings: { concurrency: 1, batchSize: 50 },
      domainPolicy: 'require',
      secretBox: testSecretBox,
      enqueue: async () => {},
    };
  }

  async function dispatch(campaignId: string) {
    const jobs = await ctx.owner.query<{ data: CampaignDispatchJob }>(
      `select data from pgboss.job where name = $1 and data->>'campaignId' = $2`,
      [QUEUES.campaignDispatch.name, campaignId],
    );
    return handleCampaignDispatch(ctx.database.db, jobs.rows[0]!.data, async (tx, job) => {
      await ctx.jobs.send(QUEUES.campaignDelivery.name, job, {
        singletonKey: job.campaignId,
        db: transactionExecutor(tx),
      });
    });
  }

  it('checks the month’s emails before sending, pauses at the limit and resumes with room', async () => {
    const t = await tenant(ctx);
    const plan = await onPlan(t, { monthlyEmails: 1 });
    const s = await seeded(t); // two recipients: ann and eve
    const id = await readyCampaign(t, s);
    const check = (await t.api('GET', `/api/campaigns/${id}/check`)).json<CampaignCheck>();
    expect(check.ready).toBe(false);
    expect(check.issues.find((i) => i.code === 'PLAN_EMAILS_OVER')).toMatchObject({
      severity: 'error',
      field: 'plan',
    });

    // Room when scheduled; another campaign used some before it went out.
    await setLimits(plan, { monthlyEmails: 3 });
    const res = await t.api('POST', `/api/campaigns/${id}/schedule`, {
      sendAt: 'now',
      confirmRecipients: 2,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect((await dispatch(id)).status).toBe('queued');
    await ctx.owner.query(
      `insert into organisation_usage (organisation_id, period, emails_sent)
       values ($1, date_trunc('month', now() at time zone 'utc')::date, 2)
       on conflict (organisation_id, period) do update set emails_sent = 2`,
      [t.orgId],
    );
    const deps = deliveryDeps();
    // One email fits: it goes, then delivery pauses itself.
    const first = await handleCampaignDelivery(deps, { organisationId: t.orgId, campaignId: id });
    expect(first).toMatchObject({ status: 'paused', reason: 'plan_limit', sent: 1 });
    expect(deps.provider.sent).toHaveLength(1);
    const { rows } = await ctx.owner.query<{
      status: string;
      pause_cause: string;
      pause_reason: string;
    }>(`select status, pause_cause, pause_reason from campaigns where id = $1`, [id]);
    expect(rows[0]).toMatchObject({ status: 'paused', pause_cause: 'plan_limit' });
    expect(rows[0]!.pause_reason).toMatch(/emails for this month are used up/);
    const usage = await ctx.owner.query<{ emails_sent: number; notify: string[] }>(
      `select emails_sent, notify from organisation_usage where organisation_id = $1`,
      [t.orgId],
    );
    expect(usage.rows[0]).toMatchObject({ emails_sent: 3, notify: ['monthlyEmails:100'] });

    // Still full: the tick leaves it. More room: the tick resumes it.
    const tick1 = await handleBillingTick(billingDeps(), ctx.database.db);
    expect(tick1.resumed).toBe(0);
    expect(tick1.notices).toBe(1);
    await setLimits(plan, { monthlyEmails: 10 });
    const tick2 = await handleBillingTick(billingDeps(), ctx.database.db);
    expect(tick2.resumed).toBe(1);
    const queued = await ctx.owner.query(
      `select 1 from pgboss.job where name = $1 and singleton_key = $2 and state = 'created'`,
      [QUEUES.campaignDelivery.name, id],
    );
    expect(queued.rows).toHaveLength(1);
    await handleCampaignDelivery(deps, { organisationId: t.orgId, campaignId: id });
    expect(deps.provider.sent).toHaveLength(2);
    const after = await ctx.owner.query<{ emails_sent: number }>(
      `select emails_sent from organisation_usage where organisation_id = $1`,
      [t.orgId],
    );
    expect(after.rows[0]!.emails_sent).toBe(4);
  });

  it('checks paused campaigns still over the limit last, so none keeps others waiting', async () => {
    const t = await tenant(ctx);
    await onPlan(t, { monthlyEmails: 0 });
    const s = await seeded(t);
    const ids = [await readyCampaign(t, s), await readyCampaign(t, s)];
    await ctx.owner.query(
      `update campaigns set status = 'paused', pause_cause = 'plan_limit', paused_at = now()
       where id = any($1)`,
      [ids],
    );
    const next = async () =>
      (
        await ctx.owner.query<{ campaign_id: string }>(
          `select campaign_id from app_plan_paused_campaigns(1)`,
        )
      ).rows[0]!.campaign_id;
    // No room: the tick leaves them paused and notes when it looked.
    expect((await handleBillingTick(billingDeps(), ctx.database.db)).resumed).toBe(0);
    const checked = await ctx.owner.query<{ plan_checked_at: Date | null }>(
      `select plan_checked_at from campaigns where id = any($1)`,
      [ids],
    );
    expect(checked.rows.every((r) => r.plan_checked_at !== null)).toBe(true);
    // The one looked at most recently goes to the back.
    const first = await next();
    await ctx.owner.query(
      `update campaigns set plan_checked_at = now() + interval '1 minute' where id = $1`,
      [first],
    );
    expect(await next()).not.toBe(first);
  });

  it('fails a scheduled campaign that no longer fits in the month', async () => {
    const t = await tenant(ctx);
    const plan = await onPlan(t, { monthlyEmails: 5 });
    const s = await seeded(t);
    const id = await readyCampaign(t, s);
    const res = await t.api('POST', `/api/campaigns/${id}/schedule`, {
      sendAt: 'now',
      confirmRecipients: 2,
    });
    expect(res.statusCode, res.body).toBe(200);
    await setLimits(plan, { monthlyEmails: 1 });
    const outcome = await dispatch(id);
    expect(outcome).toMatchObject({ status: 'failed' });
    const { rows } = await ctx.owner.query<{ n: number }>(
      `select count(*)::int as n from campaign_recipients where campaign_id = $1`,
      [id],
    );
    expect(rows[0]!.n).toBe(0);
  });
});

describe('checkout', () => {
  it('subscribes with the fake payment page, issues a VAT invoice and emails a receipt', async () => {
    const t = await freeTenant();
    const reference = await pay(t, 'starter');
    expect(await complete(t, reference)).toEqual({ status: 'completed', planKey: 'starter' });
    // Coming back twice (or the webhook as well) changes nothing more.
    expect(await complete(t, reference)).toEqual({ status: 'completed', planKey: 'starter' });

    const o = await overview(t);
    expect(o.plan.key).toBe('starter');
    expect(o.status).toBe('active');
    const end = new Date(o.currentPeriodEnd!).getTime();
    expect(end - Date.now()).toBeGreaterThan(27 * 86_400_000);

    const invoices = (await t.api('GET', '/api/billing/invoices')).json<InvoiceSummary[]>();
    expect(invoices).toHaveLength(1);
    expect(invoices[0]).toMatchObject({
      planKey: 'starter',
      totalMinor: 24900,
      vatMinor: 3248,
      currency: 'ZAR',
      status: 'paid',
    });
    expect(invoices[0]!.number).toMatch(/^MLR-\d{6}$/);
    const detail = (
      await t.api('GET', `/api/billing/invoices/${invoices[0]!.id}`)
    ).json<InvoiceDetail>();
    expect(detail).toMatchObject({
      netMinor: 21652,
      vatRate: 0.15,
      reference,
      seller: { name: 'Mailora' },
      buyer: { name: 'Free plan Fiona' },
    });

    const mailer = new MemoryMailer();
    await deliverQueuedEmails(ctx, mailer);
    const receipt = mailer.to(t.email).find((m) => m.subject.startsWith('Payment received'))!;
    expect(receipt.subject).toBe(`Payment received: ${invoices[0]!.number}`);
    expect(receipt.text).toContain('R');
    expect(receipt.text).toContain(`/app/settings/billing/invoices/${invoices[0]!.id}`);

    const audit = await ctx.owner.query<{ metadata: Record<string, unknown> }>(
      `select metadata from audit_logs where organisation_id = $1 and action = 'billing.plan_changed'`,
      [t.orgId],
    );
    expect(audit.rows[0]!.metadata).toMatchObject({ from: 'free', to: 'starter', via: 'checkout' });
  });

  it('applies nothing for a declined, altered or foreign payment', async () => {
    const t = await freeTenant();
    const declined = await pay(t, 'starter', 'failed');
    expect(await complete(t, declined)).toEqual({ status: 'failed' });

    // Paid less than the plan costs.
    const altered = await pay(t, 'starter');
    const tx = fake.transactions.get(altered)!;
    fake.transactions.set(altered, { ...tx, amountMinor: 100 });
    expect(await complete(t, altered)).toEqual({ status: 'failed' });

    // Another organisation's member cannot finish (or learn about) this checkout.
    const other = await freeTenant('Gus');
    const mine = await pay(t, 'starter');
    expect(await complete(other, mine)).toEqual({ status: 'unknown' });
    const peek = await other.api('GET', `/api/billing/fake/${mine}`);
    expect(peek.statusCode).toBe(404);

    expect((await overview(t)).plan.key).toBe('free');
    expect(await subscription(t.orgId)).toBeNull();
    expect((await overview(other)).plan.key).toBe('free');
    // The still-pending one completes normally afterwards.
    expect(await complete(t, mine)).toEqual({ status: 'completed', planKey: 'starter' });
  });

  it('treats a declined or abandoned attempt as not final, and applies a late payment', async () => {
    const t = await freeTenant();
    const { reference } = (
      await t.api('POST', '/api/billing/checkout', { planKey: 'starter' })
    ).json<{ reference: string }>();
    fake.settle(reference, 'abandoned');
    expect((await complete(t, reference)).status).toBe('pending');
    fake.settle(reference, 'failed', true);
    expect((await complete(t, reference)).status).toBe('failed');
    // Anything but an explicit success is never applied.
    const t0 = fake.transactions.get(reference)!;
    fake.transactions.set(reference, { ...t0, status: 'reversed' as never });
    expect((await complete(t, reference)).status).not.toBe('completed');
    fake.transactions.set(reference, t0);
    // The customer tries again on the same reference and pays.
    fake.settle(reference, 'success', true);
    expect(await complete(t, reference)).toEqual({ status: 'completed', planKey: 'starter' });

    // A checkout left unpaid expires, and is still applied if paid later.
    const other = await freeTenant('Gus');
    const late = (await other.api('POST', '/api/billing/checkout', { planKey: 'starter' })).json<{
      reference: string;
    }>().reference;
    await ctx.owner.query(
      `update billing_checkouts set created_at = now() - interval '3 days' where reference = $1`,
      [late],
    );
    expect((await handleBillingTick(billingDeps(), ctx.database.db)).expired).toBe(1);
    fake.settle(late, 'success');
    expect((await complete(other, late)).status).toBe('completed');
  });

  it('refuses plans that cannot be bought, a plan already held, and unverified owners', async () => {
    const t = await freeTenant();
    const enterprise = await t.api('POST', '/api/billing/checkout', { planKey: 'enterprise' });
    expect(errorOf(enterprise).error.code).toBe('PLAN_NOT_AVAILABLE');
    expect((await t.api('POST', '/api/billing/checkout', { planKey: 'free' })).statusCode).toBe(
      400,
    );
    await complete(t, await pay(t, 'professional'));
    const same = await t.api('POST', '/api/billing/checkout', { planKey: 'professional' });
    expect(errorOf(same).error.code).toBe('ALREADY_ON_PLAN');
    const cheaper = await t.api('POST', '/api/billing/checkout', { planKey: 'starter' });
    expect(errorOf(cheaper).error.code).toBe('USE_CHANGE_PLAN');

    const u = await register(ctx.app, { organisationName: 'Free plan Unverified' });
    const res = await as(ctx.app, u.cookie)('POST', '/api/billing/checkout', {
      planKey: 'starter',
    });
    expect(res.statusCode).toBe(403);
  });

  it('says so, and charges nothing, when the provider cannot be reached', async () => {
    const t = await freeTenant();
    const { BillingProviderError } = await import('../src/modules/billing/provider.js');
    fake.failNext = new BillingProviderError('down', null, true);
    const res = await t.api('POST', '/api/billing/checkout', { planKey: 'starter' });
    expect(res.statusCode).toBe(502);
    expect(errorOf(res).error.code).toBe('PAYMENT_PROVIDER_ERROR');
    const { rows } = await ctx.owner.query<{ status: string }>(
      `select status from billing_checkouts where organisation_id = $1`,
      [t.orgId],
    );
    expect(rows.map((r) => r.status)).toEqual(['failed']);
  });
});

describe('changing plans', () => {
  async function subscribed(planKey: string) {
    const t = await freeTenant();
    await complete(t, await pay(t, planKey));
    const sub = await subscription(t.orgId);
    expect(sub?.provider_subscription_code).toMatch(/^SUB_fake_/);
    return { t, code: sub!.provider_subscription_code! };
  }

  it('upgrades at once and stops the old subscription renewing', async () => {
    const { t, code } = await subscribed('starter');
    await complete(t, await pay(t, 'professional'));
    expect((await overview(t)).plan.key).toBe('professional');
    expect(fake.calls).toContainEqual({
      op: 'disableSubscription',
      arg: expect.objectContaining({ code }),
    });
    expect(fake.subscriptions.get(code)!.status).toBe('non-renewing');
    expect((await subscription(t.orgId))!.provider_subscription_code).not.toBe(code);
  });

  it('downgrades at the end of the paid month on the saved card', async () => {
    const { t, code } = await subscribed('professional');
    const res = await t.api('POST', '/api/billing/change-plan', { planKey: 'starter' });
    expect(res.statusCode, res.body).toBe(204);
    const o = await overview(t);
    expect(o.plan.key).toBe('professional');
    expect(o.pendingPlanKey).toBe('starter');
    const createCall = fake.calls.find((c) => c.op === 'createSubscription')!.arg as {
      planCode: string;
      startDate: string;
      authorizationCode: string;
    };
    expect(createCall.planCode).toBe('PLN_fake_starter');
    expect(createCall.startDate).toBe(o.currentPeriodEnd);
    expect(createCall.authorizationCode).toMatch(/^AUTH_fake_/);
    expect(fake.subscriptions.get(code)!.status).toBe('non-renewing');
    // Upgrades are paid, not scheduled.
    const up = await t.api('POST', '/api/billing/change-plan', { planKey: 'business' });
    expect(errorOf(up).error.code).toBe('USE_CHECKOUT');

    await ctx.owner.query(
      `update organisation_subscriptions set current_period_end = now() - interval '1 minute'
       where organisation_id = $1`,
      [t.orgId],
    );
    const tick = await handleBillingTick(billingDeps(), ctx.database.db);
    expect(tick.synced).toBe(1);
    const after = await overview(t);
    expect(after.plan.key).toBe('starter');
    expect(after.pendingPlanKey).toBeNull();
    const mailer = new MemoryMailer();
    await deliverQueuedEmails(ctx, mailer);
    expect(mailer.to(t.email).map((m) => m.subject)).toEqual(
      expect.arrayContaining([
        'Plan change scheduled · Free plan Fiona',
        'Plan changed · Free plan Fiona',
      ]),
    );
  });

  it('cancels at the end of the period, can be undone, then falls back to Free', async () => {
    const { t, code } = await subscribed('starter');
    expect((await t.api('POST', '/api/billing/cancel')).statusCode).toBe(204);
    let o = await overview(t);
    expect(o).toMatchObject({ status: 'non_renewing', plan: { key: 'starter' } });
    expect((await t.api('POST', '/api/billing/resume')).statusCode).toBe(204);
    expect(fake.subscriptions.get(code)!.status).toBe('active');
    expect((await overview(t)).status).toBe('active');
    // Choosing Free is cancelling.
    expect((await t.api('POST', '/api/billing/change-plan', { planKey: 'free' })).statusCode).toBe(
      204,
    );
    expect((await overview(t)).status).toBe('non_renewing');
    const twice = await t.api('POST', '/api/billing/cancel');
    expect(errorOf(twice).error.code).toBe('NO_ACTIVE_SUBSCRIPTION');

    await ctx.owner.query(
      `update organisation_subscriptions set current_period_end = now() - interval '1 minute'
       where organisation_id = $1`,
      [t.orgId],
    );
    // Free limits apply at once, before the tick catches up.
    expect((await overview(t)).plan.key).toBe('free');
    expect((await t.api('POST', '/api/billing/resume')).statusCode).toBe(409);
    await handleBillingTick(billingDeps(), ctx.database.db);
    o = await overview(t);
    expect(o).toMatchObject({ status: 'cancelled', plan: { key: 'free' } });
    const mailer = new MemoryMailer();
    await deliverQueuedEmails(ctx, mailer);
    expect(mailer.to(t.email).map((m) => m.subject)).toContain(
      'Now on the Free plan · Free plan Fiona',
    );
  });

  it('leaves nothing renewing when a downgrade fails part-way, and allows one change at a time', async () => {
    const { t, code } = await subscribed('professional');
    // The new subscription is made, but stopping the current one fails.
    fake.failOp = {
      op: 'disableSubscription',
      error: new BillingProviderError('down', 503, true),
    };
    const res = await t.api('POST', '/api/billing/change-plan', { planKey: 'starter' });
    expect(res.statusCode, res.body).toBe(502);
    const created = [...fake.subscriptions.values()].filter(
      (s) => s.planCode === 'PLN_fake_starter',
    );
    expect(created).toHaveLength(1);
    expect(created[0]!.status).toBe('non-renewing'); // undone
    expect(fake.subscriptions.get(code)!.status).toBe('active');
    expect((await subscription(t.orgId))!.pending_plan_key).toBeNull();

    // A retry works and leaves exactly one starter subscription renewing.
    expect(
      (await t.api('POST', '/api/billing/change-plan', { planKey: 'starter' })).statusCode,
    ).toBe(204);
    const renewing = [...fake.subscriptions.values()].filter((s) => s.status === 'active');
    expect(renewing.map((s) => s.planCode)).toEqual(['PLN_fake_starter']);

    // Another change while one is in progress waits.
    await ctx.owner.query(
      `update organisation_subscriptions set change_started_at = now() where organisation_id = $1`,
      [t.orgId],
    );
    const busy = await t.api('POST', '/api/billing/cancel');
    expect(errorOf(busy).error.code).toBe('CHANGE_IN_PROGRESS');
  });

  it('keeps a scheduled downgrade active when the provider reports the old plan stopping', async () => {
    const { t, code } = await subscribed('professional');
    expect(
      (await t.api('POST', '/api/billing/change-plan', { planKey: 'starter' })).statusCode,
    ).toBe(204);
    const pending = (await subscription(t.orgId))!;
    await webhook({
      event: 'subscription.not_renew',
      data: { subscription_code: code, customer: { customer_code: 'x' } },
    });
    await processEvents();
    const after = await overview(t);
    expect(after.status).toBe('active');
    expect(after.pendingPlanKey).toBe('starter');
    // "Keep my plan" is not offered; cancelling stops the scheduled plan too.
    expect((await t.api('POST', '/api/billing/resume')).statusCode).toBe(409);
    expect((await t.api('POST', '/api/billing/cancel')).statusCode).toBe(204);
    const codes = await ctx.owner.query<{ pending_subscription_code: string | null }>(
      `select pending_subscription_code from organisation_subscriptions where organisation_id = $1`,
      [t.orgId],
    );
    expect(codes.rows[0]!.pending_subscription_code).toBeNull();
    const starter = [...fake.subscriptions.values()].find(
      (s) => s.planCode === 'PLN_fake_starter',
    )!;
    expect(starter.status).toBe('non-renewing');
    expect(pending.pending_plan_key).toBe('starter');
  });

  it('drops a scheduled downgrade when a cancellation is undone', async () => {
    const { t, code } = await subscribed('professional');
    expect(
      (await t.api('POST', '/api/billing/change-plan', { planKey: 'starter' })).statusCode,
    ).toBe(204);
    // An older state: cancelled while a downgrade was scheduled.
    await ctx.owner.query(
      `update organisation_subscriptions set status = 'non_renewing' where organisation_id = $1`,
      [t.orgId],
    );
    expect((await t.api('POST', '/api/billing/resume')).statusCode).toBe(204);
    const starter = [...fake.subscriptions.values()].find(
      (s) => s.planCode === 'PLN_fake_starter',
    )!;
    expect(starter.status).toBe('non-renewing');
    expect(fake.subscriptions.get(code)!.status).toBe('active');
    expect((await overview(t)).pendingPlanKey).toBeNull();
  });

  it('applies nothing for a cheaper checkout paid after a dearer one, and stops its subscription', async () => {
    const t = await freeTenant();
    const start = async (planKey: string) =>
      (await t.api('POST', '/api/billing/checkout', { planKey })).json<{ reference: string }>()
        .reference;
    const cheap = await start('starter');
    const dear = await start('business');
    expect(
      (await t.api('POST', `/api/billing/fake/${dear}`, { outcome: 'success' })).statusCode,
    ).toBe(204);
    expect((await complete(t, dear)).status).toBe('completed');
    expect(
      (await t.api('POST', `/api/billing/fake/${cheap}`, { outcome: 'success' })).statusCode,
    ).toBe(204);
    expect((await complete(t, cheap)).status).toBe('failed');
    expect((await overview(t)).plan.key).toBe('business');
    const stray = [...fake.subscriptions.values()].find((s) => s.planCode === 'PLN_fake_starter')!;
    expect(stray.status).toBe('non-renewing');
    const { rows } = await ctx.owner.query<{ failure_reason: string }>(
      `select failure_reason from billing_checkouts where reference = $1`,
      [cheap],
    );
    expect(rows[0]!.failure_reason).toBe('superseded');
  });

  it('opens the provider’s card page for the current subscription', async () => {
    const { t } = await subscribed('starter');
    const res = await t.api('POST', '/api/billing/card-link');
    expect(res.statusCode).toBe(200);
    expect(res.json<{ url: string }>().url).toContain('/app/settings/billing');
    const none = await freeTenant('Hal');
    expect((await none.api('POST', '/api/billing/card-link')).statusCode).toBe(409);
  });
});

describe('provider webhooks', () => {
  async function subscribed() {
    const t = await freeTenant();
    await complete(t, await pay(t, 'starter'));
    const sub = fake.subscriptions.get((await subscription(t.orgId))!.provider_subscription_code!)!;
    return { t, sub };
  }

  it('refuses a bad signature and stores a redelivered event once', async () => {
    const { sub } = await subscribed();
    const payload = {
      event: 'subscription.not_renew',
      data: { subscription_code: sub.code, customer: { customer_code: sub.customerCode } },
    };
    expect((await webhook(payload, 'ab'.repeat(64))).statusCode).toBe(401);
    expect((await webhook(payload, sign(JSON.stringify(payload), 'wrong'))).statusCode).toBe(401);
    expect((await webhook(payload)).statusCode).toBe(200);
    expect((await webhook(payload)).statusCode).toBe(200);
    const { rows } = await ctx.owner.query<{ n: number }>(
      `select count(*)::int as n from billing_events`,
    );
    expect(rows[0]!.n).toBe(1);
    const jobs = await ctx.owner.query(`select 1 from pgboss.job where name = $1`, [
      QUEUES.billingEvent.name,
    ]);
    expect(jobs.rows).toHaveLength(1);
  });

  it('keeps the plan through a grace period after a failed renewal, then falls back', async () => {
    const { t, sub } = await subscribed();
    // What the provider says, not what the webhook says, decides.
    fake.subscriptions.set(sub.code, { ...sub, status: 'attention' });
    const res = await webhook({
      event: 'invoice.payment_failed',
      data: {
        subscription: { subscription_code: sub.code },
        customer: { customer_code: sub.customerCode },
      },
    });
    expect(res.statusCode).toBe(200);
    expect(await processEvents()).toEqual([{ status: 'done' }]);
    const row = await subscription(t.orgId);
    expect(row!.status).toBe('past_due');
    const grace = row!.grace_until!.getTime() - Date.now();
    expect(grace).toBeGreaterThan(6.9 * 86_400_000);
    expect((await overview(t)).plan.key).toBe('starter');
    const mailer = new MemoryMailer();
    await deliverQueuedEmails(ctx, mailer);
    // The receipt from the first payment may arrive in the same run, in either order.
    expect(mailer.to(t.email).map((m) => m.subject)).toContain('Payment failed · Free plan Fiona');

    await ctx.owner.query(
      `update organisation_subscriptions set grace_until = now() - interval '1 minute'
       where organisation_id = $1`,
      [t.orgId],
    );
    expect((await overview(t)).plan.key).toBe('free');
    await handleBillingTick(billingDeps(), ctx.database.db);
    expect((await subscription(t.orgId))!.status).toBe('cancelled');
  });

  it('invoices a renewal charge and moves the period on', async () => {
    const { t, sub } = await subscribed();
    const next = new Date(Date.now() + 60 * 86_400_000).toISOString();
    fake.subscriptions.set(sub.code, { ...sub, nextPaymentDate: next });
    fake.transactions.set('renewal-1', {
      reference: 'renewal-1',
      status: 'success',
      amountMinor: 24900,
      currency: 'ZAR',
      paidAt: new Date().toISOString(),
      customerCode: sub.customerCode,
      customerEmail: t.email,
      authorizationCode: null,
      planCode: 'PLN_fake_starter',
      metadata: {},
    });
    const payload = {
      event: 'charge.success',
      data: { reference: 'renewal-1', customer: { customer_code: sub.customerCode } },
    };
    await webhook(payload);
    await processEvents();
    const invoices = (await t.api('GET', '/api/billing/invoices')).json<InvoiceSummary[]>();
    expect(invoices).toHaveLength(2);
    expect((await overview(t)).currentPeriodEnd).toBe(next);
  });

  it('does not act on the body alone: a forged success for an unpaid checkout changes nothing', async () => {
    const t = await freeTenant();
    const start = await t.api('POST', '/api/billing/checkout', { planKey: 'business' });
    const { reference } = start.json<{ reference: string }>();
    await webhook({
      event: 'charge.success',
      data: { reference, amount: 179900, status: 'success', customer: { customer_code: 'CUS_x' } },
    });
    await processEvents();
    expect((await overview(t)).plan.key).toBe('free');
    const { rows } = await ctx.owner.query<{ status: string }>(
      `select status from billing_checkouts where reference = $1`,
      [reference],
    );
    expect(rows[0]!.status).toBe('pending');
  });

  it('finds the subscription when it is created after the checkout, whichever arrives first', async () => {
    // Paystack makes the subscription a moment after the charge (†).
    fake.holdSubscriptions = true;
    const t = await freeTenant();
    await complete(t, await pay(t, 'starter'));
    expect((await subscription(t.orgId))!.provider_subscription_code).toBeNull();
    // Cancelling now would not reach the provider: refused until it is known.
    const early = await t.api('POST', '/api/billing/cancel');
    expect(errorOf(early).error.code).toBe('BILLING_NOT_READY');
    const [sub] = fake.releaseSubscriptions();
    // Another customer's, and one on another plan, are never taken, even
    // listed first and made earlier.
    const earlier = new Date(Date.now() - 60_000).toISOString();
    const decoys = [
      { ...sub!, code: 'SUB_someone_else', customerCode: 'CUS_other', createdAt: earlier },
      { ...sub!, code: 'SUB_wrong_plan', planCode: 'PLN_fake_business', createdAt: earlier },
    ];
    const listed = fake.customerSubscriptions.bind(fake);
    fake.customerSubscriptions = async (code: string) => [...decoys, ...(await listed(code))];
    try {
      // The tick looks it up, with no webhook at all.
      await handleBillingTick(billingDeps(), ctx.database.db);
    } finally {
      fake.customerSubscriptions = listed;
    }
    expect((await subscription(t.orgId))!.provider_subscription_code).toBe(sub!.code);
    expect((await t.api('POST', '/api/billing/cancel')).statusCode).toBe(204);
    expect(fake.subscriptions.get(sub!.code)!.status).toBe('non-renewing');
  });

  it('keeps a webhook that arrives before its checkout and applies it later', async () => {
    fake.holdSubscriptions = true;
    const t = await freeTenant();
    const reference = await pay(t, 'starter');
    const [sub] = fake.releaseSubscriptions();
    await webhook({
      event: 'subscription.create',
      data: { subscription_code: sub!.code, customer: { customer_code: sub!.customerCode } },
    });
    expect(await processEvents()).toEqual([
      { status: 'deferred', reason: 'no matching organisation' },
    ]);
    const { rows } = await ctx.owner.query<{ processed_at: Date | null; next_attempt_at: Date }>(
      `select processed_at, next_attempt_at from billing_events`,
    );
    expect(rows[0]!.processed_at).toBeNull();
    expect(rows[0]!.next_attempt_at.getTime()).toBeGreaterThan(Date.now());
    await complete(t, reference);
    expect((await subscription(t.orgId))!.provider_subscription_code).toBe(sub!.code);
    await ctx.owner.query(`update billing_events set next_attempt_at = now()`);
    expect((await handleBillingTick(billingDeps(), ctx.database.db)).retried).toBe(1);
    const after = await ctx.owner.query<{ processed_at: Date | null; organisation_id: string }>(
      `select processed_at, organisation_id from billing_events`,
    );
    expect(after.rows[0]).toMatchObject({ organisation_id: t.orgId });
    expect(after.rows[0]!.processed_at).not.toBeNull();
  });

  it('keeps two organisations of one customer apart', async () => {
    const t = await freeTenant();
    await complete(t, await pay(t, 'starter'));
    const created = await t.api('POST', '/api/organisations', { name: 'Free plan Second' });
    expect(created.statusCode, created.body).toBe(201);
    const secondId = created.json<MeResponse>().activeOrganisation!.id;
    const second = { ...t, orgId: secondId };
    await complete(second, await pay(second, 'starter'));
    const a = (await subscription(t.orgId))!;
    const b = (await subscription(secondId))!;
    expect(a.provider_subscription_code).toMatch(/^SUB_fake_/);
    expect(b.provider_subscription_code).toMatch(/^SUB_fake_/);
    expect(b.provider_subscription_code).not.toBe(a.provider_subscription_code);
    // One customer for both (one email). A renewal goes to the organisation
    // whose period is ending.
    const customer = fake.subscriptions.get(a.provider_subscription_code!)!.customerCode;
    expect(fake.subscriptions.get(b.provider_subscription_code!)!.customerCode).toBe(customer);
    await ctx.owner.query(
      `update organisation_subscriptions set current_period_end = now() + interval '20 days'
       where organisation_id = $1`,
      [t.orgId],
    );
    await ctx.owner.query(
      `update organisation_subscriptions set current_period_end = now() where organisation_id = $1`,
      [secondId],
    );
    fake.transactions.set('renewal-b', {
      reference: 'renewal-b',
      status: 'success',
      amountMinor: 24900,
      currency: 'ZAR',
      paidAt: new Date().toISOString(),
      customerCode: customer,
      customerEmail: t.email,
      authorizationCode: null,
      planCode: 'PLN_fake_starter',
      metadata: {},
    });
    await webhook({
      event: 'charge.success',
      data: {
        reference: 'renewal-b',
        paid_at: new Date().toISOString(),
        plan: { plan_code: 'PLN_fake_starter' },
        customer: { customer_code: customer },
      },
    });
    await processEvents();
    const counts = await ctx.owner.query<{ organisation_id: string; n: number }>(
      `select organisation_id, count(*)::int as n from billing_invoices group by organisation_id`,
    );
    const byOrg = Object.fromEntries(counts.rows.map((r) => [r.organisation_id, r.n]));
    expect(byOrg).toEqual({ [t.orgId]: 1, [secondId]: 2 });
    // No subscription can be held by both.
    await expect(
      ctx.owner.query(
        `update organisation_subscriptions set provider_subscription_code = $2 where organisation_id = $1`,
        [secondId, a.provider_subscription_code],
      ),
    ).rejects.toThrow(/organisation_subscriptions_code_key/);
  });

  it('stops an unpaid subscription when its grace ends, and takes it up again if charged later', async () => {
    const { t, sub } = await subscribed();
    fake.subscriptions.set(sub.code, { ...sub, status: 'attention' });
    await webhook({
      event: 'invoice.payment_failed',
      data: { subscription: { subscription_code: sub.code } },
    });
    await processEvents();
    await ctx.owner.query(
      `update organisation_subscriptions set grace_until = now() - interval '1 minute'
       where organisation_id = $1`,
      [t.orgId],
    );
    await handleBillingTick(billingDeps(), ctx.database.db);
    expect((await subscription(t.orgId))!.status).toBe('cancelled');
    expect(fake.calls).toContainEqual({
      op: 'disableSubscription',
      arg: expect.objectContaining({ code: sub.code }),
    });

    const charge = (reference: string) => {
      fake.transactions.set(reference, {
        reference,
        status: 'success',
        amountMinor: 24900,
        currency: 'ZAR',
        paidAt: new Date().toISOString(),
        customerCode: sub.customerCode,
        customerEmail: t.email,
        authorizationCode: null,
        planCode: 'PLN_fake_starter',
        metadata: {},
      });
      return webhook({
        event: 'charge.success',
        data: { reference, customer: { customer_code: sub.customerCode } },
      });
    };
    // Charged while the provider still reports it stopped: not a plan, a refund.
    fake.subscriptions.set(sub.code, { ...sub, status: 'non-renewing' });
    await charge('late-1');
    await processEvents();
    expect((await subscription(t.orgId))!.status).toBe('cancelled');
    const unapplied = await ctx.owner.query(
      `select 1 from audit_logs where organisation_id = $1 and action = 'billing.charge_unapplied'`,
      [t.orgId],
    );
    expect(unapplied.rows).toHaveLength(1);
    // Renewed at the provider (a new card): the plan is back, and invoiced.
    fake.subscriptions.set(sub.code, { ...sub, status: 'active' });
    await charge('late-2');
    await processEvents();
    expect((await overview(t)).plan.key).toBe('starter');
    const invoices = (await t.api('GET', '/api/billing/invoices')).json<InvoiceSummary[]>();
    expect(invoices.map((i) => i.number)).toHaveLength(2);
  });

  it('invoices a renewal at a plan’s old price on the plan the organisation is on', async () => {
    const { t, sub } = await subscribed();
    fake.transactions.set('renewal-old', {
      reference: 'renewal-old',
      status: 'success',
      amountMinor: 19900,
      currency: 'ZAR',
      paidAt: new Date().toISOString(),
      customerCode: sub.customerCode,
      customerEmail: t.email,
      authorizationCode: null,
      planCode: 'PLN_retired_price',
      metadata: {},
    });
    await webhook({
      event: 'charge.success',
      data: { reference: 'renewal-old', customer: { customer_code: sub.customerCode } },
    });
    await processEvents();
    const invoices = (await t.api('GET', '/api/billing/invoices')).json<InvoiceSummary[]>();
    expect(invoices).toHaveLength(2);
    expect(invoices.find((i) => i.totalMinor === 19900)?.planKey).toBe('starter');
  });

  it('refuses webhook bodies that are not events, and stores NUL characters safely', async () => {
    for (const body of ['null', '[]', '"x"']) {
      const res = await ctx.app.inject({
        method: 'POST',
        url: '/api/webhooks/paystack',
        headers: { 'content-type': 'application/json', 'x-paystack-signature': sign(body) },
        payload: body,
      });
      expect(res.statusCode, body).toBe(400);
    }
    const res = await webhook({ event: 'transfer.success', data: { note: 'a\u0000b' } });
    expect(res.statusCode, res.body).toBe(200);
    const { rows } = await ctx.owner.query<{ note: string }>(
      `select payload->'data'->>'note' as note from billing_events`,
    );
    expect(rows[0]!.note).toBe('ab');
  });

  it('retries events that match nobody for a day, then gives up loudly', async () => {
    await webhook({ event: 'subscription.disable', data: { subscription_code: 'SUB_nobody' } });
    await webhook({ event: 'transfer.success', data: { reference: 'x' } });
    const outcomes = await processEvents();
    expect(outcomes.map((o) => o.reason).sort()).toEqual([
      'no matching organisation',
      'not handled',
    ]);
    await ctx.owner.query(
      `update billing_events set next_attempt_at = now(), received_at = now() - interval '2 days'
       where processed_at is null`,
    );
    await handleBillingTick(billingDeps(), ctx.database.db);
    const { rows } = await ctx.owner.query<{ error: string; processed_at: Date | null }>(
      `select error, processed_at from billing_events order by id`,
    );
    expect(rows.every((r) => r.processed_at !== null)).toBe(true);
    expect(rows[0]!.error).toBe('gave up: no matching organisation');
  });

  it('syncs the subscriptions it looked at least recently first', async () => {
    const orgs: string[] = [];
    for (const name of ['Ida', 'Jo']) {
      const t = await freeTenant(name);
      await complete(t, await pay(t, 'starter'));
      orgs.push(t.orgId);
    }
    // Both are due (no renewal heard of), and the provider says nothing new.
    const stale = new Date(Date.now() - 3 * 86_400_000).toISOString();
    for (const [code, sub] of fake.subscriptions) {
      fake.subscriptions.set(code, { ...sub, nextPaymentDate: stale });
    }
    await ctx.owner.query(
      `update organisation_subscriptions set current_period_end = now() - interval '3 days'`,
    );
    const due = async () =>
      (
        await ctx.owner.query<{ organisation_id: string }>(
          `select organisation_id from app_billing_subscriptions_due(48, 1)`,
        )
      ).rows[0]!.organisation_id;
    const first = await due();
    await processBillingTickFor(first);
    const second = await due();
    expect(second).not.toBe(first);
    expect(orgs.sort()).toEqual([first, second].sort());
  });
});

async function processBillingTickFor(organisationId: string) {
  const { syncSubscription } = await import('../src/modules/billing/service.js');
  await syncSubscription(billingDeps(), ctx.database.db, organisationId);
}

describe('usage warnings', () => {
  it('emails the owners once at 80% and once at 100% of contacts', async () => {
    const t = await tenant(ctx);
    await ctx.owner.query('update users set email_verified_at = now() where id = $1', [t.userId]);
    await onPlan(t, { contacts: 5 });
    for (const n of [1, 2, 3]) await contact(t, `w${n}@example.com`, []);
    expect((await handleBillingTick(billingDeps(), ctx.database.db)).notices).toBe(0);
    await contact(t, 'w4@example.com', []);
    expect((await handleBillingTick(billingDeps(), ctx.database.db)).notices).toBe(1);
    await ctx.owner.query(`delete from contacts where email = 'w4@example.com'`);
    await contact(t, 'w5@example.com', []); // 80% again: not repeated
    expect((await handleBillingTick(billingDeps(), ctx.database.db)).notices).toBe(0);
    await contact(t, 'w6@example.com', []);
    expect((await handleBillingTick(billingDeps(), ctx.database.db)).notices).toBe(1);
    const mailer = new MemoryMailer();
    await deliverQueuedEmails(ctx, mailer);
    expect(
      mailer
        .to(t.email)
        .map((m) => m.subject)
        .filter((s) => !s.startsWith('Verify'))
        .sort(),
    ).toEqual([
      '80% of your contacts used · Alice Org',
      'Plan limit reached: contacts · Alice Org',
    ]);
  });
});

describe('billing emails', () => {
  it('sends each recipient its own job, so a retry never repeats one', async () => {
    const t = await freeTenant();
    await t.api('PUT', '/api/billing/profile', { billingEmail: 'accounts@example.com' });
    await complete(t, await pay(t, 'starter'));
    const { rows } = await ctx.owner.query<{ data: { recipient?: unknown } }>(
      `select data from pgboss.job where name = $1`,
      [QUEUES.platformEmail.name],
    );
    expect(rows.some((r) => r.data.recipient === undefined)).toBe(true);
    const mailer = new MemoryMailer();
    await deliverQueuedEmails(ctx, mailer);
    const receipts = (to: string) =>
      mailer.to(to).filter((m) => m.subject.startsWith('Payment received'));
    expect(receipts(t.email)).toHaveLength(1);
    expect(receipts('accounts@example.com')).toHaveLength(1);
    const after = await ctx.owner.query<{ data: { recipient?: unknown } }>(
      `select data from pgboss.job where name = $1 and data ? 'recipient'`,
      [QUEUES.platformEmail.name],
    );
    expect(after.rows).toHaveLength(2);
  });
});

describe('isolation', () => {
  it('keeps invoices and billing details to their organisation', async () => {
    const a = await freeTenant('Ann');
    await complete(a, await pay(a, 'starter'));
    await a.api('PUT', '/api/billing/profile', {
      legalName: 'Ann (Pty) Ltd',
      vatNumber: '4123456789',
    });
    const b = await freeTenant('Ben');
    const [invoice] = (await a.api('GET', '/api/billing/invoices')).json<InvoiceSummary[]>();
    expect((await b.api('GET', `/api/billing/invoices/${invoice!.id}`)).statusCode).toBe(404);
    expect((await b.api('GET', '/api/billing/invoices')).json<InvoiceSummary[]>()).toEqual([]);
    expect((await overview(b)).profile.legalName).toBeNull();

    // Row-level security, not just the queries: B's context sees none of A's rows.
    const client = await ctx.database.pool.connect();
    try {
      await client.query('begin');
      await client.query(`select set_config('app.org_id', $1, true)`, [b.orgId]);
      for (const table of [
        'organisation_subscriptions',
        'billing_invoices',
        'billing_checkouts',
        'organisation_billing_profiles',
        'organisation_usage',
      ]) {
        const { rows } = await client.query(`select 1 from ${table} where organisation_id = $1`, [
          a.orgId,
        ]);
        expect(rows, table).toHaveLength(0);
      }
      await expect(client.query('select 1 from billing_events')).rejects.toThrow(
        /permission denied/,
      );
      await client.query('rollback');
    } finally {
      client.release();
    }
  });

  it('never lets the app change or delete an invoice', async () => {
    const a = await freeTenant('Ann');
    await complete(a, await pay(a, 'starter'));
    const client = await ctx.database.pool.connect();
    try {
      await client.query('begin');
      await client.query(`select set_config('app.org_id', $1, true)`, [a.orgId]);
      await expect(client.query('update billing_invoices set total_minor = 1')).rejects.toThrow(
        /permission denied/,
      );
      await client.query('rollback');
    } finally {
      client.release();
    }
  });
});
