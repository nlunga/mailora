import type { FastifyInstance } from 'fastify';
import { and, eq, gt, inArray, isNull, ne, sql } from 'drizzle-orm';
import {
  changeEmailSchema,
  changePasswordSchema,
  confirmEmailChangeSchema,
  updateProfileSchema,
} from '@mailora/shared';
import { mfaChallenges, sessions, userTokens, users } from '../../db/schema/index.js';
import { enqueuePlatformEmailAfterCommit } from '../../jobs/queue.js';
import { recordAudit } from '../../lib/audit.js';
import { AppError, isUniqueViolation, parseInput } from '../../lib/errors.js';
import { clientMeta, requireAuth, userRateLimitKey } from '../../lib/http.js';
import { confirmPassword } from './confirm-password.js';
import { hashPassword } from './password.js';
import { buildMeResponse } from './routes.js';
import { cancelPendingEmailChange } from './email-change.js';
import { consumeEmailChangeToken, newRawToken } from './tokens.js';

/**
 * Account settings for the signed-in user (slice 22a, AUD-362): name,
 * password and email address. Changing the password or the address needs the
 * current password, so a session left open is not enough to take the account.
 */
export async function settingsRoutes(app: FastifyInstance): Promise<void> {
  const perUser = (max: number, timeWindow: string) => ({
    config: { rateLimit: { max, timeWindow, keyGenerator: userRateLimitKey } },
  });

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
    await confirmPassword(app, request, reply, auth, input.currentPassword);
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
      // And a two-factor sign-in started with the old password.
      await tx.delete(mfaChallenges).where(eq(mfaChallenges.userId, auth.user.id));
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
    await confirmPassword(app, request, reply, auth, input.currentPassword);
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
      let changed: {
        userId: string;
        previousEmail: string;
        email: string;
        changedAt: Date;
      } | null;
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
          return {
            userId,
            previousEmail: before.email,
            email: before.pendingEmail,
            changedAt: new Date(),
          };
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
        {
          kind: 'email-changed',
          userId: changed.userId,
          previousEmail: changed.previousEmail,
          changedAt: changed.changedAt.toISOString(),
        },
        request.log,
      );
      return { status: 'email_changed', email: changed.email };
    },
  );

  // From the notice sent to the previous address (AUD-387): puts that address
  // back and shuts out whoever changed it. They knew the password (changing the
  // address needs it), so the password is replaced by an unknown one; every
  // session, pending sign-in and pending link ends; two-factor sign-in turned on
  // around or after the change goes; links to undo later changes die, while
  // those for earlier ones stay. A password reset link then goes to the restored
  // address. Like the confirm link, the token arrives in the body and nothing
  // happens until the page's button is pressed.
  app.post(
    '/api/auth/email-change/undo',
    {
      config: { rateLimit: { max: app.config.AUTH_RATE_LIMIT_PER_MINUTE, timeWindow: '1 minute' } },
    },
    async (request) => {
      const { token } = parseInput(confirmEmailChangeSchema, request.body);
      // Nobody knows this password: the reset link sets the next one.
      const unknownPassword = await hashPassword(newRawToken());
      let undone: { userId: string; email: string; mfaTurnedOff: boolean } | null;
      try {
        undone = await app.db.transaction(async (tx) => {
          const link = await consumeEmailChangeToken(tx, token, 'email_change_undo');
          if (!link?.address) return null;
          const { userId, address, createdAt } = link;
          const [before] = await tx
            .select({ email: users.email, lockedAt: users.lockedAt })
            .from(users)
            .where(eq(users.id, userId))
            .for('update')
            .limit(1);
          // A locked account moves nowhere, as for the confirm link (AUD-389).
          if (!before || before.lockedAt) return null;
          await tx
            .update(users)
            .set({
              email: address,
              pendingEmail: null,
              pendingEmailExpiresAt: null,
              passwordHash: unknownPassword,
              // The link reached this inbox, so the address is proven again.
              emailVerifiedAt: sql`now()`,
              updatedAt: new Date(),
            })
            .where(eq(users.id, userId));
          const mfa = (
            await tx.execute<{ cleared: boolean }>(
              sql`select app_mfa_clear_for_undo(${userId}) as cleared`,
            )
          ).rows[0];
          // Links to undo later changes would hand the account back.
          await tx
            .delete(userTokens)
            .where(
              and(
                eq(userTokens.userId, userId),
                eq(userTokens.purpose, 'email_change_undo'),
                isNull(userTokens.usedAt),
                gt(userTokens.createdAt, createdAt),
              ),
            );
          await tx.delete(sessions).where(eq(sessions.userId, userId));
          await tx.delete(mfaChallenges).where(eq(mfaChallenges.userId, userId));
          // Links sent to the address being left no longer apply.
          await tx
            .delete(userTokens)
            .where(
              and(
                eq(userTokens.userId, userId),
                inArray(userTokens.purpose, [
                  'password_reset',
                  'email_verification',
                  'email_change',
                ]),
                isNull(userTokens.usedAt),
              ),
            );
          await recordAudit(tx, {
            organisationId: null,
            actorUserId: userId,
            action: 'auth.email_change_undone',
            metadata: { from: before.email, to: address, mfaTurnedOff: mfa?.cleared === true },
            ipAddress: clientMeta(request).ipAddress,
          });
          return { userId, email: address, mfaTurnedOff: mfa?.cleared === true };
        });
      } catch (err) {
        if (isUniqueViolation(err, 'users_email_key')) {
          throw new AppError(
            409,
            'EMAIL_TAKEN',
            'Another account now uses this address, so it cannot be put back. Contact whoever runs this Mailora service.',
          );
        }
        throw err;
      }
      if (!undone) {
        throw new AppError(400, 'TOKEN_INVALID', 'This link is invalid, used or has expired.');
      }
      await enqueuePlatformEmailAfterCommit(
        app.jobs,
        { kind: 'password-reset', userId: undone.userId },
        request.log,
      );
      return { status: 'email_restored', email: undone.email, mfaTurnedOff: undone.mfaTurnedOff };
    },
  );
}
