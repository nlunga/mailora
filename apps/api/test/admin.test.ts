/**
 * Platform administration (ADR-0017): admin sessions opened with a TOTP code,
 * the database's own checks on every admin function, organisation suspension
 * and its effect on every path, users, plans, settings, the AUD-173 domain
 * release, monitoring and resource warnings.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import {
  FORM_TEMPLATES,
  type AdminAuditEntry,
  type AdminOrganisationDetail,
  type AdminOrganisationRow,
  type AdminPage,
  type AdminPlan,
  type AdminSessionState,
  type AdminUserRow,
  type ApiErrorBody,
  type MeResponse,
  type BillingOverview,
  type PlatformStatus,
} from '@mailora/shared';
import { base32Decode, hotp, newTotpSecret, totpStep } from '../src/lib/totp.js';
import { recordPlatformError, recordingLog } from '../src/lib/platform-errors.js';
import { handleCampaignDispatch } from '../src/jobs/campaigns.js';
import { handleCampaignDelivery, type DeliveryDeps } from '../src/jobs/delivery.js';
import { handlePlatformEmail } from '../src/jobs/platform-email.js';
import {
  claimAlertSlots,
  handlePlatformMonitor,
  writeHeartbeat,
  newHeartbeatInfo,
} from '../src/jobs/platform.js';
import { handleAutomationSweep } from '../src/jobs/automations.js';
import {
  QUEUES,
  type CampaignDispatchJob,
  type JobSender,
  type PlatformEmailJob,
} from '../src/jobs/queue.js';
import { createMemoryProvider } from '../src/delivery/providers.js';
import type { ResourceSnapshot } from '../src/modules/admin/monitoring.js';
import { campaignFixtures } from './campaign-fixtures.js';
import { testSecretBox } from './domain-fixtures.js';
import {
  COOKIE,
  MemoryMailer,
  ORIGIN,
  STRONG_PASSWORD,
  as,
  createTestContext,
  deliverQueuedEmails,
  sessionCookie,
  register,
  resetDatabase,
  uniqueEmail,
  type TestContext,
} from './helpers.js';
import { tenant, type Tenant } from './tenant-helpers.js';

const ADMIN_COOKIE = 'mailora_admin';
/** The admin cookie each user last opened with `openAdmin`. */
const lastAdminCookie = new Map<string, string>();

let ctx: TestContext;
let savedPlans: unknown[] = [];
beforeAll(async () => {
  ctx = await createTestContext();
  savedPlans = (await ctx.owner.query('select * from plans')).rows;
});
afterAll(async () => ctx.close());
beforeEach(async () => {
  await resetDatabase(ctx.owner);
  await ctx.owner.query('truncate platform_errors, platform_alert_state, worker_heartbeats');
  // Truncating users cascades to the settings (updated_by): put the defaults back.
  await ctx.owner.query(`
    insert into platform_settings (key, value) values
      ('maintenance', '{"enabled": false, "message": ""}'),
      ('announcement', '{"message": "", "tone": "info"}'),
      ('signups', '{"enabled": true}')
    on conflict (key) do update set value = excluded.value`);
  ctx.app.platformSettings.invalidate();
});
afterEach(async () => {
  // Plans are shared with every other suite: undo this suite's changes.
  await ctx.owner.query(
    `update plans p set name = s.name, price_minor = s.price_minor, self_serve = s.self_serve,
       limits = s.limits, paystack_plan_code = s.paystack_plan_code
     from json_populate_recordset(null::plans, $1) s where p.key = s.key`,
    [JSON.stringify(savedPlans)],
  );
});

const { seeded, readyCampaign, created } = campaignFixtures(() => ctx);
const errorOf = (res: { json: <T>() => T }) => res.json<ApiErrorBody>().error;

/** Make `t` a platform administrator, as the CLI does. */
async function makeAdmin(t: Tenant): Promise<string> {
  const secret = newTotpSecret();
  await ctx.owner.query('update users set email_verified_at = now() where id = $1', [t.userId]);
  await ctx.owner.query('insert into platform_admins (user_id, totp_secret) values ($1, $2)', [
    t.userId,
    base32Decode(secret),
  ]);
  return secret;
}

const codeFor = (secret: string, offset = 0) =>
  hotp(base32Decode(secret), totpStep(Date.now()) + offset);

function enter(t: Tenant, code: string) {
  return ctx.app.inject({
    method: 'POST',
    url: '/api/admin/session',
    headers: { origin: ORIGIN },
    cookies: { [COOKIE]: t.cookie },
    payload: { code },
  });
}

async function openAdmin(t: Tenant, secret: string, offset = 0) {
  const res = await enter(t, codeFor(secret, offset));
  expect(res.statusCode, res.body).toBe(200);
  const cookie = res.cookies.find((c) => c.name === ADMIN_COOKIE);
  lastAdminCookie.set(t.userId, cookie!.value);
  expect(cookie?.httpOnly).toBe(true);
  expect(cookie?.sameSite).toBe('Strict');
  return adminApi(t.cookie, cookie!.value);
}

function adminApi(session: string, admin: string) {
  return (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
    ctx.app.inject({
      method,
      url,
      headers: { origin: ORIGIN },
      cookies: { [COOKIE]: session, [ADMIN_COOKIE]: admin },
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });
}

/** A tenant on the real Free plan (the test databases give others an unlimited plan). */
async function freeTenant(name: string): Promise<Tenant> {
  const r = await register(ctx.app, { name, organisationName: `Free plan ${name}` });
  return {
    ...r,
    orgId: r.me.activeOrganisation!.id,
    userId: r.me.user.id,
    api: as(ctx.app, r.cookie),
  };
}

async function anAdmin() {
  const t = await tenant(ctx, 'Root');
  const secret = await makeAdmin(t);
  return { t, secret, admin: await openAdmin(t, secret) };
}

describe('admin sessions', () => {
  it('needs the role and a correct code, and refuses a code twice', async () => {
    const t = await tenant(ctx);
    // Not an administrator: told so only about themselves, and no way in.
    const state = await t.api('GET', '/api/admin/session');
    expect(state.json<AdminSessionState>()).toEqual({
      isAdmin: false,
      active: false,
      expiresAt: null,
    });
    expect(errorOf(await enter(t, '123456')).code).toBe('INVALID_CODE');
    expect(errorOf(await t.api('GET', '/api/admin/overview')).code).toBe('ADMIN_SESSION_REQUIRED');

    const secret = await makeAdmin(t);
    expect((await t.api('GET', '/api/admin/session')).json<AdminSessionState>()).toMatchObject({
      isAdmin: true,
      active: false,
    });
    const wrong = await enter(t, codeFor(secret, 5));
    expect(wrong.statusCode).toBe(401);
    expect(errorOf(wrong).code).toBe('INVALID_CODE');

    const code = codeFor(secret);
    const ok = await enter(t, code);
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json<AdminSessionState>()).toMatchObject({ isAdmin: true, active: true });
    const admin = adminApi(t.cookie, ok.cookies.find((c) => c.name === ADMIN_COOKIE)!.value);
    expect((await admin('GET', '/api/admin/overview')).statusCode).toBe(200);
    expect((await admin('GET', '/api/admin/session')).json<AdminSessionState>().active).toBe(true);

    // The same code (or an older one) never opens a second session.
    expect(errorOf(await enter(t, code)).code).toBe('INVALID_CODE');
    expect(errorOf(await enter(t, codeFor(secret, -1))).code).toBe('INVALID_CODE');

    const audit = await ctx.owner.query(
      `select action, is_platform_action, actor_user_id from audit_logs
       where action like 'admin.%' order by id`,
    );
    expect(audit.rows.map((r) => r.action)).toEqual([
      'admin.code_failed',
      'admin.code_failed',
      'admin.signed_in',
      'admin.code_failed',
      'admin.code_failed',
    ]);
    expect(audit.rows.find((r) => r.action === 'admin.signed_in')).toMatchObject({
      is_platform_action: true,
      actor_user_id: t.userId,
    });
  });

  it('throttles wrong codes per user', async () => {
    const t = await tenant(ctx);
    const secret = await makeAdmin(t);
    for (let i = 0; i < 5; i++) expect((await enter(t, '000000')).statusCode).toBe(401);
    const blocked = await enter(t, codeFor(secret));
    expect(blocked.statusCode).toBe(429);
  });

  it('is tied to the session it was opened from and ends with it', async () => {
    const t = await tenant(ctx, 'Root');
    const secret = await makeAdmin(t);
    const failed = await enter(t, '000000');
    expect(failed.cookies.find((c) => c.name === ADMIN_COOKIE)).toBeUndefined();
    const ok = await enter(t, codeFor(secret));
    const adminCookie = ok.cookies.find((c) => c.name === ADMIN_COOKIE)!.value;
    expect((await adminApi(t.cookie, adminCookie)('GET', '/api/admin/overview')).statusCode).toBe(
      200,
    );

    // Someone else's session with this admin cookie: refused.
    const other = await tenant(ctx, 'Mallory');
    const stolen = adminApi(other.cookie, adminCookie);
    expect(errorOf(await stolen('GET', '/api/admin/overview')).code).toBe('ADMIN_SESSION_REQUIRED');
    // The same person's other session (another browser) with this admin
    // cookie: refused too; each session enters its own code.
    const second = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { origin: ORIGIN },
      payload: { email: t.email, password: STRONG_PASSWORD },
    });
    const elsewhere = adminApi(sessionCookie(second), adminCookie);
    expect(errorOf(await elsewhere('GET', '/api/admin/overview')).code).toBe(
      'ADMIN_SESSION_REQUIRED',
    );
    // The admin cookie alone: refused.
    const alone = await ctx.app.inject({
      method: 'GET',
      url: '/api/admin/overview',
      cookies: { [ADMIN_COOKIE]: adminCookie },
    });
    expect(alone.statusCode).toBe(401);

    // Signing out of Mailora ends the admin session.
    expect((await t.api('POST', '/api/auth/logout')).statusCode).toBe(204);
    const rows = await ctx.owner.query('select count(*)::int as n from admin_sessions');
    expect(rows.rows[0].n).toBe(0);
  });

  it('ends on leaving the portal, on revocation and after 30 idle minutes', async () => {
    const { t, secret, admin } = await anAdmin();
    expect((await admin('DELETE', '/api/admin/session')).statusCode).toBe(204);
    expect(errorOf(await admin('GET', '/api/admin/overview')).code).toBe('ADMIN_SESSION_REQUIRED');

    const again = await openAdmin(t, secret, 1);
    await ctx.owner.query(`update admin_sessions set expires_at = now() - interval '1 second'`);
    expect(errorOf(await again('GET', '/api/admin/overview')).code).toBe('ADMIN_SESSION_REQUIRED');

    await ctx.owner.query(`update admin_sessions set expires_at = now() + interval '1 hour'`);
    expect((await again('GET', '/api/admin/overview')).statusCode).toBe(200);
    await ctx.owner.query('update platform_admins set revoked_at = now()');
    expect(errorOf(await again('GET', '/api/admin/overview')).code).toBe('ADMIN_SESSION_REQUIRED');
    expect((await t.api('GET', '/api/admin/session')).json<AdminSessionState>().isAdmin).toBe(
      false,
    );
  });

  it('is closed to the application role except through the checked functions', async () => {
    const { t } = await anAdmin();
    const app = ctx.database.pool;
    await expect(app.query('select * from platform_admins')).rejects.toThrow(/permission denied/);
    await expect(app.query('select * from admin_sessions')).rejects.toThrow(/permission denied/);
    await expect(app.query('select * from platform_errors')).rejects.toThrow(/permission denied/);
    await expect(
      app.query(`update platform_settings set value = '{}' where key = 'signups'`),
    ).rejects.toThrow(/permission denied/);
    await expect(app.query('update users set locked_at = now()')).rejects.toThrow(
      /permission denied/,
    );
    await expect(app.query(`select admin_session_check('x')`)).rejects.toThrow(/permission denied/);
    // AUD-023: no forged platform actions.
    await expect(
      app.query(
        `insert into audit_logs (action, actor_user_id, is_platform_action) values ('admin.x', $1, true)`,
        [t.userId],
      ),
    ).rejects.toThrow(/row-level security/);
    // Every admin function wants a live admin session token.
    await expect(app.query(`select app_admin_overview('not-a-token')`)).rejects.toThrow(
      /admin:SESSION_INVALID/,
    );
  });
});

describe('organisations', () => {
  it('lists and searches organisations, a page at a time', async () => {
    const { admin } = await anAdmin();
    const alice = await freeTenant('Alice');
    await tenant(ctx, 'Bob');
    const all = (await admin('GET', '/api/admin/organisations?limit=2')).json<
      AdminPage<AdminOrganisationRow>
    >();
    expect(all.data).toHaveLength(2);
    expect(all.nextCursor).not.toBeNull();
    const rest = (
      await admin('GET', `/api/admin/organisations?limit=2&cursor=${all.nextCursor}`)
    ).json<AdminPage<AdminOrganisationRow>>();
    expect(rest.data.map((o) => o.name)).toEqual(['Root Org']);
    expect(rest.nextCursor).toBeNull();

    const byName = (await admin('GET', '/api/admin/organisations?search=alice')).json<
      AdminPage<AdminOrganisationRow>
    >();
    expect(byName.data.map((o) => o.name)).toEqual(['Free plan Alice']);
    const byEmail = (
      await admin('GET', `/api/admin/organisations?search=${encodeURIComponent(alice.email)}`)
    ).json<AdminPage<AdminOrganisationRow>>();
    expect(byEmail.data[0]).toMatchObject({ id: alice.orgId, planKey: 'free', members: 1 });
    expect((await admin('GET', '/api/admin/organisations?cursor=bad')).statusCode).toBe(400);
  });

  it('shows metadata only, and audits every view', async () => {
    const { admin } = await anAdmin();
    const t = await tenant(ctx, 'Alice');
    await created(t, '/api/audiences', { name: 'News' });
    const res = await admin('GET', `/api/admin/organisations/${t.orgId}`);
    expect(res.statusCode, res.body).toBe(200);
    const d = res.json<AdminOrganisationDetail>();
    expect(d.organisation).toMatchObject({ id: t.orgId, status: 'active' });
    expect(d.members).toEqual([expect.objectContaining({ email: t.email, role: 'owner' })]);
    expect(d.usage).toMatchObject({ audiences: 1, contacts: 0 });
    expect(Object.keys(d).sort()).toEqual(
      [
        'domains',
        'invoices',
        'members',
        'organisation',
        'sendingLast30Days',
        'subscription',
        'usage',
      ].sort(),
    );
    const audit = await ctx.owner.query(
      `select organisation_id, is_platform_action from audit_logs where action = 'admin.organisation_viewed'`,
    );
    expect(audit.rows).toEqual([{ organisation_id: t.orgId, is_platform_action: true }]);
    expect((await admin('GET', `/api/admin/organisations/${crypto.randomUUID()}`)).statusCode).toBe(
      404,
    );
  });

  it('suspends and reactivates: members, forms, delivery, then resume', async () => {
    const { admin } = await anAdmin();
    const t = await tenant(ctx, 'Alice');
    const s = await seeded(t);
    const id = await readyCampaign(t, s);
    expect(
      (
        await t.api('POST', `/api/campaigns/${id}/schedule`, {
          sendAt: 'now',
          confirmRecipients: 2,
        })
      ).statusCode,
    ).toBe(200);
    const dispatchJob = await ctx.owner.query<{ data: CampaignDispatchJob }>(
      `select data from pgboss.job where name = $1`,
      [QUEUES.campaignDispatch.name],
    );
    await handleCampaignDispatch(ctx.database.db, dispatchJob.rows[0]!.data, async () => {});
    const template = FORM_TEMPLATES.find((x) => x.key === 'newsletter')!;
    const formId = await created(t, '/api/forms', {
      name: 'Sign-up',
      audienceId: s.newsletter,
      tagIds: [],
      ...template.build(),
    });
    const publicId = (await t.api('POST', `/api/forms/${formId}/publish`)).json<{
      publicId: string;
    }>().publicId;

    const noReason = await admin('POST', `/api/admin/organisations/${t.orgId}/status`, {
      status: 'suspended',
      reason: '',
    });
    expect(noReason.statusCode).toBe(400);
    const suspend = await admin('POST', `/api/admin/organisations/${t.orgId}/status`, {
      status: 'suspended',
      reason: 'Spam complaints',
    });
    expect(suspend.statusCode, suspend.body).toBe(200);
    expect(suspend.json()).toEqual({ billing: 'none' });

    expect(errorOf(await t.api('GET', '/api/campaigns')).code).toBe('ORGANISATION_SUSPENDED');
    const me = (await t.api('GET', '/api/auth/me')).json<MeResponse>();
    expect(me.activeOrganisation).toBeNull();
    expect(me.suspendedOrganisations).toEqual([{ id: t.orgId, name: 'Alice Org' }]);
    const form = await ctx.app.inject({ method: 'GET', url: `/api/f/${publicId}` });
    expect(form.statusCode).toBe(404);

    const provider = createMemoryProvider((m, i) => ({ ok: true, messageId: `m-${i}` }));
    const deps: DeliveryDeps = {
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
    const outcome = await handleCampaignDelivery(deps, { organisationId: t.orgId, campaignId: id });
    expect(outcome).toMatchObject({ status: 'paused', reason: 'suspended', sent: 0 });
    expect(provider.sent).toHaveLength(0);
    const paused = await ctx.owner.query(
      'select status, pause_cause from campaigns where id = $1',
      [id],
    );
    expect(paused.rows[0]).toEqual({ status: 'paused', pause_cause: 'suspended' });

    await ctx.owner.query('truncate pgboss.job');
    const back = await admin('POST', `/api/admin/organisations/${t.orgId}/status`, {
      status: 'active',
      reason: 'Resolved',
    });
    expect(back.statusCode).toBe(200);
    expect((await t.api('GET', '/api/campaigns')).statusCode).toBe(200);
    expect((await ctx.app.inject({ method: 'GET', url: `/api/f/${publicId}` })).statusCode).toBe(
      200,
    );
    const resumed = await ctx.owner.query(
      'select status, pause_cause from campaigns where id = $1',
      [id],
    );
    expect(resumed.rows[0]).toEqual({ status: 'sending', pause_cause: null });
    const jobs = await ctx.owner.query(`select data from pgboss.job where name = $1`, [
      QUEUES.campaignDelivery.name,
    ]);
    expect(jobs.rows.map((r) => r.data.campaignId)).toEqual([id]);
    const after = await handleCampaignDelivery(deps, { organisationId: t.orgId, campaignId: id });
    expect(after.status).not.toBe('paused');
    expect(provider.sent).toHaveLength(2);

    const actions = await ctx.owner.query(
      `select action, metadata->>'reason' as reason from audit_logs
       where action in ('admin.organisation_suspended', 'admin.organisation_reactivated') order by id`,
    );
    expect(actions.rows).toEqual([
      { action: 'admin.organisation_suspended', reason: 'Spam complaints' },
      { action: 'admin.organisation_reactivated', reason: 'Resolved' },
    ]);
  });

  it('keeps a suspended organisation’s automations and webhooks out of the ticks', async () => {
    const { admin } = await anAdmin();
    const t = await tenant(ctx, 'Alice');
    // A pending webhook delivery and a due automation run, inserted directly.
    await ctx.owner.query(
      `insert into webhook_endpoints (organisation_id, url, events, secret_enc, status)
       values ($1, 'https://hooks.example.com/x', '{contact.created}', 'x', 'active')`,
      [t.orgId],
    );
    await ctx.owner.query(
      `insert into webhook_deliveries (organisation_id, endpoint_id, event_id, event_type, payload, status, next_attempt_at)
       select $1, id, gen_random_uuid(), 'contact.created', '{}', 'pending', now() - interval '1 minute'
       from webhook_endpoints where organisation_id = $1`,
      [t.orgId],
    );
    const automation = await ctx.owner.query<{ id: string }>(
      `insert into automations (organisation_id, name, status, trigger, graph, published_trigger, published_graph, activated_at)
       values ($1, 'Welcome', 'active', '{}', '{}', '{}', '{}', now()) returning id`,
      [t.orgId],
    );
    const contact = await ctx.owner.query<{ id: string }>(
      `insert into contacts (organisation_id, email) values ($1, 'run@example.com') returning id`,
      [t.orgId],
    );
    await ctx.owner.query(
      `insert into automation_runs (organisation_id, automation_id, contact_id, status, wake_at)
       values ($1, $2, $3, 'waiting', now() - interval '1 minute')`,
      [t.orgId, automation.rows[0]!.id, contact.rows[0]!.id],
    );
    const count = async (fn: 'app_due_webhook_deliveries' | 'app_due_automation_runs') =>
      (await ctx.database.db.execute(sql`select * from ${sql.raw(fn)}(10)`)).rows.length;
    const due = async () =>
      (await count('app_due_webhook_deliveries')) + (await count('app_due_automation_runs'));
    expect(await count('app_due_webhook_deliveries')).toBe(1);
    expect(await count('app_due_automation_runs')).toBe(1);
    await admin('POST', `/api/admin/organisations/${t.orgId}/status`, {
      status: 'suspended',
      reason: 'Abuse',
    });
    expect(await due()).toBe(0);
    await admin('POST', `/api/admin/organisations/${t.orgId}/status`, {
      status: 'active',
      reason: 'All clear',
    });
    // The run carries on; the webhook event that fell due meanwhile is not sent late.
    expect(await count('app_due_automation_runs')).toBe(1);
    expect(await count('app_due_webhook_deliveries')).toBe(0);
    const dropped = await ctx.owner.query(
      `select status, error from webhook_deliveries where organisation_id = $1`,
      [t.orgId],
    );
    expect(dropped.rows).toEqual([
      { status: 'failed', error: 'Not sent: the organisation was suspended when this was due.' },
    ]);
  });

  it('assigns a plan by hand, but not over a live Paystack subscription', async () => {
    const { admin } = await anAdmin();
    const t = await freeTenant('Alice');
    const res = await admin('POST', `/api/admin/organisations/${t.orgId}/plan`, {
      planKey: 'enterprise',
      reason: 'Signed contract',
    });
    expect(res.statusCode, res.body).toBe(204);
    const billing = (await t.api('GET', '/api/billing')).json<BillingOverview>();
    expect(billing.plan.key).toBe('enterprise');

    await admin('POST', `/api/admin/organisations/${t.orgId}/plan`, {
      planKey: 'free',
      reason: 'Ended',
    });
    expect((await t.api('GET', '/api/billing')).json<BillingOverview>().plan.key).toBe('free');

    await ctx.owner.query(
      `insert into organisation_subscriptions (organisation_id, plan_key, status, provider, current_period_end)
       values ($1, 'starter', 'active', 'paystack', now() + interval '20 days')`,
      [t.orgId],
    );
    const refused = await admin('POST', `/api/admin/organisations/${t.orgId}/plan`, {
      planKey: 'business',
      reason: 'Upgrade',
    });
    expect(refused.statusCode).toBe(409);
    expect(errorOf(refused).code).toBe('PROVIDER_SUBSCRIPTION_LIVE');
    const audit = await ctx.owner.query(
      `select metadata from audit_logs where action = 'admin.plan_assigned' order by id`,
    );
    expect(audit.rows.map((r) => [r.metadata.from, r.metadata.to])).toEqual([
      ['free', 'enterprise'],
      ['enterprise', 'free'],
    ]);
  });

  it('releases a domain that never verified (AUD-173), not a verified one', async () => {
    const { admin } = await anAdmin();
    const t = await tenant(ctx, 'Alice');
    // The old owner's row: its DKIM record is gone (not_found) but it still
    // holds the provider identity, which blocks a new owner (AUD-173).
    const insert = async (domain: string, dkim: string, provider: string) =>
      (
        await ctx.owner.query<{ id: string }>(
          `insert into sending_domains (organisation_id, domain, dkim_selector, dkim_public_key, dkim_private_key_enc,
             dkim_status, provider_status)
           values ($1, $2, 'mlr1', 'pk', 'enc', $3, $4) returning id`,
          [t.orgId, domain, dkim, provider],
        )
      ).rows[0]!.id;
    const stale = await insert('taken.example', 'not_found', 'verified');
    const live = await insert('live.example', 'verified', 'verified');

    const detail = (
      await admin('GET', `/api/admin/organisations/${t.orgId}`)
    ).json<AdminOrganisationDetail>();
    expect(detail.domains.map((d) => [d.domain, d.dkimStatus])).toEqual([
      ['taken.example', 'not_found'],
      ['live.example', 'verified'],
    ]);

    const refused = await admin(
      'POST',
      `/api/admin/organisations/${t.orgId}/domains/${live}/release`,
      { reason: 'Requested' },
    );
    expect(refused.statusCode).toBe(409);
    expect(errorOf(refused).code).toBe('DOMAIN_VERIFIED');

    const res = await admin(
      'POST',
      `/api/admin/organisations/${t.orgId}/domains/${stale}/release`,
      {
        reason: 'New owner proved control',
      },
    );
    expect(res.statusCode, res.body).toBe(204);
    const left = await ctx.owner.query('select domain from sending_domains order by domain');
    expect(left.rows.map((r) => r.domain)).toEqual(['live.example']);
    const job = await ctx.owner.query(`select data from pgboss.job where name = $1`, [
      QUEUES.domainRemove.name,
    ]);
    expect(job.rows.map((r) => r.data)).toEqual([{ domain: 'taken.example', selector: 'mlr1' }]);
    // Another organisation's id with this domain: not found.
    const other = await tenant(ctx, 'Bob');
    expect(
      (
        await admin('POST', `/api/admin/organisations/${other.orgId}/domains/${live}/release`, {
          reason: 'Wrong',
        })
      ).statusCode,
    ).toBe(404);
  });
});

describe('users', () => {
  it('does not reset two-factor for administrators, including oneself', async () => {
    const { t: root, admin } = await anAdmin();
    const other = await tenant(ctx, 'Second admin');
    await makeAdmin(other);
    for (const id of [root.userId, other.userId]) {
      const res = await admin('POST', `/api/admin/users/${id}/mfa-reset`, { reason: 'Test' });
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe('CANNOT_RESET_ADMIN');
    }
    expect(
      (await ctx.owner.query(`select 1 from audit_logs where action = 'admin.user_mfa_reset'`))
        .rowCount,
    ).toBe(0);
  });

  it('turns off two-factor sign-in for a user, with a reason, and tells them', async () => {
    const { admin } = await anAdmin();
    const t = await tenant(ctx, 'Lost phone');
    const setup = await t.api('POST', '/api/account/mfa/setup', {
      currentPassword: STRONG_PASSWORD,
    });
    const { secret } = setup.json<{ secret: string }>();
    expect(
      (await t.api('POST', '/api/account/mfa/enable', { code: codeFor(secret) })).statusCode,
    ).toBe(200);
    // A sign-in waiting for its code.
    await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { origin: ORIGIN },
      payload: { email: t.email, password: STRONG_PASSWORD },
    });
    const waiting = await ctx.owner.query<{ n: number }>(
      'select count(*)::int as n from mfa_challenges where user_id = $1',
      [t.userId],
    );
    expect(waiting.rows[0]!.n).toBe(1);
    // The list says who has it on (AUD-400).
    const listed = (await admin('GET', '/api/admin/users?search=Lost')).json<{
      data: Array<{ id: string; mfaEnabled: boolean }>;
    }>().data;
    expect(listed.find((u) => u.id === t.userId)?.mfaEnabled).toBe(true);
    const noReason = await admin('POST', `/api/admin/users/${t.userId}/mfa-reset`, {});
    expect(noReason.statusCode).toBe(400);
    const reset = await admin('POST', `/api/admin/users/${t.userId}/mfa-reset`, {
      reason: 'Lost phone, identity checked',
    });
    expect(reset.statusCode, reset.body).toBe(204);
    const { rows } = await ctx.owner.query<{ on: boolean; n: number }>(
      `select u.mfa_enabled_at is not null as on,
              (select count(*)::int from user_recovery_codes r where r.user_id = u.id) as n
       from users u where u.id = $1`,
      [t.userId],
    );
    expect(rows[0]).toEqual({ on: false, n: 0 });
    const logged = await ctx.owner.query<{ metadata: { reason: string }; platform: boolean }>(
      `select metadata, is_platform_action as platform from audit_logs where action = 'admin.user_mfa_reset'`,
    );
    expect(logged.rows).toEqual([
      { metadata: { reason: 'Lost phone, identity checked' }, platform: true },
    ]);
    const mailer = new MemoryMailer();
    await deliverQueuedEmails(ctx, mailer);
    expect(mailer.to(t.email).map((m) => m.subject)).toContain(
      'Two-factor sign-in was turned off by Mailora support',
    );
    // A sign-in started before the reset ends with it.
    const again = await ctx.owner.query<{ n: number }>(
      'select count(*)::int as n from mfa_challenges where user_id = $1',
      [t.userId],
    );
    expect(again.rows[0]!.n).toBe(0);
    // Nothing to reset now: refused, with no audit row and no email.
    mailer.sent.length = 0;
    const twice = await admin('POST', `/api/admin/users/${t.userId}/mfa-reset`, {
      reason: 'Again',
    });
    expect(twice.statusCode).toBe(409);
    expect(twice.json().error.code).toBe('MFA_NOT_ENABLED');
    await deliverQueuedEmails(ctx, mailer);
    expect(mailer.to(t.email)).toEqual([]);
    expect(
      (await ctx.owner.query(`select 1 from audit_logs where action = 'admin.user_mfa_reset'`))
        .rowCount,
    ).toBe(1);
    // No admin session: refused before anything changes.
    const other = await tenant(ctx, 'Nobody');
    expect(
      (await other.api('POST', `/api/admin/users/${t.userId}/mfa-reset`, { reason: 'x' }))
        .statusCode,
    ).toBe(401);
  });

  it('cancels a pending email change when it locks a user, and a locked user confirms nothing', async () => {
    const { admin } = await anAdmin();
    const t = await tenant(ctx, 'Mover');
    const next = uniqueEmail('elsewhere');
    const asked = await t.api('POST', '/api/account/email', {
      email: next,
      currentPassword: STRONG_PASSWORD,
    });
    expect(asked.statusCode, asked.body).toBe(202);
    const mailer = new MemoryMailer();
    await deliverQueuedEmails(ctx, mailer);
    const token = mailer.token(next, '/confirm-email');
    const lock = await admin('POST', `/api/admin/users/${t.userId}/lock`, {
      locked: true,
      reason: 'Suspected takeover',
    });
    expect(lock.statusCode, lock.body).toBe(204);
    const { rows } = await ctx.owner.query<{ pending_email: string | null; n: number }>(
      `select u.pending_email,
              (select count(*)::int from user_tokens k
               where k.user_id = u.id and k.purpose = 'email_change' and k.used_at is null) as n
       from users u where u.id = $1`,
      [t.userId],
    );
    expect(rows[0]).toEqual({ pending_email: null, n: 0 });
    const confirm = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/email-change/confirm',
      headers: { origin: ORIGIN },
      payload: { token },
    });
    expect(confirm.statusCode).toBe(400);
    expect(
      (await ctx.owner.query('select email from users where id = $1', [t.userId])).rows[0],
    ).toEqual({ email: t.email });
  });

  it('locks a user out everywhere, never an administrator, and unlocks', async () => {
    const { t: root, admin } = await anAdmin();
    const t = await tenant(ctx, 'Alice');
    const search = (
      await admin('GET', `/api/admin/users?search=${encodeURIComponent(t.email)}`)
    ).json<AdminPage<AdminUserRow>>();
    expect(search.data).toEqual([
      expect.objectContaining({ id: t.userId, locked: false, organisations: 1 }),
    ]);

    expect(
      (await admin('POST', `/api/admin/users/${t.userId}/lock`, { locked: true, reason: 'Fraud' }))
        .statusCode,
    ).toBe(204);
    expect((await t.api('GET', '/api/auth/me')).statusCode).toBe(401);
    const login = () =>
      ctx.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: { origin: ORIGIN },
        payload: { email: t.email, password: STRONG_PASSWORD },
      });
    const locked = await login();
    expect(locked.statusCode).toBe(403);
    expect(errorOf(locked).code).toBe('ACCOUNT_LOCKED');
    // A wrong password still says only that.
    const wrong = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { origin: ORIGIN },
      payload: { email: t.email, password: 'not-the-password-at-all' },
    });
    expect(errorOf(wrong).code).toBe('INVALID_CREDENTIALS');

    const self = await admin('POST', `/api/admin/users/${root.userId}/lock`, {
      locked: true,
      reason: 'Oops',
    });
    expect(errorOf(self).code).toBe('CANNOT_LOCK_ADMIN');

    await admin('POST', `/api/admin/users/${t.userId}/lock`, { locked: false, reason: 'Cleared' });
    const back = await login();
    expect(back.statusCode).toBe(200);

    // A lock is enough on its own: a session that somehow survived it is refused.
    const live = as(ctx.app, sessionCookie(back));
    expect((await live('GET', '/api/auth/me')).statusCode).toBe(200);
    await ctx.owner.query('update users set locked_at = now() where id = $1', [t.userId]);
    expect((await live('GET', '/api/auth/me')).statusCode).toBe(401);
  });

  it('signs a user out of every session', async () => {
    const { t: root, admin } = await anAdmin();
    const t = await tenant(ctx, 'Alice');
    const res = await admin('POST', `/api/admin/users/${t.userId}/sign-out`, {
      reason: 'Lost laptop',
    });
    expect(res.json()).toEqual({ sessionsEnded: 1 });
    expect((await t.api('GET', '/api/auth/me')).statusCode).toBe(401);
    const own = await admin('POST', `/api/admin/users/${root.userId}/sign-out`, {
      reason: 'x x x',
    });
    expect(errorOf(own).code).toBe('CANNOT_END_OWN_SESSIONS');
  });
});

describe('plans and settings', () => {
  it('changes a plan’s limits for everyone on it, and clears the provider plan on a new price', async () => {
    const { admin } = await anAdmin();
    const t = await freeTenant('Alice');
    const plans = (await admin('GET', '/api/admin/plans')).json<{ data: AdminPlan[] }>().data;
    const free = plans.find((p) => p.key === 'free')!;
    expect(free.subscribers).toBe(0);
    const res = await admin('PUT', '/api/admin/plans/free', {
      ...pick(free),
      limits: { ...free.limits, audiences: 2 },
    });
    expect(res.statusCode, res.body).toBe(204);
    await created(t, '/api/audiences', { name: 'One' });
    await created(t, '/api/audiences', { name: 'Two' }); // the new limit, not the old one
    const third = await t.api('POST', '/api/audiences', { name: 'Three' });
    expect(third.statusCode).toBe(402);
    expect(errorOf(third).code).toBe('PLAN_LIMIT');

    expect(
      errorOf(
        await admin('PUT', '/api/admin/plans/free', {
          ...pick(free),
          priceMinor: 100,
        }),
      ).code,
    ).toBe('VALIDATION_FAILED');

    await ctx.owner.query(`update plans set paystack_plan_code = 'PLN_old' where key = 'starter'`);
    const starter = plans.find((p) => p.key === 'starter')!;
    await admin('PUT', '/api/admin/plans/starter', { ...pick(starter), name: 'Starter (renamed)' });
    expect(
      (await ctx.owner.query(`select paystack_plan_code from plans where key = 'starter'`)).rows[0],
    ).toEqual({ paystack_plan_code: 'PLN_old' });
    await admin('PUT', '/api/admin/plans/starter', {
      ...pick(starter),
      priceMinor: starter.priceMinor + 1000,
    });
    const after = (await admin('GET', '/api/admin/plans')).json<{ data: AdminPlan[] }>().data;
    expect(after.find((p) => p.key === 'starter')).toMatchObject({ hasProviderPlan: false });
    const audit = await ctx.owner.query(
      `select metadata->'before'->'limits'->>'audiences' as before, metadata->'after'->'limits'->>'audiences' as after
       from audit_logs where action = 'admin.plan_updated' order by id limit 1`,
    );
    expect(audit.rows[0]).toEqual({ before: String(free.limits.audiences), after: '2' });
  });

  it('maintenance pauses customer changes but not reading, signing in or administrators', async () => {
    const { admin } = await anAdmin();
    const t = await tenant(ctx, 'Alice');
    const on = await admin('PUT', '/api/admin/settings/maintenance', {
      value: {
        enabled: true,
        message: 'Upgrading the database',
      },
      reason: 'Operations',
    });
    expect(on.statusCode, on.body).toBe(204);
    const status = (
      await ctx.app.inject({ method: 'GET', url: '/api/platform/status' })
    ).json<PlatformStatus>();
    expect(status.maintenance).toEqual({ enabled: true, message: 'Upgrading the database' });

    const write = await t.api('POST', '/api/audiences', { name: 'News' });
    expect(write.statusCode).toBe(503);
    expect(write.headers['retry-after']).toBe('300');
    expect(errorOf(write)).toMatchObject({
      code: 'MAINTENANCE',
      message: 'Upgrading the database',
    });
    expect((await t.api('GET', '/api/audiences')).statusCode).toBe(200);
    const login = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { origin: ORIGIN },
      payload: { email: t.email, password: STRONG_PASSWORD },
    });
    expect(login.statusCode).toBe(200);
    const off = await admin('PUT', '/api/admin/settings/maintenance', {
      value: {
        enabled: false,
        message: '',
      },
      reason: 'Operations',
    });
    expect(off.statusCode).toBe(204);
    expect((await t.api('POST', '/api/audiences', { name: 'News' })).statusCode).toBe(201);
  });

  it('shows an announcement and can close sign-ups', async () => {
    const { admin } = await anAdmin();
    await admin('PUT', '/api/admin/settings/announcement', {
      value: {
        message: 'New editor!',
        tone: 'info',
      },
      reason: 'Operations',
    });
    await admin('PUT', '/api/admin/settings/signups', {
      value: { enabled: false },
      reason: 'Operations',
    });
    const status = (
      await ctx.app.inject({ method: 'GET', url: '/api/platform/status' })
    ).json<PlatformStatus>();
    expect(status).toMatchObject({
      announcement: { message: 'New editor!', tone: 'info' },
      signupsEnabled: false,
    });
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { origin: ORIGIN },
      payload: {
        name: 'New',
        email: 'new@example.test',
        password: STRONG_PASSWORD,
        organisationName: 'New Org',
      },
    });
    expect(res.statusCode).toBe(403);
    expect(errorOf(res).code).toBe('SIGNUPS_CLOSED');
    expect(
      (
        await admin('PUT', '/api/admin/settings/announcement', {
          value: { message: 'x', tone: 'shout' },
          reason: 'Operations',
        })
      ).statusCode,
    ).toBe(400);
    const changes = await ctx.owner.query(
      `select target_id from audit_logs where action = 'admin.setting_changed' order by id`,
    );
    expect(changes.rows.map((r) => r.target_id)).toEqual(['announcement', 'signups']);
  });
});

describe('audit log', () => {
  it('lists audit records across organisations, newest first, filtered', async () => {
    const { admin } = await anAdmin();
    const t = await tenant(ctx, 'Alice');
    await created(t, '/api/audiences', { name: 'News' });
    await admin('GET', `/api/admin/organisations/${t.orgId}`);
    const forOrg = (await admin('GET', `/api/admin/audit?organisationId=${t.orgId}`)).json<{
      data: AdminAuditEntry[];
    }>().data;
    expect(forOrg[0]).toMatchObject({
      action: 'admin.organisation_viewed',
      isPlatformAction: true,
    });
    expect(forOrg.map((e) => e.action)).toContain('audience.created');
    const platform = (await admin('GET', '/api/admin/audit?platformOnly=true')).json<{
      data: AdminAuditEntry[];
    }>().data;
    expect(platform.every((e) => e.isPlatformAction)).toBe(true);
    // Reading the log is audited too, after the read (it shows up next time).
    expect(platform.map((e) => e.action)).toEqual([
      'admin.audit_viewed',
      'admin.organisation_viewed',
      'admin.signed_in',
    ]);
    const older = (
      await admin('GET', `/api/admin/audit?platformOnly=true&before=${platform[1]!.id}`)
    ).json<{ data: AdminAuditEntry[] }>().data;
    expect(older.map((e) => e.action)).toEqual(['admin.signed_in']);
  });
});

describe('monitoring', () => {
  it('reports resources, queues, workers and errors', async () => {
    const { admin } = await anAdmin();
    await recordPlatformError(ctx.database.db, {
      source: 'api',
      code: 'ECONNRESET',
      route: 'GET /x',
    });
    let snap = (await admin('GET', '/api/admin/monitoring')).json<ResourceSnapshot>();
    expect(snap.process.kind).toBe('api');
    expect(snap.database.maxConnections).toBeGreaterThan(0);
    expect(snap.database.pool).not.toBeNull();
    expect(snap.queues.map((q) => q.name)).toContain(QUEUES.campaignDelivery.name);
    expect(snap.errorsLastHour).toBe(1);
    expect(snap.warnings.map((w) => w.key)).toEqual(
      expect.arrayContaining(['worker_down', 'server_errors']),
    );

    await writeHeartbeat(ctx.database.db, newHeartbeatInfo('test'));
    snap = (await admin('GET', '/api/admin/monitoring')).json<ResourceSnapshot>();
    expect(snap.workers).toHaveLength(1);
    expect(snap.workers[0]).toMatchObject({ stale: false, version: 'test' });
    expect(snap.warnings.map((w) => w.key)).not.toContain('worker_down');
    expect((await ctx.app.inject({ method: 'GET', url: '/api/health/worker' })).statusCode).toBe(
      200,
    );

    const errors = (await admin('GET', '/api/admin/errors')).json<{ data: { code: string }[] }>();
    expect(errors.data.map((e) => e.code)).toEqual(['ECONNRESET']);
    expect((await admin('GET', '/api/admin/sending')).statusCode).toBe(200);
  });

  it('reports a missing worker to uptime monitors', async () => {
    expect((await ctx.app.inject({ method: 'GET', url: '/api/health/worker' })).statusCode).toBe(
      503,
    );
  });

  it('emails administrators about new warnings, at most every 6 hours each', async () => {
    const { t } = await anAdmin();
    const sent: PlatformEmailJob[] = [];
    const jobs: JobSender = {
      send: async (_name, data) => {
        sent.push(data as PlatformEmailJob);
        return 'id';
      },
    };
    const deps = { db: ctx.database.db, jobs, provider: 'smtp', diskPath: '/' };
    const first = await handlePlatformMonitor(deps);
    expect(first.alerted).toBeGreaterThan(0);
    expect(sent).toHaveLength(1);
    const job = sent[0]!;
    expect(job.kind).toBe('platform-alert');
    if (job.kind !== 'platform-alert') throw new Error('unexpected');
    expect(job.alerts.map((a) => a.key)).toContain('worker_down');

    // Repeated within the window: no new email for the same warning.
    expect((await handlePlatformMonitor(deps)).alerted).toBe(0);
    expect(sent).toHaveLength(1);
    await ctx.owner.query(
      `update platform_alert_state set last_sent_at = now() - interval '7 hours'`,
    );
    expect((await handlePlatformMonitor(deps)).alerted).toBeGreaterThan(0);

    // Fan-out per administrator; a revoked one gets nothing.
    const mailer = new MemoryMailer();
    const fanned: PlatformEmailJob[] = [];
    const emailDeps = {
      db: ctx.database.db,
      mailer,
      appOrigin: ORIGIN,
      jobs: { send: async (_n: string, d: object) => (fanned.push(d as PlatformEmailJob), 'id') },
    };
    await handlePlatformEmail(emailDeps, job);
    expect(fanned).toEqual([{ ...job, userId: t.userId }]);
    await handlePlatformEmail(emailDeps, fanned[0]!);
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]!.to).toBe(t.email);
    expect(mailer.sent[0]!.text).toContain('/admin/monitoring');
    await ctx.owner.query('update platform_admins set revoked_at = now()');
    expect(await handlePlatformEmail(emailDeps, fanned[0]!)).toMatchObject({ status: 'skipped' });
  });
});

function pick(p: AdminPlan) {
  return {
    name: p.name,
    priceMinor: p.priceMinor,
    selfServe: p.selfServe,
    limits: p.limits,
    reason: 'Pricing review',
  };
}

describe('independent review fixes (slice 20)', () => {
  /** The ordinary session id and admin token hash of `t`'s open admin session. */
  async function adminRow(userId: string) {
    const { rows } = await ctx.owner.query<{ id: string; session_id: string; expires_at: Date }>(
      'select id, session_id, expires_at from admin_sessions where user_id = $1',
      [userId],
    );
    return rows[0]!;
  }

  it('checks the code in the database: the app role cannot open a session without one', async () => {
    const t = await tenant(ctx, 'Root');
    const secret = await makeAdmin(t);
    const [session] = (
      await ctx.owner.query<{ id: string }>('select id from sessions where user_id = $1', [
        t.userId,
      ])
    ).rows;
    const app = ctx.database.pool;
    const open = (code: string) =>
      app.query<{ outcome: string }>(
        `select outcome from app_admin_session_open($1, $2, 'forged', $3, '', null)`,
        [t.userId, session!.id, code],
      );
    // Any guess the app role makes is a wrong code, counted like any other.
    for (let i = 0; i < 5; i++) expect((await open('000000')).rows[0]!.outcome).toBe('invalid');
    expect((await open(codeFor(secret))).rows[0]!.outcome).toBe('throttled');
    const sessions = await ctx.owner.query('select count(*)::int as n from admin_sessions');
    expect(sessions.rows[0].n).toBe(0);
    // The secret is out of its reach, and so are the internal helpers.
    await expect(app.query('select app_admin_totp_secret($1)', [t.userId])).rejects.toThrow(
      /does not exist/,
    );
    for (const fn of [
      `admin_hotp('\\x00'::bytea, 1)`,
      `admin_audit_user(null, '', 'admin.x', '{}')`,
    ]) {
      await expect(app.query(`select ${fn}`)).rejects.toThrow(/permission denied/);
    }
    await expect(app.query(`update organisations set status = 'suspended'`)).rejects.toThrow(
      /permission denied/,
    );
  });

  it('agrees with RFC 4226 and the reference HOTP', async () => {
    const seed = Buffer.from('12345678901234567890', 'ascii');
    const { rows } = await ctx.owner.query<{ c: string }>(
      'select admin_hotp($1, n) as c from generate_series(0, 4) n order by n',
      [seed],
    );
    expect(rows.map((r) => r.c)).toEqual(['755224', '287082', '359152', '969429', '338314']);
    const step = totpStep(Date.now());
    const now = await ctx.owner.query<{ c: string }>('select admin_hotp($1, $2) as c', [
      seed,
      step,
    ]);
    expect(now.rows[0]!.c).toBe(hotp(seed, step));
  });

  it('counts a burst of parallel wrong codes, then refuses even the right one', async () => {
    const t = await tenant(ctx, 'Root');
    const secret = await makeAdmin(t);
    const results = await Promise.all(Array.from({ length: 8 }, () => enter(t, '000000')));
    const wrong = results.filter((r) => errorOf(r).code === 'INVALID_CODE').length;
    const limited = results.filter((r) => r.statusCode === 429).length;
    expect(wrong).toBe(5);
    expect(limited).toBe(3);
    expect((await enter(t, codeFor(secret))).statusCode).toBe(429);
    // After the window, the right code works and the count starts again.
    await ctx.owner.query(
      `update platform_admins set code_failures_since = now() - interval '16 minutes'`,
    );
    expect((await enter(t, codeFor(secret))).statusCode).toBe(200);
  });

  it('records failed and reused codes as administrator actions', async () => {
    const t = await tenant(ctx, 'Root');
    const secret = await makeAdmin(t);
    await enter(t, '000000');
    const code = codeFor(secret);
    await enter(t, code);
    await enter(t, code);
    const { rows } = await ctx.owner.query(
      `select action, metadata, is_platform_action from audit_logs
       where action = 'admin.code_failed' order by id`,
    );
    expect(rows).toEqual([
      { action: 'admin.code_failed', metadata: {}, is_platform_action: true },
      { action: 'admin.code_failed', metadata: { replayed: true }, is_platform_action: true },
    ]);
  });

  it('keeps idle time for what the person does, not for checks and refreshes', async () => {
    const { t, admin } = await anAdmin();
    await ctx.owner.query(`update admin_sessions set expires_at = now() + interval '5 minutes'`);
    const before = (await adminRow(t.userId)).expires_at.getTime();
    // The customer app's check, and a page refreshing itself, change nothing.
    expect((await admin('GET', '/api/admin/session')).json<AdminSessionState>().active).toBe(true);
    const idle = await ctx.app.inject({
      method: 'GET',
      url: '/api/admin/overview',
      headers: { origin: ORIGIN, 'x-mailora-idle': '1' },
      cookies: { [COOKIE]: t.cookie, [ADMIN_COOKIE]: (await adminCookieOf(t))! },
    });
    expect(idle.statusCode).toBe(200);
    expect((await adminRow(t.userId)).expires_at.getTime()).toBe(before);
    // Using the portal does.
    expect((await admin('GET', '/api/admin/overview')).statusCode).toBe(200);
    expect((await adminRow(t.userId)).expires_at.getTime()).toBeGreaterThan(before + 20 * 60_000);
  });

  it('ends at 8 hours and with the ordinary session, and a stolen cookie touches nothing', async () => {
    const { t, admin } = await anAdmin();
    const row = await adminRow(t.userId);
    // Someone else's session with this admin cookie: refused, and the victim's
    // admin session is not kept alive by it.
    await ctx.owner.query(`update admin_sessions set expires_at = now() + interval '5 minutes'`);
    const before = (await adminRow(t.userId)).expires_at.getTime();
    const other = await tenant(ctx, 'Mallory');
    const stolen = adminApi(other.cookie, (await adminCookieOf(t))!);
    expect(errorOf(await stolen('GET', '/api/admin/overview')).code).toBe('ADMIN_SESSION_REQUIRED');
    expect((await adminRow(t.userId)).expires_at.getTime()).toBe(before);

    // In the database too: the token works only with the session it was opened from.
    const asApp = (sessionId: string) =>
      ctx.database.pool.query(
        `select set_config('mailora.admin_session', $1, false), app_admin_overview($2)`,
        [sessionId, row.id],
      );
    await expect(asApp('another-session')).rejects.toThrow(/admin:SESSION_INVALID/);

    await ctx.owner.query(
      `update admin_sessions set absolute_expires_at = now() - interval '1 second'`,
    );
    expect(errorOf(await admin('GET', '/api/admin/overview')).code).toBe('ADMIN_SESSION_REQUIRED');
    await ctx.owner.query(
      `update admin_sessions set absolute_expires_at = now() + interval '1 hour'`,
    );
    expect((await admin('GET', '/api/admin/overview')).statusCode).toBe(200);
    // The ordinary session expiring ends the admin session with it.
    await ctx.owner.query(
      `update sessions set expires_at = now() - interval '1 second' where id = $1`,
      [row.session_id],
    );
    await expect(asApp(row.session_id)).rejects.toThrow(/admin:SESSION_INVALID/);
  });

  it('records the address of each request, not the one the session opened from', async () => {
    const t = await tenant(ctx, 'Root');
    const secret = await makeAdmin(t);
    const opened = await ctx.app.inject({
      method: 'POST',
      url: '/api/admin/session',
      headers: { origin: ORIGIN },
      remoteAddress: '203.0.113.10',
      cookies: { [COOKIE]: t.cookie },
      payload: { code: codeFor(secret) },
    });
    expect(opened.statusCode, opened.body).toBe(200);
    const token = opened.cookies.find((c) => c.name === ADMIN_COOKIE)!.value;
    const other = await tenant(ctx, 'Alice');
    await ctx.app.inject({
      method: 'GET',
      url: `/api/admin/organisations/${other.orgId}`,
      headers: { origin: ORIGIN },
      remoteAddress: '198.51.100.7',
      cookies: { [COOKIE]: t.cookie, [ADMIN_COOKIE]: token },
    });
    const { rows } = await ctx.owner.query(
      `select action, host(ip_address) as ip from audit_logs
       where action in ('admin.signed_in', 'admin.organisation_viewed') order by id`,
    );
    expect(rows).toEqual([
      { action: 'admin.signed_in', ip: '203.0.113.10' },
      { action: 'admin.organisation_viewed', ip: '198.51.100.7' },
    ]);
  });

  it('wants a reason for every change', async () => {
    const { t, admin } = await anAdmin();
    const other = await tenant(ctx, 'Alice');
    const plans = (await admin('GET', '/api/admin/plans')).json<{ data: AdminPlan[] }>().data;
    const starter = plans.find((p) => p.key === 'starter')!;
    const { reason: _ignored, ...noReason } = pick(starter);
    const attempts: Array<[string, string, Record<string, unknown>]> = [
      ['POST', `/api/admin/organisations/${other.orgId}/status`, { status: 'suspended' }],
      ['POST', `/api/admin/organisations/${other.orgId}/plan`, { planKey: 'starter', reason: 'x' }],
      ['POST', `/api/admin/organisations/${other.orgId}/domains/${t.orgId}/release`, {}],
      ['POST', `/api/admin/users/${other.userId}/lock`, { locked: true }],
      ['POST', `/api/admin/users/${other.userId}/sign-out`, { reason: ' ' }],
      ['PUT', '/api/admin/plans/starter', noReason],
      ['PUT', '/api/admin/settings/signups', { value: { enabled: false } }],
    ];
    for (const [method, url, body] of attempts) {
      const res = await admin(method as 'POST' | 'PUT', url, body);
      expect(res.statusCode, `${method} ${url}`).toBe(400);
      expect(errorOf(res).fieldErrors).toHaveProperty('reason');
    }
    const searched = await admin('GET', `/api/admin/users?search=${encodeURIComponent('a_%')}`);
    expect(searched.json<AdminPage<AdminUserRow>>().data).toEqual([]);
    const views = await ctx.owner.query(
      `select metadata from audit_logs where action = 'admin.users_viewed' order by id`,
    );
    expect(views.rows).toEqual([{ metadata: { search: 'a_%' } }]);
  });

  it('never releases a domain that verifies or did in the last 30 days', async () => {
    const { admin } = await anAdmin();
    const t = await tenant(ctx, 'Alice');
    const insert = async (
      domain: string,
      dkim: string,
      provider: string,
      verifiedDaysAgo: number | null,
    ) =>
      (
        await ctx.owner.query<{ id: string }>(
          `insert into sending_domains (organisation_id, domain, dkim_selector, dkim_public_key, dkim_private_key_enc,
             dkim_status, provider_status, verified_at)
           values ($1, $2, 'mlr1', 'pk', 'enc', $3, $4,
                   case when $5::int is null then null else now() - make_interval(days => $5::int) end)
           returning id`,
          [t.orgId, domain, dkim, provider, verifiedDaysAgo],
        )
      ).rows[0]!.id;
    const release = (id: string) =>
      admin('POST', `/api/admin/organisations/${t.orgId}/domains/${id}/release`, {
        reason: 'Taken over',
      });
    // Over SMTP the provider is not_applicable: DKIM alone decides.
    const smtp = await insert('smtp.example', 'verified', 'not_applicable', 1);
    expect(errorOf(await release(smtp)).code).toBe('DOMAIN_VERIFIED');
    // A DNS failure on a domain that verified yesterday is not a release.
    const blip = await insert('blip.example', 'error', 'verified', 1);
    expect(errorOf(await release(blip)).code).toBe('DOMAIN_VERIFIED');
    // Abandoned: not verified for over 30 days.
    const gone = await insert('gone.example', 'not_found', 'verified', 40);
    expect((await release(gone)).statusCode).toBe(204);
  });

  it('refuses a hand-assigned plan over a cancelled-but-paid or past-due subscription', async () => {
    const { admin } = await anAdmin();
    const t = await freeTenant('Alice');
    for (const status of ['non_renewing', 'past_due']) {
      await ctx.owner.query(
        `insert into organisation_subscriptions (organisation_id, plan_key, status, provider, current_period_end)
         values ($1, 'starter', $2, 'paystack', now() + interval '10 days')
         on conflict (organisation_id) do update set status = excluded.status`,
        [t.orgId, status],
      );
      const res = await admin('POST', `/api/admin/organisations/${t.orgId}/plan`, {
        planKey: 'business',
        reason: 'Upgrade by hand',
      });
      expect(errorOf(res).code, status).toBe('PROVIDER_SUBSCRIPTION_LIVE');
    }
  });

  it('stops a paying organisation renewing when it is suspended', async () => {
    const { admin } = await anAdmin();
    const t = await freeTenant('Alice');
    await ctx.owner.query(
      `insert into organisation_subscriptions (organisation_id, plan_key, status, provider,
         provider_subscription_code, provider_email_token, current_period_end)
       values ($1, 'starter', 'active', 'fake', 'SUB_x', 'tok_x', now() + interval '10 days')`,
      [t.orgId],
    );
    const res = await admin('POST', `/api/admin/organisations/${t.orgId}/status`, {
      status: 'suspended',
      reason: 'Abuse',
    });
    expect(res.json()).toEqual({ billing: 'renewal_stopped' });
    const sub = await ctx.owner.query(
      'select status from organisation_subscriptions where organisation_id = $1',
      [t.orgId],
    );
    expect(sub.rows[0]).toEqual({ status: 'non_renewing' });
  });

  it('enrols nobody while suspended, and does not catch up afterwards', async () => {
    const { admin } = await anAdmin();
    /** An organisation with a date automation due for one contact today. */
    const withBirthday = async (name: string) => {
      const t = await tenant(ctx, name);
      const q = async (text: string, values: unknown[]) =>
        (await ctx.owner.query<{ id: string }>(text, values)).rows[0]?.id;
      const fieldId = await q(
        `insert into custom_fields (organisation_id, label, key, type)
         values ($1, 'Birthday', 'birthday', 'date') returning id`,
        [t.orgId],
      );
      const audienceId = await q(
        `insert into audiences (organisation_id, name) values ($1, 'All') returning id`,
        [t.orgId],
      );
      const contactId = await q(
        `insert into contacts (organisation_id, email, attributes)
         values ($1, 'bday@example.com', $2) returning id`,
        [t.orgId, JSON.stringify({ [fieldId!]: new Date().toISOString().slice(0, 10) })],
      );
      await q(
        `insert into audience_memberships (organisation_id, audience_id, contact_id, status, source)
         values ($1, $2, $3, 'subscribed', 'manual')`,
        [t.orgId, audienceId, contactId],
      );
      const trigger = JSON.stringify({ type: 'date', fieldId, yearly: false, offsetDays: 0 });
      const graph = JSON.stringify({
        start: 'n1',
        nodes: [{ id: 'n1', type: 'wait', config: { amount: 1, unit: 'hours' }, next: null }],
      });
      await q(
        `insert into automations (organisation_id, name, status, audience_id, trigger, graph,
           published_trigger, published_graph, activated_at)
         values ($1, 'Birthday', 'active', $2, $3, $4, $3, $4, now())`,
        [t.orgId, audienceId, trigger, graph],
      );
      return t;
    };
    const runs = async (orgId: string) =>
      (
        await ctx.owner.query(
          'select count(*)::int as n from automation_runs where organisation_id = $1',
          [orgId],
        )
      ).rows[0].n;
    const active = await withBirthday('Alice');
    const suspended = await withBirthday('Bob');
    await admin('POST', `/api/admin/organisations/${suspended.orgId}/status`, {
      status: 'suspended',
      reason: 'Abuse',
    });
    await handleAutomationSweep(ctx.database.db);
    expect(await runs(active.orgId)).toBe(1);
    expect(await runs(suspended.orgId)).toBe(0);
    await admin('POST', `/api/admin/organisations/${suspended.orgId}/status`, {
      status: 'active',
      reason: 'Cleared',
    });
    // Today was swept while suspended: the birthday is not caught up on.
    await handleAutomationSweep(ctx.database.db);
    expect(await runs(suspended.orgId)).toBe(0);
  });

  it('keeps at most 60 errors a minute, and never fails the caller', async () => {
    const t = await tenant(ctx, 'Alice');
    // `worker` errors are recorded by no other test in this file, so its budget is fresh.
    for (let i = 0; i < 70; i++) {
      await recordPlatformError(ctx.database.db, { source: 'worker', code: `E${i}` });
    }
    const kept = await ctx.owner.query(
      `select count(*)::int as n from platform_errors where source = 'worker'`,
    );
    expect(kept.rows[0].n).toBe(60);
    // A database that is itself failing: nothing thrown.
    const broken = {
      insert: () => ({
        values: () => Promise.reject(new Error('down')),
      }),
    } as unknown as typeof ctx.database.db;
    await expect(
      recordPlatformError(broken, { source: 'billing', code: 'x' }),
    ).resolves.toBeUndefined();
    // Billing's logged errors keep the organisation and a payment reference, nothing else.
    const lines: string[] = [];
    const log = recordingLog(
      { warn: () => {}, error: (_o, m) => lines.push(m) },
      ctx.database.db,
      'billing',
    );
    log.error(
      { organisationId: t.orgId, reference: 'mlr-abc_123', email: 'a@b.c' },
      'Checkout failed',
    );
    log.error({ reference: 'not a reference; drop table' }, 'Odd reference');
    await new Promise((r) => setTimeout(r, 100));
    const rows = await ctx.owner.query(
      `select message, organisation_id from platform_errors where source = 'billing' order by id`,
    );
    expect(rows.rows).toEqual([
      { message: 'Checkout failed (reference mlr-abc_123)', organisation_id: t.orgId },
      { message: 'Odd reference', organisation_id: null },
    ]);
    expect(lines).toEqual(['Checkout failed', 'Odd reference']);
  });

  it('sends a warning again at once when it turns critical', async () => {
    const warn = { key: 'memory', level: 'warning', message: 'Low' };
    const crit = { key: 'memory', level: 'critical', message: 'Very low' };
    expect(await claimAlertSlots(ctx.database.db, [warn])).toEqual([warn]);
    expect(await claimAlertSlots(ctx.database.db, [warn])).toEqual([]);
    expect(await claimAlertSlots(ctx.database.db, [crit])).toEqual([crit]);
    // Back down to a warning soon after: the critical email covered it.
    await ctx.owner.query(
      `update platform_alert_state set last_sent_at = now() - interval '7 hours' where key = 'memory:warning'`,
    );
    expect(await claimAlertSlots(ctx.database.db, [warn])).toEqual([]);
  });
});

/** The admin cookie value `t` holds, read back from a fresh code entry. */
async function adminCookieOf(t: Tenant): Promise<string | undefined> {
  return lastAdminCookie.get(t.userId);
}
