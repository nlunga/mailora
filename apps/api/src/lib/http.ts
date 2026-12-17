import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AppConfig } from '../config.js';
import { unauthenticated } from './errors.js';
import { isTokenApiPath, requestPath } from './csrf.js';
import { resolveSession, type AuthContext } from '../modules/auth/sessions.js';

/**
 * Production uses the `__Host-` prefix: the browser then insists on Secure,
 * Path=/ and no Domain attribute, so subdomains cannot set or overwrite it.
 */
export function sessionCookieName(config: AppConfig): string {
  return config.NODE_ENV === 'production' ? '__Host-mailora_session' : 'mailora_session';
}

export function setSessionCookie(reply: FastifyReply, token: string, expiresAt: Date): void {
  const config = reply.server.config;
  reply.setCookie(sessionCookieName(config), token, {
    httpOnly: true,
    secure: config.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    expires: expiresAt,
  });
}

export function clearSessionCookie(reply: FastifyReply): void {
  const config = reply.server.config;
  reply.clearCookie(sessionCookieName(config), {
    httpOnly: true,
    secure: config.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
  });
}

const authCache = new WeakMap<FastifyRequest, Promise<AuthContext | null>>();

/** Resolve the caller's session once per request; `null` if not signed in. */
export function getAuth(request: FastifyRequest): Promise<AuthContext | null> {
  let pending = authCache.get(request);
  if (!pending) {
    const { db, config } = request.server;
    const token = request.cookies[sessionCookieName(config)];
    // Cookie sessions are never valid on the public API: it skips the CSRF check.
    const allowCookie = !isTokenApiPath(requestPath(request.url));
    pending =
      token && allowCookie
        ? resolveSession(db, token, config.SESSION_TTL_DAYS)
        : Promise.resolve(null);
    authCache.set(request, pending);
  }
  return pending;
}

export async function requireAuth(request: FastifyRequest): Promise<AuthContext> {
  const auth = await getAuth(request);
  if (!auth) throw unauthenticated();
  return auth;
}

export function clientMeta(request: FastifyRequest): {
  ipAddress: string | null;
  userAgent: string | null;
} {
  const ua = request.headers['user-agent'];
  return { ipAddress: request.ip || null, userAgent: typeof ua === 'string' ? ua : null };
}

/**
 * Rate-limit key for authenticated actions: per user, so colleagues behind one
 * NAT do not share a quota, falling back to the client IP without a session.
 */
export async function userRateLimitKey(request: FastifyRequest): Promise<string> {
  const auth = await getAuth(request);
  return auth ? `user:${auth.user.id}` : `ip:${request.ip}`;
}
