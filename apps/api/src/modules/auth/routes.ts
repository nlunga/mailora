import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { asc, eq, sql } from 'drizzle-orm';
import {
  loginSchema,
  permissionsFor,
  registerSchema,
  type MeResponse,
  type MfaRequiredResponse,
} from '@mailora/shared';
import { memberships, users } from '../../db/schema/index.js';
import { withTenant } from '../../db/tenant.js';
import { recordAudit } from '../../lib/audit.js';
import { enqueuePlatformEmailAfterCommit } from '../../jobs/queue.js';
import { AppError, isUniqueViolation, parseInput } from '../../lib/errors.js';
import {
  clearSessionCookie,
  clientMeta,
  getAuth,
  requireAuth,
  setSessionCookie,
} from '../../lib/http.js';
import {
  createOrganisationWithOwner,
  listOrganisationsForUser,
  listSuspendedOrganisationsForUser,
} from '../organisations/service.js';
import { startMfaChallenge } from './mfa.js';
import { hashPassword, verifyAgainstDummy, verifyPassword } from './password.js';
import { createSession, deleteSession, resolveSession, type AuthContext } from './sessions.js';

export async function buildMeResponse(
  app: FastifyInstance,
  auth: AuthContext,
): Promise<MeResponse> {
  // User-only context: the session's stored organisation may be stale (the
  // membership could have been removed), so it must not widen RLS visibility.
  const { organisations, suspended } = await withTenant(
    app.db,
    { organisationId: null, userId: auth.user.id },
    async (tx) => ({
      organisations: await listOrganisationsForUser(tx, auth.user.id),
      suspended: await listSuspendedOrganisationsForUser(tx, auth.user.id),
    }),
  );
  const active = organisations.find((o) => o.id === auth.activeOrganisationId);
  return {
    user: auth.user,
    organisations,
    activeOrganisation: active ? { ...active, permissions: permissionsFor(active.role) } : null,
    ...(suspended.length > 0 ? { suspendedOrganisations: suspended } : {}),
  };
}

export async function authRoutes(app: FastifyInstance): Promise<void> {
  const authRateLimit = {
    rateLimit: { max: app.config.AUTH_RATE_LIMIT_PER_MINUTE, timeWindow: '1 minute' },
  };

  app.post('/api/auth/register', { config: authRateLimit }, async (request, reply) => {
    const input = parseInput(registerSchema, request.body);
    if (!(await app.platformSettings.get()).signups.enabled) {
      throw new AppError(403, 'SIGNUPS_CLOSED', 'New accounts cannot be created right now.');
    }
    const meta = clientMeta(request);
    const passwordHash = await hashPassword(input.password);
    const previous = await getAuth(request);

    let result: { userId: string; session: { token: string; expiresAt: Date } };
    try {
      result = await app.db.transaction(async (tx) => {
        // Registering while signed in replaces that session; do not leave it valid.
        if (previous) await deleteSession(tx, previous.sessionId);
        const [user] = await tx
          .insert(users)
          .values({ email: input.email, name: input.name, passwordHash })
          .returning({ id: users.id });
        if (!user) throw new Error('User insert returned no row');
        const organisation = await createOrganisationWithOwner(tx, {
          name: input.organisationName,
          userId: user.id,
          ipAddress: meta.ipAddress,
        });
        await recordAudit(tx, {
          organisationId: organisation.id,
          actorUserId: user.id,
          action: 'auth.registered',
          targetType: 'user',
          targetId: user.id,
          ipAddress: meta.ipAddress,
        });
        const session = await createSession(tx, {
          userId: user.id,
          activeOrganisationId: organisation.id,
          ttlDays: app.config.SESSION_TTL_DAYS,
          absoluteTtlDays: app.config.SESSION_ABSOLUTE_TTL_DAYS,
          ...meta,
        });
        return { userId: user.id, session };
      });
    } catch (err) {
      if (isUniqueViolation(err, 'users_email_key')) {
        throw new AppError(409, 'EMAIL_TAKEN', 'An account with this email already exists.', {
          email: ['An account with this email already exists.'],
        });
      }
      throw err;
    }

    // After commit: the worker mints the token and sends the verification email.
    await enqueuePlatformEmailAfterCommit(
      app.jobs,
      { kind: 'verify-email', userId: result.userId },
      request.log,
    );

    setSessionCookie(reply, result.session.token, result.session.expiresAt);
    reply.code(201);
    return buildMeResponse(app, await sessionFromToken(app, result.session.token));
  });

  app.post('/api/auth/login', { config: authRateLimit }, async (request, reply) => {
    const input = parseInput(loginSchema, request.body);
    const meta = clientMeta(request);

    // Per-account throttle (per-IP limits alone are defeated by rotating IPs).
    // Checked before any lookup so the response does not depend on whether
    // the account exists.
    const retryAfter = app.loginThrottle.retryAfterSeconds(input.email);
    if (retryAfter > 0) {
      reply.header('retry-after', String(retryAfter));
      throw new AppError(
        429,
        'RATE_LIMITED',
        `Too many failed attempts for this account. Try again in ${Math.ceil(retryAfter / 60)} minutes.`,
      );
    }

    // The app role cannot read password hashes in bulk (AUD-022); fetch exactly one.
    const credentials = await app.db.execute<{ user_id: string; password_hash: string }>(
      sql`select user_id, password_hash from app_credentials_for_email(${input.email})`,
    );
    const row = credentials.rows[0];
    const user = row ? { id: row.user_id, passwordHash: row.password_hash } : undefined;

    const valid = user
      ? await verifyPassword(user.passwordHash, input.password)
      : await verifyAgainstDummy(input.password);

    if (!user || !valid) {
      app.loginThrottle.recordFailure(input.email);
      if (user) {
        await recordAudit(app.db, {
          organisationId: null,
          actorUserId: user.id,
          action: 'auth.login_failed',
          ipAddress: meta.ipAddress,
        });
      }
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');
    }

    app.loginThrottle.reset(input.email);

    // Locked by a platform administrator (ADR-0017). Said only after the
    // password is proven, so it confirms nothing to anyone else.
    const [account] = await app.db
      .select({ lockedAt: users.lockedAt, mfaEnabledAt: users.mfaEnabledAt })
      .from(users)
      .where(eq(users.id, user.id))
      .limit(1);
    if (account?.lockedAt) {
      throw new AppError(403, 'ACCOUNT_LOCKED', 'This account is locked. Contact support.');
    }

    // Two-factor sign-in (slice 22b): no session yet, only a short-lived
    // challenge; POST /api/auth/mfa finishes with a code.
    if (account?.mfaEnabledAt) {
      await app.db.transaction(async (tx) => {
        await startMfaChallenge(tx, reply, user.id);
        await recordAudit(tx, {
          organisationId: null,
          actorUserId: user.id,
          action: 'auth.mfa_challenged',
          ipAddress: meta.ipAddress,
        });
      });
      return { status: 'mfa_required' } satisfies MfaRequiredResponse;
    }

    return openSession(app, request, reply, user.id);
  });

  app.post('/api/auth/logout', async (request, reply) => {
    const auth = await getAuth(request);
    if (auth) {
      await app.db.transaction(async (tx) => {
        await deleteSession(tx, auth.sessionId);
        await recordAudit(tx, {
          organisationId: null,
          actorUserId: auth.user.id,
          action: 'auth.logout',
          ipAddress: clientMeta(request).ipAddress,
        });
      });
    }
    clearSessionCookie(reply);
    reply.code(204);
    return reply.send();
  });

  app.get('/api/auth/me', async (request) => {
    const auth = await requireAuth(request);
    return buildMeResponse(app, auth);
  });
}

/**
 * Sign the user in: replace any session the browser already had (never reuse
 * one from before authentication), audit, set the cookie, answer with /me.
 */
export async function openSession(
  app: FastifyInstance,
  request: FastifyRequest,
  reply: FastifyReply,
  userId: string,
  auditMetadata?: Record<string, unknown>,
): Promise<MeResponse> {
  const meta = clientMeta(request);
  const previous = await getAuth(request);
  const session = await withTenant(app.db, { organisationId: null, userId }, async (tx) => {
    if (previous) await deleteSession(tx, previous.sessionId);
    const [first] = await tx
      .select({ organisationId: memberships.organisationId })
      .from(memberships)
      .where(eq(memberships.userId, userId))
      .orderBy(asc(memberships.createdAt))
      .limit(1);
    await recordAudit(tx, {
      organisationId: null,
      actorUserId: userId,
      action: 'auth.login',
      ipAddress: meta.ipAddress,
      ...(auditMetadata ? { metadata: auditMetadata } : {}),
    });
    return createSession(tx, {
      userId,
      activeOrganisationId: first?.organisationId ?? null,
      ttlDays: app.config.SESSION_TTL_DAYS,
      absoluteTtlDays: app.config.SESSION_ABSOLUTE_TTL_DAYS,
      ...meta,
    });
  });
  setSessionCookie(reply, session.token, session.expiresAt);
  return buildMeResponse(app, await sessionFromToken(app, session.token));
}

/** Load the session just created so the response reflects exactly what was stored. */
async function sessionFromToken(app: FastifyInstance, token: string): Promise<AuthContext> {
  const auth = await resolveSession(app.db, token, app.config.SESSION_TTL_DAYS);
  if (!auth) throw new Error('Session not found immediately after creation');
  return auth;
}
