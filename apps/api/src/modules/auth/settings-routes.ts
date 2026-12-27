import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { and, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import {
  changeEmailSchema,
  changePasswordSchema,
  confirmEmailChangeSchema,
  updateProfileSchema,
} from '@mailora/shared';
import { sessions, userTokens, users } from '../../db/schema/index.js';
import { enqueuePlatformEmailAfterCommit } from '../../jobs/queue.js';
import { recordAudit } from '../../lib/audit.js';
import { AppError, isUniqueViolation, parseInput } from '../../lib/errors.js';
import { clientMeta, requireAuth, userRateLimitKey } from '../../lib/http.js';
import { hashPassword, verifyPassword } from './password.js';
import { buildMeResponse } from './routes.js';
import type { AuthContext } from './sessions.js';
import { cancelPendingEmailChange } from './email-change.js';
import { consumeEmailChangeToken } from './tokens.js';

/**
 * Account settings for the signed-in user (slice 22a, AUD-362): name,
 * password and email address. Changing the password or the address needs the
 * current password, so a session left open is not enough to take the account.
 */
export async function settingsRoutes(app: FastifyInstance): Promise<void> {
  const perUser = (max: number, timeWindow: string) => ({
    config: { rateLimit: { max, timeWindow, keyGenerator: userRateLimitKey } },
  });

  /**
   * Check the current password. Failures count towards the same per-account
   * limit as sign-in, so this cannot be used to guess the password either.
   */
  async function confirmPassword(
    request: FastifyRequest,
    reply: FastifyReply,
    auth: AuthContext,
    password: string,
  ): Promise<void> {
    const email = auth.user.email;
    const retryAfter = app.loginThrottle.retryAfterSeconds(email);
    if (retryAfter > 0) {
      reply.header('retry-after', String(retryAfter));
      throw new AppError(
        429,
        'RATE_LIMITED',
        `Too many wrong passwords. Try again in ${Math.ceil(retryAfter / 60)} minutes.`,
      );
    }
    // The app role cannot read password hashes in bulk (AUD-022); fetch exactly one.
    const { rows } = await app.db.execute<{ user_id: string; password_hash: string }>(
      sql`select user_id, password_hash from app_credentials_for_email(${email})`,
    );
    const row = rows[0];
    if (row?.user_id === auth.user.id && (await verifyPassword(row.password_hash, password))) {
      return;
    }
    app.loginThrottle.recordFailure(email);
    await recordAudit(app.db, {
      organisationId: null,
      actorUserId: auth.user.id,
      action: 'auth.password_confirm_failed',
      ipAddress: clientMeta(request).ipAddress,
    });
    throw new AppError(400, 'VALIDATION_FAILED', 'Your current password is incorrect.', {
      currentPassword: ['Your current password is incorrect.'],
    });
  }

  app.patch('/api/account/profile', perUser(30, '1 hour'), async (request) => {
    const auth = await requireAuth(request);
    const { name } = parseInput(updateProfileSchema, request.body);
    await app.db.transaction(async (tx) => {
      await tx.update(users).set({ name, updatedAt: new Date() }).where(eq(users.id, auth.user.id));
      await recordAudit(tx, {
        organisationId: null,
        actorUserId: auth.user.id,
        action: 'account.profile_updated',
        ipAddress: clientMeta(request).ipAddress,
      });
    });
    return buildMeResponse(app, { ...auth, user: { ...auth.user, name } });
  });

  app.post('/api/account/password', perUser(10, '1 hour'), async (request, reply) => {
    const auth = await requireAuth(request);
    const input = parseInput(changePasswordSchema, request.body);
    await confirmPassword(request, reply, auth, input.currentPassword);
    const passwordHash = await hashPassword(input.newPassword);
    await app.db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ passwordHash, updatedAt: new Date() })
        .where(eq(users.id, auth.user.id));
      // Every other session ends; this one stays signed in.
      await tx
        .delete(sessions)
        .where(and(eq(sessions.userId, auth.user.id), ne(sessions.id, auth.sessionId)));
      // A reset link already sent would undo the change.
      await tx
        .delete(userTokens)
        .where(
          and(
            eq(userTokens.userId, auth.user.id),
            eq(userTokens.purpose, 'password_reset'),
            isNull(userTokens.usedAt),
          ),
        );
      // So does a change of address requested before (AUD-389).
      await cancelPendingEmailChange(tx, auth.user.id);
      await recordAudit(tx, {
        organisationId: null,
        actorUserId: auth.user.id,
        action: 'auth.password_changed',
        ipAddress: clientMeta(request).ipAddress,
      });
    });
    app.loginThrottle.reset(auth.user.email);
    await enqueuePlatformEmailAfterCommit(
      app.jobs,
      { kind: 'password-changed', userId: auth.user.id, signedOut: 'others' },
      request.log,
    );
    return { status: 'password_changed' };
  });

  app.post('/api/account/email', perUser(5, '1 hour'), async (request, reply) => {
    const auth = await requireAuth(request);
    const input = parseInput(changeEmailSchema, request.body);
    if (input.email === auth.user.email) {
      throw new AppError(400, 'VALIDATION_FAILED', 'This is already your email address.', {
        email: ['This is already your email address.'],
      });
    }
    await confirmPassword(request, reply, auth, input.currentPassword);
    await app.db.transaction(async (tx) => {
      // Only the link for the newest request works.
      await cancelPendingEmailChange(tx, auth.user.id);
      await tx
        .update(users)
        .set({
          pendingEmail: input.email,
          pendingEmailExpiresAt: sql`now() + interval '24 hours'`,
          updatedAt: new Date(),
        })
        .where(eq(users.id, auth.user.id));
      // The addresses, so an administrator can follow a disputed change (AUD-390).
      await recordAudit(tx, {
        organisationId: null,
        actorUserId: auth.user.id,
        action: 'auth.email_change_requested',
        metadata: { from: auth.user.email, to: input.email },
        ipAddress: clientMeta(request).ipAddress,
      });
    });
    // Whether the address is free is checked when the email is sent, and the
    // request stays pending until it expires either way, so neither this answer
    // nor the session shows which addresses have accounts (AUD-392).
    await enqueuePlatformEmailAfterCommit(
      app.jobs,
      { kind: 'email-change', userId: auth.user.id },
      request.log,
    );
    // The current address hears of it at once, while the change can still be
    // stopped: a password reset cancels it (AUD-389).
    await enqueuePlatformEmailAfterCommit(
      app.jobs,
      { kind: 'email-change-requested', userId: auth.user.id },
      request.log,
    );
    reply.code(202);
    return { status: 'sent' };
  });

  app.delete('/api/account/email', perUser(30, '1 hour'), async (request, reply) => {
    const auth = await requireAuth(request);
    await app.db.transaction(async (tx) => {
      await cancelPendingEmailChange(tx, auth.user.id);
      await recordAudit(tx, {
        organisationId: null,
        actorUserId: auth.user.id,
        action: 'auth.email_change_cancelled',
        ipAddress: clientMeta(request).ipAddress,
      });
    });
    reply.code(204);
  });

  // From the link in the new inbox; it may be opened on another device, so no
  // session is needed. The token arrives in the body, never the URL.
  app.post(
    '/api/auth/email-change/confirm',
    {
      config: { rateLimit: { max: app.config.AUTH_RATE_LIMIT_PER_MINUTE, timeWindow: '1 minute' } },
    },
    async (request) => {
      const { token } = parseInput(confirmEmailChangeSchema, request.body);
      let changed: { userId: string; previousEmail: string; email: string } | null;
      try {
        changed = await app.db.transaction(async (tx) => {
          const link = await consumeEmailChangeToken(tx, token);
          if (!link) return null;
          const { userId } = link;
          const [before] = await tx
            .select({
              email: users.email,
              pendingEmail: users.pendingEmail,
              pendingEmailExpiresAt: users.pendingEmailExpiresAt,
              lockedAt: users.lockedAt,
            })
            .from(users)
            .where(eq(users.id, userId))
            .for('update')
            .limit(1);
          // The link must name the address still pending (AUD-393), and a
          // locked account moves nowhere (AUD-389).
          if (!before?.pendingEmail || before.pendingEmail !== link.address) return null;
          if (before.lockedAt) return null;
          if (!before.pendingEmailExpiresAt || before.pendingEmailExpiresAt <= new Date())
            return null;
          await tx
            .update(users)
            .set({
              email: before.pendingEmail,
              pendingEmail: null,
              pendingEmailExpiresAt: null,
              // Opening the link proves the new address.
              emailVerifiedAt: sql`now()`,
              updatedAt: new Date(),
            })
            .where(eq(users.id, userId));
          // Links sent to the old address no longer apply.
          await tx
            .delete(userTokens)
            .where(
              and(
                eq(userTokens.userId, userId),
                inArray(userTokens.purpose, ['password_reset', 'email_verification']),
                isNull(userTokens.usedAt),
              ),
            );
          await recordAudit(tx, {
            organisationId: null,
            actorUserId: userId,
            action: 'auth.email_changed',
            metadata: { from: before.email, to: before.pendingEmail },
            ipAddress: clientMeta(request).ipAddress,
          });
          return { userId, previousEmail: before.email, email: before.pendingEmail };
        });
      } catch (err) {
        // Another account took the address after the link was sent.
        if (isUniqueViolation(err, 'users_email_key')) {
          throw new AppError(
            409,
            'EMAIL_TAKEN',
            'Another account now uses this address. Choose a different one.',
          );
        }
        throw err;
      }
      if (!changed) {
        throw new AppError(
          400,
          'TOKEN_INVALID',
          'This link is invalid or has expired. Request a new one.',
        );
      }
      await enqueuePlatformEmailAfterCommit(
        app.jobs,
        { kind: 'email-changed', userId: changed.userId, previousEmail: changed.previousEmail },
        request.log,
      );
      return { status: 'email_changed', email: changed.email };
    },
  );
}
