import { randomBytes } from 'node:crypto';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import type { Executor } from '../../db/client.js';
import { userTokens } from '../../db/schema/index.js';
import { hashToken } from './sessions.js';

export type UserTokenPurpose =
  'email_verification' | 'password_reset' | 'email_change' | 'email_change_undo';

export const TOKEN_TTL_MS: Record<UserTokenPurpose, number> = {
  email_verification: 48 * 3600 * 1000,
  password_reset: 60 * 60 * 1000,
  email_change: 24 * 3600 * 1000,
  // Long enough to notice a change made while away (AUD-387).
  email_change_undo: 7 * 24 * 3600 * 1000,
};

export const INVITATION_TTL_MS = 7 * 24 * 3600 * 1000;

export function newRawToken(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * Mint a single-use token for `purpose`. Earlier unused tokens for the same
 * purpose are deleted, so only the newest emailed link works.
 */
export async function issueUserToken(
  tx: Executor,
  userId: string,
  purpose: UserTokenPurpose,
  /** For `email_change`: the address the link confirms. */
  address?: string,
): Promise<string> {
  await tx
    .delete(userTokens)
    .where(
      and(
        eq(userTokens.userId, userId),
        eq(userTokens.purpose, purpose),
        isNull(userTokens.usedAt),
      ),
    );
  const token = newRawToken();
  await tx.insert(userTokens).values({
    userId,
    purpose,
    tokenHash: hashToken(token),
    address: address ?? null,
    expiresAt: new Date(Date.now() + TOKEN_TTL_MS[purpose]),
  });
  return token;
}

/**
 * The undo link for one confirmed email change (AUD-387). Unlike other tokens,
 * links for earlier changes stay valid, so a second change cannot void the
 * owner's link; the token is dated at the change it undoes, which orders them.
 * A retry of the same notice replaces only its own link.
 */
export async function issueEmailChangeUndoToken(
  tx: Executor,
  userId: string,
  previousEmail: string,
  changedAt: Date,
): Promise<string> {
  await tx
    .delete(userTokens)
    .where(
      and(
        eq(userTokens.userId, userId),
        eq(userTokens.purpose, 'email_change_undo'),
        eq(userTokens.address, previousEmail),
        eq(userTokens.createdAt, changedAt),
        isNull(userTokens.usedAt),
      ),
    );
  const token = newRawToken();
  await tx.insert(userTokens).values({
    userId,
    purpose: 'email_change_undo',
    tokenHash: hashToken(token),
    address: previousEmail,
    createdAt: changedAt,
    expiresAt: new Date(changedAt.getTime() + TOKEN_TTL_MS.email_change_undo),
  });
  return token;
}

/**
 * Atomically mark a token used and return its user, or null if it is unknown,
 * expired, already used or for another purpose. A single conditional UPDATE, so
 * two concurrent redemptions cannot both succeed.
 */
export async function consumeUserToken(
  tx: Executor,
  rawToken: string,
  purpose: UserTokenPurpose,
): Promise<string | null> {
  const [row] = await tx
    .update(userTokens)
    .set({ usedAt: sql`now()` })
    .where(
      and(
        eq(userTokens.tokenHash, hashToken(rawToken)),
        eq(userTokens.purpose, purpose),
        isNull(userTokens.usedAt),
        gt(userTokens.expiresAt, sql`now()`),
      ),
    )
    .returning({ userId: userTokens.userId });
  return row?.userId ?? null;
}

/**
 * Read-only check that a token is currently redeemable. Lets an endpoint
 * reject bad tokens before expensive work (Argon2); the atomic
 * consumeUserToken still decides.
 */
export async function isUsableUserToken(
  db: Executor,
  rawToken: string,
  purpose: UserTokenPurpose,
): Promise<boolean> {
  const [row] = await db
    .select({ id: userTokens.id })
    .from(userTokens)
    .where(
      and(
        eq(userTokens.tokenHash, hashToken(rawToken)),
        eq(userTokens.purpose, purpose),
        isNull(userTokens.usedAt),
        gt(userTokens.expiresAt, sql`now()`),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/**
 * Consume an `email_change` link: its user and the address it was sent to, or
 * null. Atomic like consumeUserToken.
 */
export async function consumeEmailChangeToken(
  tx: Executor,
  rawToken: string,
  /** `email_change_undo`: the link that puts the previous address back (AUD-387). */
  purpose: 'email_change' | 'email_change_undo' = 'email_change',
): Promise<{ userId: string; address: string | null; createdAt: Date } | null> {
  const [row] = await tx
    .update(userTokens)
    .set({ usedAt: sql`now()` })
    .where(
      and(
        eq(userTokens.tokenHash, hashToken(rawToken)),
        eq(userTokens.purpose, purpose),
        isNull(userTokens.usedAt),
        gt(userTokens.expiresAt, sql`now()`),
      ),
    )
    .returning({
      userId: userTokens.userId,
      address: userTokens.address,
      createdAt: userTokens.createdAt,
    });
  return row ?? null;
}
