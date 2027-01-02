/**
 * Admin sessions (ADR-0017). A platform administrator signs in to Mailora as
 * usual, then opens the portal with a code from their authenticator app.
 * That opens a short admin session (30 minutes idle, 8 hours at most) tied
 * to the ordinary session: signing out ends both.
 *
 * The token lives in its own cookie, SameSite=Strict. The database checks it
 * in every admin function, so no route can reach platform data without it.
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import { sql, type SQL } from 'drizzle-orm';
import type { AppConfig } from '../../config.js';
import { AppError } from '../../lib/errors.js';
import { clientMeta, requireAuth } from '../../lib/http.js';
import { hashToken, type AuthContext } from '../auth/sessions.js';

export function adminCookieName(config: AppConfig): string {
  return config.NODE_ENV === 'production' ? '__Host-mailora_admin' : 'mailora_admin';
}

export function setAdminCookie(reply: FastifyReply, token: string, expiresAt: Date): void {
  const config = reply.server.config;
  reply.setCookie(adminCookieName(config), token, {
    httpOnly: true,
    secure: config.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
    expires: expiresAt,
  });
}

export function clearAdminCookie(reply: FastifyReply): void {
  const config = reply.server.config;
  reply.clearCookie(adminCookieName(config), {
    httpOnly: true,
    secure: config.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
  });
}

export const adminSessionRequired = () =>
  new AppError(
    401,
    'ADMIN_SESSION_REQUIRED',
    'Enter a code from your authenticator app to continue.',
  );

const ADMIN_ERRORS: Record<string, () => AppError> = {
  SESSION_INVALID: adminSessionRequired,
  NOT_FOUND: () => new AppError(404, 'NOT_FOUND', 'Not found.'),
  PLAN_NOT_FOUND: () => new AppError(404, 'NOT_FOUND', 'Plan not found.'),
  SETTING_NOT_FOUND: () => new AppError(404, 'NOT_FOUND', 'Setting not found.'),
  INVALID_STATUS: () => new AppError(400, 'VALIDATION_FAILED', 'Unknown status.'),
  PROVIDER_SUBSCRIPTION_LIVE: () =>
    new AppError(
      409,
      'PROVIDER_SUBSCRIPTION_LIVE',
      'This organisation pays through Paystack. Cancel that subscription before assigning a plan by hand.',
    ),
  CANNOT_LOCK_ADMIN: () =>
    new AppError(
      409,
      'CANNOT_LOCK_ADMIN',
      'Administrators cannot be locked here. Revoke the role with the admin command first.',
    ),
  CANNOT_RESET_ADMIN: () =>
    new AppError(
      409,
      'CANNOT_RESET_ADMIN',
      "Administrators' two-factor sign-in cannot be reset here. Revoke the role with the admin command first.",
    ),
  MFA_NOT_ENABLED: () =>
    new AppError(409, 'MFA_NOT_ENABLED', 'Two-factor sign-in is not on for this user.'),
  CANNOT_END_OWN_SESSIONS: () =>
    new AppError(409, 'CANNOT_END_OWN_SESSIONS', 'Sign yourself out from your own account menu.'),
  LIVE_EMAIL_ON: () =>
    new AppError(
      409,
      'LIVE_EMAIL_ON',
      'Real email is already on. Turn it off first to choose another period.',
    ),
  INVALID_MINUTES: () => new AppError(400, 'VALIDATION_FAILED', 'Choose how long.'),
  FREE_PLAN_IS_FREE: () => new AppError(400, 'VALIDATION_FAILED', 'The Free plan has no price.'),
  DOMAIN_VERIFIED: () =>
    new AppError(
      409,
      'DOMAIN_VERIFIED',
      'This domain verifies, or did in the last 30 days. Only a domain that has not verified for 30 days can be released.',
    ),
};

/** Turn an `admin:CODE` exception raised by an admin function into an API error. */
export function mapAdminError(err: unknown): unknown {
  let current: unknown = err;
  for (let depth = 0; current && depth < 5; depth++) {
    const message = (current as { message?: unknown }).message;
    if (typeof message === 'string') {
      const match = /admin:([A-Z_]+)/.exec(message);
      if (match) return (ADMIN_ERRORS[match[1]!] ?? adminSessionRequired)();
    }
    current = (current as { cause?: unknown }).cause;
  }
  return err;
}

/**
 * Requests a page makes by itself (a refresh while nobody is using it) say
 * so with this header; they do not keep the admin session alive (ADR-0017).
 */
export const ADMIN_IDLE_HEADER = 'x-mailora-idle';

/**
 * Run admin SQL in a transaction that tells the database whose request this
 * is: the ordinary session (an admin token works only with the session it was
 * opened from), the client address (for the audit record) and whether the
 * person acted (only then is the session's idle time reset).
 */
export async function runAdminSql<T>(
  request: FastifyRequest,
  sessionId: string,
  query: SQL,
  options: { activity?: boolean } = {},
): Promise<T[]> {
  const activity = options.activity ?? request.headers[ADMIN_IDLE_HEADER] !== '1';
  try {
    return await request.server.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('mailora.admin_session', ${sessionId}, true),
        set_config('mailora.client_ip', ${clientMeta(request).ipAddress ?? ''}, true),
        set_config('mailora.admin_activity', ${activity ? 'user' : 'background'}, true)`);
      return (await tx.execute(query)).rows as T[];
    });
  } catch (err) {
    throw mapAdminError(err);
  }
}

export interface AdminContext {
  auth: AuthContext;
  /** SHA-256 of the admin cookie: what the admin functions take. */
  token: string;
  /** Run admin SQL as this request (see runAdminSql). */
  call: <T = Record<string, unknown>>(query: SQL) => Promise<T[]>;
}

/**
 * The caller's admin session, checked (and touched if the person acted). The
 * database refuses it unless it belongs to this request's ordinary session,
 * so an admin cookie alone, or with any other session, is useless.
 */
export async function requireAdmin(request: FastifyRequest): Promise<AdminContext> {
  const auth = await requireAuth(request);
  const raw = request.cookies[adminCookieName(request.server.config)];
  if (!raw) throw adminSessionRequired();
  const token = hashToken(raw);
  const call = <T>(query: SQL) => runAdminSql<T>(request, auth.sessionId, query);
  const [row] = await call<{ user_id: string; session_id: string }>(
    sql`select user_id, session_id from app_admin_session_touch(${token})`,
  );
  if (!row || row.user_id !== auth.user.id || row.session_id !== auth.sessionId) {
    throw adminSessionRequired();
  }
  return { auth, token, call };
}
