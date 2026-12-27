import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import type { Database, Executor } from '../../db/client.js';
import { sessions, users } from '../../db/schema/index.js';

export const SESSION_COOKIE = 'mailora_session';
/** Only write last_seen/expiry when the stored value is older than this. */
const TOUCH_INTERVAL_MS = 60 * 60 * 1000;

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export interface AuthContext {
  sessionId: string;
  user: {
    id: string;
    name: string;
    email: string;
    emailVerified: boolean;
    pendingEmail: string | null;
    mfaEnabled: boolean;
  };
  activeOrganisationId: string | null;
}

export async function createSession(
  tx: Executor,
  input: {
    userId: string;
    activeOrganisationId: string | null;
    ttlDays: number;
    absoluteTtlDays: number;
    ipAddress: string | null;
    userAgent: string | null;
  },
): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  const absoluteExpiresAt = new Date(now + input.absoluteTtlDays * 86_400_000);
  await tx.insert(sessions).values({
    id: hashToken(token),
    userId: input.userId,
    activeOrganisationId: input.activeOrganisationId,
    expiresAt: new Date(now + input.ttlDays * 86_400_000),
    absoluteExpiresAt,
    ipAddress: input.ipAddress,
    userAgent: input.userAgent?.slice(0, 512) ?? null,
  });
  // The cookie lives as long as the absolute limit; the server enforces idle expiry.
  return { token, expiresAt: absoluteExpiresAt };
}

/**
 * Resolve a session cookie to its user. Sliding expiry: an active session is
 * extended, but at most once per TOUCH_INTERVAL to avoid a write per request.
 */
export async function resolveSession(
  db: Database,
  token: string,
  ttlDays: number,
): Promise<AuthContext | null> {
  const id = hashToken(token);
  const [row] = await db
    .select({
      sessionId: sessions.id,
      activeOrganisationId: sessions.activeOrganisationId,
      lastSeenAt: sessions.lastSeenAt,
      userId: users.id,
      name: users.name,
      email: users.email,
      emailVerifiedAt: users.emailVerifiedAt,
      pendingEmail: users.pendingEmail,
      pendingEmailExpiresAt: users.pendingEmailExpiresAt,
      mfaEnabledAt: users.mfaEnabledAt,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(
      and(
        eq(sessions.id, id),
        // A locked account's sessions are deleted; this also covers a race.
        isNull(users.lockedAt),
        gt(sessions.expiresAt, sql`now()`),
        gt(sessions.absoluteExpiresAt, sql`now()`),
      ),
    )
    .limit(1);
  if (!row) return null;

  if (Date.now() - row.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
    await db
      .update(sessions)
      .set({
        lastSeenAt: sql`now()`,
        expiresAt: sql`least(now() + make_interval(days => ${ttlDays}), ${sessions.absoluteExpiresAt})`,
      })
      .where(eq(sessions.id, id));
  }

  return {
    sessionId: row.sessionId,
    activeOrganisationId: row.activeOrganisationId,
    user: {
      id: row.userId,
      name: row.name,
      email: row.email,
      emailVerified: row.emailVerifiedAt !== null,
      // An expired request is no longer offered (AUD-391).
      pendingEmail:
        row.pendingEmail && row.pendingEmailExpiresAt && row.pendingEmailExpiresAt > new Date()
          ? row.pendingEmail
          : null,
      mfaEnabled: row.mfaEnabledAt !== null,
    },
  };
}

export async function deleteSession(db: Executor, sessionId: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.id, sessionId));
}

export async function setActiveOrganisation(
  db: Executor,
  sessionId: string,
  organisationId: string,
): Promise<void> {
  await db
    .update(sessions)
    .set({ activeOrganisationId: organisationId })
    .where(eq(sessions.id, sessionId));
}
