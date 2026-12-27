import type { FastifyBaseLogger, FastifyInstance, FastifyReply } from 'fastify';
import QRCode from 'qrcode';
import { and, eq, ne, sql } from 'drizzle-orm';
import {
  mfaDisableSchema,
  mfaEnableSchema,
  mfaRecoveryCodesSchema,
  mfaSetupSchema,
  mfaSignInSchema,
  type MfaSetupResponse,
  type MfaStatusResponse,
  type RecoveryCodesResponse,
} from '@mailora/shared';
import { sessions, users } from '../../db/schema/index.js';
import { enqueuePlatformEmailAfterCommit, type MfaChange } from '../../jobs/queue.js';
import { AppError, parseInput } from '../../lib/errors.js';
import { clientMeta, requireAuth, userRateLimitKey } from '../../lib/http.js';
import { base32Decode, newTotpSecret, totpUri } from '../../lib/totp.js';
import { confirmPassword } from './confirm-password.js';
import {
  clearMfaCookie,
  consumeMfaChallenge,
  findMfaChallenge,
  mfaCookieName,
  newRecoveryCodes,
  pausedError,
  refuseCode,
  type MfaOutcome,
} from './mfa.js';
import { openSession } from './routes.js';

/**
 * Two-factor sign-in (slice 22b, ADR-0020): the code step of sign-in, and
 * turning it on and off from the account page. Every code is checked by a
 * database function, which also counts wrong codes (five in 15 minutes).
 */
/** One text[] parameter (drizzle would spread a JS array into separate values). */
function pgTextArray(values: string[]) {
  return sql`string_to_array(${values.join(',')}, ',')`;
}

export async function mfaRoutes(app: FastifyInstance): Promise<void> {
  const perUser = (max: number, timeWindow: string) => ({
    config: { rateLimit: { max, timeWindow, keyGenerator: userRateLimitKey } },
  });

  async function outcome(fn: string, args: ReturnType<typeof sql>): Promise<MfaOutcome> {
    const { rows } = await app.db.execute<{ outcome: MfaOutcome }>(
      sql`select ${sql.raw(fn)}(${args}) as outcome`,
    );
    return rows[0]!.outcome;
  }

  /**
   * Refuse a code the database did not accept. A paused check answers 429 with
   * the real wait; when this code tripped the limit on an active setup, the
   * owner is emailed (someone may hold their password).
   */
  async function refuse(
    result: Exclude<MfaOutcome, 'ok' | 'recovery'>,
    userId: string,
    reply: FastifyReply,
    log: FastifyBaseLogger,
    notifyOnTrip: boolean,
  ): Promise<never> {
    if (result === 'throttled' || result === 'tripped') {
      if (result === 'tripped' && notifyOnTrip) await notify(userId, 'throttled', log);
      const { rows } = await app.db.execute<{ s: number }>(
        sql`select app_mfa_retry_after(${userId}) as s`,
      );
      const seconds = Math.max(1, rows[0]?.s ?? 900);
      reply.header('retry-after', String(seconds));
      throw pausedError(seconds);
    }
    refuseCode(result);
  }

  function notify(
    userId: string,
    change: MfaChange,
    log: Parameters<typeof enqueuePlatformEmailAfterCommit>[2],
  ) {
    return enqueuePlatformEmailAfterCommit(app.jobs, { kind: 'mfa-changed', userId, change }, log);
  }

  // The code step of sign-in. The challenge cookie proves the password was
  // right moments ago; no session exists until the code is right too.
  app.post(
    '/api/auth/mfa',
    {
      config: { rateLimit: { max: app.config.AUTH_RATE_LIMIT_PER_MINUTE, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      const { code } = parseInput(mfaSignInSchema, request.body);
      const token = request.cookies[mfaCookieName(app.config)];
      const expired = () =>
        new AppError(400, 'MFA_CHALLENGE_INVALID', 'Your sign-in timed out. Sign in again.');
      const userId = token ? await findMfaChallenge(app.db, token) : null;
      if (!token || !userId) {
        clearMfaCookie(reply);
        throw expired();
      }
      const ip = clientMeta(request).ipAddress;
      // Its own statement: the failure count must be kept even though this request fails.
      const result = await outcome('app_mfa_check', sql`${userId}, ${code}, ${ip}`);
      if (result !== 'ok' && result !== 'recovery') {
        if (result === 'none') {
          // Turned off meanwhile (by an administrator): start again.
          clearMfaCookie(reply);
          throw expired();
        }
        await refuse(result, userId, reply, request.log, true);
      }
      // Before the challenge is used: a recovery code spent by a request that
      // loses the race below is still reported.
      if (result === 'recovery') await notify(userId, 'recovery-used', request.log);
      if (!(await consumeMfaChallenge(app.db, token))) {
        clearMfaCookie(reply);
        throw expired();
      }
      clearMfaCookie(reply);
      // Locked between the password and the code.
      const [account] = await app.db
        .select({ lockedAt: users.lockedAt })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      if (!account || account.lockedAt) {
        throw new AppError(403, 'ACCOUNT_LOCKED', 'This account is locked. Contact support.');
      }
      return openSession(app, request, reply, userId, {
        mfa: result === 'recovery' ? 'recovery_code' : 'totp',
      });
    },
  );

  app.get('/api/account/mfa', async (request): Promise<MfaStatusResponse> => {
    const auth = await requireAuth(request);
    const { rows } = await app.db.execute<{ left: number }>(
      sql`select app_mfa_recovery_left(${auth.user.id}) as left`,
    );
    return { enabled: auth.user.mfaEnabled, recoveryCodesLeft: rows[0]?.left ?? 0 };
  });

  // Start a setup: a new secret, shown once. Needs the password, so an open
  // session alone cannot attach the attacker's phone.
  app.post(
    '/api/account/mfa/setup',
    perUser(10, '1 hour'),
    async (request, reply): Promise<MfaSetupResponse> => {
      const auth = await requireAuth(request);
      const input = parseInput(mfaSetupSchema, request.body);
      if (auth.user.mfaEnabled) {
        throw new AppError(409, 'MFA_ALREADY_ENABLED', 'Two-factor sign-in is already on.');
      }
      await confirmPassword(app, request, reply, auth, input.currentPassword);
      const secret = newTotpSecret();
      try {
        await app.db.execute(sql`select app_mfa_begin(${auth.user.id}, ${base32Decode(secret)})`);
      } catch (err) {
        if (String((err as { message?: string }).message).includes('mfa:ALREADY_ENABLED')) {
          throw new AppError(409, 'MFA_ALREADY_ENABLED', 'Two-factor sign-in is already on.');
        }
        throw err;
      }
      reply.header('cache-control', 'no-store');
      const uri = totpUri(secret, auth.user.email, 'Mailora');
      // Drawn here, so the web app needs no QR library (AUD-399). Medium error
      // correction scans reliably from a screen.
      const qrSvg = await QRCode.toString(uri, {
        type: 'svg',
        errorCorrectionLevel: 'M',
        margin: 2,
      });
      return { secret, uri, qrSvg };
    },
  );

  // Finish the setup with a code from the app. Other sessions end: one opened
  // before the second step existed should not outlive it.
  app.post(
    '/api/account/mfa/enable',
    perUser(20, '1 hour'),
    async (request, reply): Promise<RecoveryCodesResponse> => {
      const auth = await requireAuth(request);
      const { code } = parseInput(mfaEnableSchema, request.body);
      const { codes, hashes } = newRecoveryCodes();
      const ip = clientMeta(request).ipAddress;
      const result = await outcome(
        'app_mfa_enable',
        sql`${auth.user.id}, ${code}, ${ip}, ${pgTextArray(hashes)}`,
      );
      if (result !== 'ok')
        await refuse(
          result === 'recovery' ? 'invalid' : result,
          auth.user.id,
          reply,
          request.log,
          false,
        );
      await app.db
        .delete(sessions)
        .where(and(eq(sessions.userId, auth.user.id), ne(sessions.id, auth.sessionId)));
      await notify(auth.user.id, 'enabled', request.log);
      reply.header('cache-control', 'no-store');
      return { recoveryCodes: codes };
    },
  );

  app.post('/api/account/mfa/disable', perUser(10, '1 hour'), async (request, reply) => {
    const auth = await requireAuth(request);
    const input = parseInput(mfaDisableSchema, request.body);
    await confirmPassword(app, request, reply, auth, input.currentPassword);
    const ip = clientMeta(request).ipAddress;
    const result = await outcome('app_mfa_disable', sql`${auth.user.id}, ${input.code}, ${ip}`);
    if (result !== 'ok')
      await refuse(
        result === 'recovery' ? 'invalid' : result,
        auth.user.id,
        reply,
        request.log,
        true,
      );
    await notify(auth.user.id, 'disabled', request.log);
    reply.code(204);
    return reply.send();
  });

  app.post(
    '/api/account/mfa/recovery-codes',
    perUser(10, '1 hour'),
    async (request, reply): Promise<RecoveryCodesResponse> => {
      const auth = await requireAuth(request);
      const { code } = parseInput(mfaRecoveryCodesSchema, request.body);
      const { codes, hashes } = newRecoveryCodes();
      const ip = clientMeta(request).ipAddress;
      const result = await outcome(
        'app_mfa_regenerate_recovery',
        sql`${auth.user.id}, ${code}, ${ip}, ${pgTextArray(hashes)}`,
      );
      if (result !== 'ok')
        await refuse(
          result === 'recovery' ? 'invalid' : result,
          auth.user.id,
          reply,
          request.log,
          true,
        );
      await notify(auth.user.id, 'recovery-regenerated', request.log);
      reply.header('cache-control', 'no-store');
      return { recoveryCodes: codes };
    },
  );
}
