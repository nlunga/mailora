/**
 * Two-factor sign-in (slice 22b, ADR-0020). Codes are checked by database
 * functions (migration 0032); the app role never reads a secret back. This
 * module holds the sign-in challenge, recovery-code generation and the
 * mapping of the functions' outcomes to answers.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { FastifyReply } from 'fastify';
import { and, eq, gt, lt } from 'drizzle-orm';
import type { Executor } from '../../db/client.js';
import { mfaChallenges } from '../../db/schema/index.js';
import type { AppConfig } from '../../config.js';
import { AppError } from '../../lib/errors.js';
import { base32Encode } from '../../lib/totp.js';
import { hashToken } from './sessions.js';

/** The time between a right password and the code. */
export const MFA_CHALLENGE_TTL_MS = 10 * 60 * 1000;
export const RECOVERY_CODE_COUNT = 10;

/** `tripped`: this wrong code reached the limit (five); `throttled`: already paused. */
export type MfaOutcome = 'ok' | 'recovery' | 'invalid' | 'used' | 'throttled' | 'tripped' | 'none';

export function mfaCookieName(config: AppConfig): string {
  return config.NODE_ENV === 'production' ? '__Host-mailora_mfa' : 'mailora_mfa';
}

function cookieOptions(config: AppConfig) {
  return {
    httpOnly: true,
    secure: config.NODE_ENV === 'production',
    sameSite: 'strict' as const,
    path: '/',
  };
}

/** After a right password: a challenge, its token in a cookie, only its hash stored. */
export async function startMfaChallenge(
  tx: Executor,
  reply: FastifyReply,
  userId: string,
): Promise<void> {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + MFA_CHALLENGE_TTL_MS);
  await tx.delete(mfaChallenges).where(lt(mfaChallenges.expiresAt, new Date()));
  await tx.insert(mfaChallenges).values({ id: hashToken(token), userId, expiresAt });
  reply.setCookie(mfaCookieName(reply.server.config), token, {
    ...cookieOptions(reply.server.config),
    expires: expiresAt,
  });
}

export function clearMfaCookie(reply: FastifyReply): void {
  reply.clearCookie(mfaCookieName(reply.server.config), cookieOptions(reply.server.config));
}

/** The user a live challenge belongs to, or null. */
export async function findMfaChallenge(tx: Executor, token: string): Promise<string | null> {
  const [row] = await tx
    .select({ userId: mfaChallenges.userId })
    .from(mfaChallenges)
    .where(and(eq(mfaChallenges.id, hashToken(token)), gt(mfaChallenges.expiresAt, new Date())))
    .limit(1);
  return row?.userId ?? null;
}

/** Use a challenge once: false if another request already used it. */
export async function consumeMfaChallenge(tx: Executor, token: string): Promise<boolean> {
  const used = await tx
    .delete(mfaChallenges)
    .where(and(eq(mfaChallenges.id, hashToken(token)), gt(mfaChallenges.expiresAt, new Date())))
    .returning({ id: mfaChallenges.id });
  return used.length === 1;
}

/** As the database normalises it: no spaces or dashes, upper case. */
export function normaliseRecoveryCode(code: string): string {
  return code.replace(/[\s-]/g, '').toUpperCase();
}

export function hashRecoveryCode(code: string): string {
  return createHash('sha256').update(normaliseRecoveryCode(code), 'utf8').digest('hex');
}

/** Ten codes of ten base32 characters (50 bits each), shown as XXXXX-XXXXX. */
export function newRecoveryCodes(): { codes: string[]; hashes: string[] } {
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () => {
    const raw = base32Encode(randomBytes(7)).slice(0, 10);
    return `${raw.slice(0, 5)}-${raw.slice(5)}`;
  });
  return { codes, hashes: codes.map(hashRecoveryCode) };
}

/** Throw the answer for a code the database did not accept (not a paused check). */
export function refuseCode(outcome: 'invalid' | 'used' | 'none', field = 'code'): never {
  switch (outcome) {
    case 'used':
      throw new AppError(
        400,
        'VALIDATION_FAILED',
        'That code was just used. Wait for the next one.',
        { [field]: ['That code was just used. Wait for the next one.'] },
      );
    case 'none':
      throw new AppError(
        409,
        'MFA_STATE_CHANGED',
        'Two-factor sign-in changed. Reload and try again.',
      );
    case 'invalid':
      throw new AppError(400, 'VALIDATION_FAILED', 'That code is not right.', {
        [field]: ['That code is not right.'],
      });
  }
}

/** The answer while code checks are paused, with the real wait. */
export function pausedError(retryAfterSeconds: number): AppError {
  const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
  return new AppError(
    429,
    'RATE_LIMITED',
    `Too many wrong codes. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}, or use a recovery code.`,
  );
}

/** Cookie settings for the sign-in challenge (exported for tests). */
export { cookieOptions as mfaCookieOptions };
