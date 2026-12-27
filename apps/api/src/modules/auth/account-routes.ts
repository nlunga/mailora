import type { FastifyInstance } from 'fastify';
import { and, eq, isNull, sql } from 'drizzle-orm';
import {
  passwordResetConfirmSchema,
  passwordResetRequestSchema,
  verifyEmailSchema,
} from '@mailora/shared';
import { sessions, userTokens, users } from '../../db/schema/index.js';
import { enqueuePlatformEmailAfterCommit } from '../../jobs/queue.js';
import { recordAudit } from '../../lib/audit.js';
import { AppError, parseInput } from '../../lib/errors.js';
import { clearSessionCookie, clientMeta, requireAuth, userRateLimitKey } from '../../lib/http.js';
import { hashPassword } from './password.js';
import { cancelPendingEmailChange } from './email-change.js';
import { consumeUserToken, isUsableUserToken } from './tokens.js';

const invalidLink = () =>
  new AppError(400, 'TOKEN_INVALID', 'This link is invalid or has expired. Request a new one.');

/** Email verification and password reset. Tokens arrive in JSON bodies, never URLs. */
export async function accountRoutes(app: FastifyInstance): Promise<void> {
  // Anonymous endpoints share the per-IP auth limit; per-account caps below
  // (resetThrottle) stop the reset form being used to flood an inbox.
  const perIp = {
    config: { rateLimit: { max: app.config.AUTH_RATE_LIMIT_PER_MINUTE, timeWindow: '1 minute' } },
  };

  app.post('/api/auth/verify-email', perIp, async (request) => {
    const { token } = parseInput(verifyEmailSchema, request.body);
    const userId = await app.db.transaction(async (tx) => {
      const id = await consumeUserToken(tx, token, 'email_verification');
      if (!id) return null;
      await tx
        .update(users)
        .set({
          emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, now())`,
          updatedAt: new Date(),
        })
        .where(eq(users.id, id));
      await recordAudit(tx, {
        organisationId: null,
        actorUserId: id,
        action: 'auth.email_verified',
        ipAddress: clientMeta(request).ipAddress,
      });
      return id;
    });
    if (!userId) throw invalidLink();
    return { status: 'verified' };
  });

  app.post(
    '/api/auth/verify-email/resend',
    { config: { rateLimit: { max: 5, timeWindow: '1 hour', keyGenerator: userRateLimitKey } } },
    async (request, reply) => {
      const auth = await requireAuth(request);
      if (auth.user.emailVerified) return { status: 'already_verified' };
      await enqueuePlatformEmailAfterCommit(
        app.jobs,
        { kind: 'verify-email', userId: auth.user.id },
        request.log,
      );
      reply.code(202);
      return { status: 'sent' };
    },
  );

  app.post('/api/auth/password-reset/request', perIp, async (request, reply) => {
    const { email } = parseInput(passwordResetRequestSchema, request.body);
    // Always the same answer, whether or not the account exists.
    reply.code(202);
    const response = { status: 'sent' as const };

    const { perRequester, perAccount } = app.resetThrottle;
    const requesterKey = `${email}|${request.ip}`;
    if (
      perRequester.retryAfterSeconds(requesterKey) > 0 ||
      perAccount.retryAfterSeconds(email) > 0
    ) {
      return response;
    }
    perRequester.recordFailure(requesterKey);
    perAccount.recordFailure(email);

    const [user] = await app.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);
    if (user) {
      await recordAudit(app.db, {
        organisationId: null,
        actorUserId: user.id,
        action: 'auth.password_reset_requested',
        ipAddress: clientMeta(request).ipAddress,
      });
      await enqueuePlatformEmailAfterCommit(
        app.jobs,
        { kind: 'password-reset', userId: user.id },
        request.log,
      );
    }
    return response;
  });

  app.post('/api/auth/password-reset/confirm', perIp, async (request, reply) => {
    const { token, password } = parseInput(passwordResetConfirmSchema, request.body);
    // Reject unusable links before spending Argon2 time on an anonymous request.
    if (!(await isUsableUserToken(app.db, token, 'password_reset'))) throw invalidLink();
    const passwordHash = await hashPassword(password);
    const user = await app.db.transaction(async (tx) => {
      const userId = await consumeUserToken(tx, token, 'password_reset');
      if (!userId) return null;
      const [updated] = await tx
        .update(users)
        // Receiving the reset email also proves ownership of the address.
        .set({
          passwordHash,
          emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, now())`,
          updatedAt: new Date(),
        })
        .where(eq(users.id, userId))
        .returning({ id: users.id, email: users.email });
      // Sign out everywhere and void any other outstanding reset links.
      await tx.delete(sessions).where(eq(sessions.userId, userId));
      await tx
        .delete(userTokens)
        .where(
          and(
            eq(userTokens.userId, userId),
            eq(userTokens.purpose, 'password_reset'),
            isNull(userTokens.usedAt),
          ),
        );
      // A change of address requested meanwhile stops too (AUD-389).
      await cancelPendingEmailChange(tx, userId);
      // A sign-in started with the old password ends, and the wrong-code limit
      // clears: whoever was guessing codes no longer has the password.
      await tx.execute(sql`select app_mfa_password_reset(${userId})`);
      await recordAudit(tx, {
        organisationId: null,
        actorUserId: userId,
        action: 'auth.password_reset',
        ipAddress: clientMeta(request).ipAddress,
      });
      return updated ?? null;
    });
    if (!user) throw invalidLink();

    app.loginThrottle.reset(user.email);
    await enqueuePlatformEmailAfterCommit(
      app.jobs,
      { kind: 'password-changed', userId: user.id },
      request.log,
    );
    clearSessionCookie(reply);
    return { status: 'password_changed' };
  });
}
