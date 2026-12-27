import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sql } from 'drizzle-orm';
import { recordAudit } from '../../lib/audit.js';
import { AppError } from '../../lib/errors.js';
import { clientMeta } from '../../lib/http.js';
import { verifyPassword } from './password.js';
import type { AuthContext } from './sessions.js';

/**
 * Check the signed-in user's current password before a sensitive change.
 * Failures count towards the same per-account limit as sign-in, so this
 * cannot be used to guess the password either.
 */
export async function confirmPassword(
  app: FastifyInstance,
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
