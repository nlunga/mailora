/**
 * The platform admin API (ADR-0017), under /api/admin. Every route needs an
 * admin session, and every read or change of platform data goes through a
 * SECURITY DEFINER function that checks that session again and writes the
 * audit record. Customer content (contacts, email content, form answers) is
 * not reachable from here at all.
 */
import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  adminCodeSchema,
  assignPlanSchema,
  liveEmailOnSchema,
  organisationStatusSchema,
  reasonSchema,
  updatePlanSchema,
  userLockSchema,
  PLAN_KEYS,
  type AdminAuditEntry,
  type AdminErrorEntry,
  type AdminOrganisationRow,
  type AdminPage,
  type AdminPlan,
  type AdminSessionState,
  type AdminUserRow,
  type LiveEmailStatus,
  type LiveEmailWindow,
  type OrganisationStatusResult,
  updateSettingSchema,
} from '@mailora/shared';
import { AppError, parseInput } from '../../lib/errors.js';
import { clientMeta, requireAuth } from '../../lib/http.js';
import { recordAudit } from '../../lib/audit.js';
import { hashToken } from '../auth/sessions.js';
import { loadPlans } from '../billing/entitlements.js';
import { cancelSubscription, type BillingDeps } from '../billing/service.js';
import { withTenant } from '../../db/tenant.js';
import {
  enqueuePlatformEmailAfterCommit,
  QUEUES,
  type CampaignDeliveryJob,
  type DomainRemoveJob,
} from '../../jobs/queue.js';
import { transactionExecutor } from '../../jobs/tx-executor.js';
import { SETTING_SCHEMAS, type SettingKey } from '../platform/settings.js';
import { collectSnapshot } from './monitoring.js';
import {
  adminCookieName,
  clearAdminCookie,
  requireAdmin,
  runAdminSql,
  setAdminCookie,
} from './session.js';

const idParams = z.object({ id: z.string().uuid() });
const domainParams = z.object({ id: z.string().uuid(), domainId: z.string().uuid() });
const planParams = z.object({ key: z.enum(PLAN_KEYS) });
const settingParams = z.object({ key: z.enum(['maintenance', 'announcement', 'signups']) });

const listQuery = z.object({
  search: z
    .string()
    .trim()
    .max(200)
    .optional()
    .transform((v) => v || undefined),
  status: z.enum(['active', 'suspended']).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const auditQuery = z.object({
  organisationId: z.string().uuid().optional(),
  platformOnly: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

/** Keyset cursor `createdAt|id`, opaque to the client. */
function encodeCursor(createdAt: Date | string, id: string): string {
  return Buffer.from(`${new Date(createdAt).toISOString()}|${id}`).toString('base64url');
}
function decodeCursor(cursor: string | undefined): { createdAt: string; id: string } | null {
  if (!cursor) return null;
  const [createdAt, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  if (!createdAt || !id || Number.isNaN(Date.parse(createdAt)) || !/^[0-9a-f-]{36}$/i.test(id)) {
    throw new AppError(400, 'VALIDATION_FAILED', 'Invalid cursor.');
  }
  return { createdAt, id };
}

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

/** The answer to an authenticator code the database did not accept. */
function codeRefused(outcome: string | undefined): AppError {
  if (outcome === 'throttled') {
    return new AppError(429, 'RATE_LIMITED', 'Too many wrong codes. Try again in 15 minutes.');
  }
  return new AppError(
    401,
    'INVALID_CODE',
    outcome === 'used'
      ? 'That code was already used. Wait for the next one.'
      : 'That code is not right. Check the time on your phone.',
  );
}

/** Campaigns that suspension paused carry on where they stopped. */
async function resumeSuspendedCampaigns(app: FastifyInstance, organisationId: string) {
  await withTenant(app.db, { organisationId, userId: null }, async (tx) => {
    const resumed = (
      await tx.execute<{ id: string }>(sql`
        update campaigns
        set status = 'sending', paused_at = null, pause_reason = null, pause_cause = null,
            updated_at = now()
        where organisation_id = ${organisationId} and status = 'paused' and pause_cause = 'suspended'
        returning id`)
    ).rows;
    for (const { id } of resumed) {
      await recordAudit(tx, {
        organisationId,
        actorUserId: null,
        action: 'campaign.resumed',
        targetType: 'campaign',
        targetId: id,
        metadata: { automatic: true, cause: 'suspended' },
      });
      const job: CampaignDeliveryJob = { organisationId, campaignId: id };
      await app.jobs.send(QUEUES.campaignDelivery.name, job, {
        singletonKey: id,
        db: transactionExecutor(tx),
      });
    }
  });
}

/**
 * A suspended organisation's members cannot reach billing, so suspension
 * stops a live Paystack subscription renewing (ADR-0017): nobody is charged
 * for a service they are locked out of. The plan lasts to the end of its
 * period, and the owner can keep it ("Keep my plan") after reactivation.
 */
async function stopRenewal(
  app: FastifyInstance,
  billing: BillingDeps,
  organisationId: string,
  adminUserId: string,
  request: FastifyRequest,
): Promise<OrganisationStatusResult['billing']> {
  const [sub] = await withTenant(
    app.db,
    { organisationId, userId: null },
    async (tx) =>
      (
        await tx.execute<{ status: string; provider: string; pending_plan_key: string | null }>(
          sql`select status, provider, pending_plan_key from organisation_subscriptions
              where organisation_id = ${organisationId}`,
        )
      ).rows,
  );
  const live =
    sub &&
    sub.provider !== 'manual' &&
    (sub.status === 'active' ||
      sub.status === 'past_due' ||
      (sub.status === 'non_renewing' && sub.pending_plan_key !== null));
  if (!live) return 'none';
  try {
    await cancelSubscription(billing, app.db, {
      organisationId,
      userId: adminUserId,
      ipAddress: clientMeta(request).ipAddress,
    });
    return 'renewal_stopped';
  } catch (err) {
    request.log.warn(
      { err, organisationId },
      'suspension could not stop the subscription renewing',
    );
    return 'failed';
  }
}

export function adminRoutes(billing: BillingDeps) {
  return async (app: FastifyInstance): Promise<void> => registerAdminRoutes(app, billing);
}

async function registerAdminRoutes(app: FastifyInstance, billing: BillingDeps): Promise<void> {
  const adminLimit = { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };

  app.get('/api/admin/session', async (request): Promise<AdminSessionState> => {
    const auth = await requireAuth(request);
    const [admin] = (
      await app.db.execute<{ is_admin: boolean }>(
        sql`select app_admin_is_admin(${auth.user.id}) as is_admin`,
      )
    ).rows;
    if (!admin?.is_admin) return { isAdmin: false, active: false, expiresAt: null };
    const raw = request.cookies[adminCookieName(app.config)];
    if (!raw) return { isAdmin: true, active: false, expiresAt: null };
    try {
      // Asking is not activity: the customer app asks on every page.
      const [row] = await runAdminSql<{ user_id: string; session_id: string; expires_at: Date }>(
        request,
        auth.sessionId,
        sql`select * from app_admin_session_touch(${hashToken(raw)})`,
        { activity: false },
      );
      const active = !!row && row.user_id === auth.user.id && row.session_id === auth.sessionId;
      return { isAdmin: true, active, expiresAt: active ? iso(row!.expires_at) : null };
    } catch {
      return { isAdmin: true, active: false, expiresAt: null };
    }
  });

  app.post(
    '/api/admin/session',
    {
      config: { rateLimit: { max: app.config.AUTH_RATE_LIMIT_PER_MINUTE, timeWindow: '1 minute' } },
    },
    async (request, reply): Promise<AdminSessionState> => {
      const auth = await requireAuth(request);
      const { code } = parseInput(adminCodeSchema, request.body);
      const meta = clientMeta(request);
      const token = randomBytes(32).toString('base64url');
      // The database checks the code, counts wrong ones (five in 15 minutes per
      // administrator, then wait) and refuses a time step used before; the app
      // never sees the secret (ADR-0017).
      const [result] = await runAdminSql<{ outcome: string; session_expires_at: Date | null }>(
        request,
        auth.sessionId,
        sql`select * from app_admin_session_open(${auth.user.id}, ${auth.sessionId},
              ${hashToken(token)}, ${code}, ${meta.ipAddress ?? ''},
              ${meta.userAgent})`,
      );
      if (result?.outcome !== 'ok') throw codeRefused(result?.outcome);
      // The cookie outlives idle expiry; the database enforces both limits.
      setAdminCookie(reply, token, new Date(Date.now() + 8 * 3600_000));
      return { isAdmin: true, active: true, expiresAt: iso(result.session_expires_at) };
    },
  );

  app.delete('/api/admin/session', async (request, reply) => {
    const auth = await requireAuth(request);
    const raw = request.cookies[adminCookieName(app.config)];
    if (raw) {
      await runAdminSql(
        request,
        auth.sessionId,
        sql`select app_admin_session_close(${hashToken(raw)})`,
      );
    }
    clearAdminCookie(reply);
    reply.code(204);
  });

  app.get('/api/admin/overview', adminLimit, async (request) => {
    const { token, call } = await requireAdmin(request);
    const [row] = await call<{ o: unknown }>(sql`select app_admin_overview(${token}) as o`);
    return row?.o;
  });

  app.get('/api/admin/monitoring', adminLimit, async (request) => {
    await requireAdmin(request);
    return collectSnapshot(app.db, {
      processKind: 'api',
      provider: app.config.DELIVERY_PROVIDER,
      diskPath: app.config.MONITOR_DISK_PATH,
      pool: app.pg,
    });
  });

  app.get('/api/admin/sending', adminLimit, async (request) => {
    const { token, call } = await requireAdmin(request);
    const [row] = await call<{ s: unknown }>(sql`select app_admin_sending(${token}) as s`);
    return row?.s;
  });

  app.get(
    '/api/admin/errors',
    adminLimit,
    async (request): Promise<{ data: AdminErrorEntry[] }> => {
      const { token, call } = await requireAdmin(request);
      const rows = await call<{
        id: string;
        source: string;
        code: string;
        message: string | null;
        route: string | null;
        organisation_id: string | null;
        occurred_at: Date;
      }>(sql`select * from app_admin_errors(${token}, 100)`);
      return {
        data: rows.map((r) => ({
          id: Number(r.id),
          source: r.source,
          code: r.code,
          message: r.message,
          route: r.route,
          organisationId: r.organisation_id,
          occurredAt: iso(r.occurred_at)!,
        })),
      };
    },
  );

  app.get(
    '/api/admin/organisations',
    adminLimit,
    async (request): Promise<AdminPage<AdminOrganisationRow>> => {
      const { token, call } = await requireAdmin(request);
      const q = parseInput(listQuery, request.query);
      const after = decodeCursor(q.cursor);
      const rows = await call<{
        id: string;
        name: string;
        slug: string;
        status: 'active' | 'suspended';
        created_at: Date;
        plan_key: string;
        subscription_status: string | null;
        members: string;
        emails_this_month: number;
      }>(sql`select * from app_admin_organisations(${token}, ${q.search ?? null},
                     ${q.status ?? null}, ${after?.createdAt ?? null}::timestamptz,
                     ${after?.id ?? null}::uuid, ${q.limit + 1})`);
      const page = rows.slice(0, q.limit);
      const last = page[page.length - 1];
      return {
        data: page.map((r) => ({
          id: r.id,
          name: r.name,
          slug: r.slug,
          status: r.status,
          createdAt: iso(r.created_at)!,
          planKey: r.plan_key,
          subscriptionStatus: r.subscription_status,
          members: Number(r.members),
          emailsThisMonth: Number(r.emails_this_month),
        })),
        nextCursor: rows.length > q.limit && last ? encodeCursor(last.created_at, last.id) : null,
      };
    },
  );

  app.get('/api/admin/organisations/:id', adminLimit, async (request) => {
    const { token, call } = await requireAdmin(request);
    const { id } = parseInput(idParams, request.params);
    const [row] = await call<{ d: unknown }>(
      sql`select app_admin_organisation(${token}, ${id}) as d`,
    );
    return row?.d;
  });

  app.post(
    '/api/admin/organisations/:id/status',
    adminLimit,
    async (request): Promise<OrganisationStatusResult> => {
      const { auth, token, call } = await requireAdmin(request);
      const { id } = parseInput(idParams, request.params);
      const input = parseInput(organisationStatusSchema, request.body);
      await call(
        sql`select app_admin_set_organisation_status(${token}, ${id}, ${input.status}, ${input.reason})`,
      );
      if (input.status === 'active') {
        await resumeSuspendedCampaigns(app, id);
        return { billing: 'none' };
      }
      return { billing: await stopRenewal(app, billing, id, auth.user.id, request) };
    },
  );

  app.post('/api/admin/organisations/:id/plan', adminLimit, async (request, reply) => {
    const { token, call } = await requireAdmin(request);
    const { id } = parseInput(idParams, request.params);
    const input = parseInput(assignPlanSchema, request.body);
    await call(
      sql`select app_admin_assign_plan(${token}, ${id}, ${input.planKey}, ${input.reason})`,
    );
    reply.code(204);
  });

  /** AUD-173: free a domain an organisation never verified, and its provider identity. */
  app.post(
    '/api/admin/organisations/:id/domains/:domainId/release',
    adminLimit,
    async (request, reply) => {
      const { token, call } = await requireAdmin(request);
      const { id, domainId } = parseInput(domainParams, request.params);
      const input = parseInput(reasonSchema, request.body);
      const [released] = await call<{ domain: string; selector: string }>(
        sql`select * from app_admin_release_domain(${token}, ${id}, ${domainId}, ${input.reason})`,
      );
      if (released) {
        // The provider removes the identity only if it was registered under
        // this row's DKIM selector, so another owner's identity is safe.
        const job: DomainRemoveJob = { domain: released.domain, selector: released.selector };
        await app.jobs.send(QUEUES.domainRemove.name, job);
      }
      reply.code(204);
    },
  );

  app.get('/api/admin/users', adminLimit, async (request): Promise<AdminPage<AdminUserRow>> => {
    const { token, call } = await requireAdmin(request);
    const q = parseInput(listQuery, request.query);
    const after = decodeCursor(q.cursor);
    const rows = await call<{
      id: string;
      name: string;
      email: string;
      email_verified: boolean;
      locked: boolean;
      created_at: Date;
      organisations: string;
      last_seen_at: Date | null;
      is_admin: boolean;
      mfa_enabled: boolean;
    }>(sql`select * from app_admin_users(${token}, ${q.search ?? null},
                   ${after?.createdAt ?? null}::timestamptz, ${after?.id ?? null}::uuid, ${q.limit + 1})`);
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return {
      data: page.map((r) => ({
        id: r.id,
        name: r.name,
        email: r.email,
        emailVerified: r.email_verified,
        locked: r.locked,
        createdAt: iso(r.created_at)!,
        organisations: Number(r.organisations),
        lastSeenAt: iso(r.last_seen_at),
        isAdmin: r.is_admin,
        mfaEnabled: r.mfa_enabled,
      })),
      nextCursor: rows.length > q.limit && last ? encodeCursor(last.created_at, last.id) : null,
    };
  });

  app.post('/api/admin/users/:id/lock', adminLimit, async (request, reply) => {
    const { token, call } = await requireAdmin(request);
    const { id } = parseInput(idParams, request.params);
    const input = parseInput(userLockSchema, request.body);
    await call(
      sql`select app_admin_set_user_lock(${token}, ${id}, ${input.locked}, ${input.reason})`,
    );
    reply.code(204);
  });

  // Two-factor sign-in off for someone who lost their phone and their recovery
  // codes (slice 22b). Audited with the reason; the user is emailed.
  app.post('/api/admin/users/:id/mfa-reset', adminLimit, async (request, reply) => {
    const { token, call } = await requireAdmin(request);
    const { id } = parseInput(idParams, request.params);
    const input = parseInput(reasonSchema, request.body);
    await call(sql`select app_admin_reset_user_mfa(${token}, ${id}, ${input.reason})`);
    await enqueuePlatformEmailAfterCommit(
      app.jobs,
      { kind: 'mfa-changed', userId: id, change: 'reset-by-admin' },
      request.log,
    );
    reply.code(204);
  });

  app.post('/api/admin/users/:id/sign-out', adminLimit, async (request) => {
    const { token, call } = await requireAdmin(request);
    const { id } = parseInput(idParams, request.params);
    const input = parseInput(reasonSchema, request.body);
    const [row] = await call<{ n: number }>(
      sql`select app_admin_end_user_sessions(${token}, ${id}, ${input.reason}) as n`,
    );
    return { sessionsEnded: Number(row?.n ?? 0) };
  });

  app.get('/api/admin/plans', adminLimit, async (request): Promise<{ data: AdminPlan[] }> => {
    const { token, call } = await requireAdmin(request);
    const [overview] = await call<{ o: { plans: Record<string, number> } }>(
      sql`select app_admin_overview(${token}) as o`,
    );
    const plans = await withTenant(app.db, { organisationId: null, userId: null }, loadPlans);
    return {
      data: plans.map((p) => ({
        key: p.key,
        name: p.name,
        priceMinor: p.priceMinor,
        currency: p.currency,
        selfServe: p.selfServe,
        limits: p.limits,
        hasProviderPlan: p.priceMinor === 0 || !p.selfServe || p.paystackPlanCode !== null,
        subscribers: Number(overview?.o.plans[p.key] ?? 0),
      })),
    };
  });

  app.put('/api/admin/plans/:key', adminLimit, async (request, reply) => {
    const { token, call } = await requireAdmin(request);
    const { key } = parseInput(planParams, request.params);
    const input = parseInput(updatePlanSchema, request.body);
    await call(sql`select app_admin_update_plan(${token}, ${key}, ${input.name}, ${input.priceMinor},
              ${input.selfServe}, ${JSON.stringify(input.limits)}::jsonb, ${input.reason})`);
    reply.code(204);
  });

  app.get('/api/admin/settings', adminLimit, async (request) => {
    await requireAdmin(request);
    app.platformSettings.invalidate();
    return app.platformSettings.get();
  });

  app.put('/api/admin/settings/:key', adminLimit, async (request, reply) => {
    const { token, call } = await requireAdmin(request);
    const { key } = parseInput(settingParams, request.params);
    const input = parseInput(updateSettingSchema, request.body);
    const value = parseInput(SETTING_SCHEMAS[key as SettingKey], input.value);
    await call(
      sql`select app_admin_update_setting(${token}, ${key}, ${JSON.stringify(value)}::jsonb, ${input.reason})`,
    );
    app.platformSettings.invalidate();
    reply.code(204);
  });

  // ---- Real email from a staging server (ADR-0038) ----
  const liveEmailStatus = async (
    token: string,
    call: Awaited<ReturnType<typeof requireAdmin>>['call'],
  ): Promise<LiveEmailStatus> => {
    const { STAGING_LIVE_EMAIL: available, STAGING_LIVE_SMTP_HOST: relay } = app.config;
    if (!available) return { available, relay: null, active: false, window: null };
    const [row] = await call<{ s: { active: boolean; window: LiveEmailWindow | null } }>(
      sql`select app_admin_live_email(${token}) as s`,
    );
    return { available, relay: relay ?? null, active: row!.s.active, window: row!.s.window };
  };

  app.get('/api/admin/live-email', adminLimit, async (request) => {
    const { token, call } = await requireAdmin(request);
    return liveEmailStatus(token, call);
  });

  app.post(
    '/api/admin/live-email',
    {
      config: { rateLimit: { max: app.config.AUTH_RATE_LIMIT_PER_MINUTE, timeWindow: '1 minute' } },
    },
    async (request) => {
      const { token, call } = await requireAdmin(request);
      const input = parseInput(liveEmailOnSchema, request.body);
      if (!app.config.STAGING_LIVE_EMAIL) {
        throw new AppError(404, 'NOT_FOUND', 'Not found.');
      }
      if (!app.config.STAGING_LIVE_SMTP_HOST) {
        throw new AppError(
          409,
          'LIVE_EMAIL_NOT_SET_UP',
          'This server has no email provider for real email yet.',
        );
      }
      // The database checks the code and the length of the period itself.
      const [row] = await call<{ outcome: string }>(
        sql`select app_admin_live_email_open(${token}, ${input.code}, ${input.minutes}::integer,
              ${input.reason}) as outcome`,
      );
      if (row?.outcome !== 'ok') throw codeRefused(row?.outcome);
      return liveEmailStatus(token, call);
    },
  );

  // Turning off asks for nothing: it must never be hard.
  app.delete('/api/admin/live-email', adminLimit, async (request) => {
    const { token, call } = await requireAdmin(request);
    await call(sql`select app_admin_live_email_close(${token})`);
    return liveEmailStatus(token, call);
  });

  app.get('/api/admin/audit', adminLimit, async (request): Promise<{ data: AdminAuditEntry[] }> => {
    const { token, call } = await requireAdmin(request);
    const q = parseInput(auditQuery, request.query);
    const rows = await call<{
      id: string;
      organisation_id: string | null;
      organisation_name: string | null;
      actor_email: string | null;
      action: string;
      target_type: string | null;
      target_id: string | null;
      metadata: Record<string, unknown>;
      ip_address: string | null;
      is_platform_action: boolean;
      created_at: Date;
    }>(sql`select * from app_admin_audit(${token}, ${q.organisationId ?? null}::uuid,
                   ${q.platformOnly}, ${q.before ?? null}::bigint, ${q.limit})`);
    return {
      data: rows.map((r) => ({
        id: Number(r.id),
        organisationId: r.organisation_id,
        organisationName: r.organisation_name,
        actorEmail: r.actor_email,
        action: r.action,
        targetType: r.target_type,
        targetId: r.target_id,
        metadata: r.metadata,
        ipAddress: r.ip_address,
        isPlatformAction: r.is_platform_action,
        createdAt: iso(r.created_at)!,
      })),
    };
  });
}
