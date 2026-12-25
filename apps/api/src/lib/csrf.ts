import type { FastifyInstance } from 'fastify';
import { AppError } from './errors.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Pathname of a request target, whether origin-form or absolute-form. */
export function requestPath(url: string): string {
  try {
    return new URL(url, 'http://internal.invalid').pathname;
  } catch {
    return url;
  }
}

/**
 * The future public API authenticates with API keys, never cookies, so it is
 * exempt from the origin check. `getAuth` refuses cookie sessions on these paths.
 */
export function isTokenApiPath(pathname: string): boolean {
  return pathname === '/api/v1' || pathname.startsWith('/api/v1/');
}

/**
 * Endpoints that never read the session cookie, so a cross-site request gains
 * nothing from it: unsubscribe links (authorised by their signed token, and
 * POSTed by mail clients for RFC 8058 one-click without an Origin header),
 * provider webhooks (authorised by their signature), and public forms and
 * their confirmation links (ADR-0014: posted from other websites by design).
 */
export function isCookielessPath(pathname: string): boolean {
  return (
    pathname.startsWith('/api/unsubscribe/') ||
    pathname.startsWith('/api/webhooks/') ||
    pathname.startsWith('/api/f/') ||
    pathname.startsWith('/f/')
  );
}

/**
 * CSRF defence for cookie-authenticated endpoints (OWASP "verify origin with
 * standard headers"). Every state-changing request must come from the app's
 * own origin, except the token-authenticated public API. Complements
 * SameSite=Lax cookies.
 */
export function registerOriginCheck(app: FastifyInstance): void {
  app.addHook('onRequest', async (request) => {
    if (SAFE_METHODS.has(request.method)) return;
    // Decide on the parsed pathname, not the raw target: absolute-form request
    // lines ("POST http://host/api/...") must not slip past a prefix check.
    const path = requestPath(request.url);
    if (isTokenApiPath(path) || isCookielessPath(path)) return;

    const expected = app.config.appOrigin;
    const origin = request.headers.origin;
    let source: string | undefined = typeof origin === 'string' ? origin : undefined;
    if (!source && typeof request.headers.referer === 'string') {
      try {
        source = new URL(request.headers.referer).origin;
      } catch {
        source = undefined;
      }
    }
    if (source !== expected) {
      throw new AppError(403, 'ORIGIN_REJECTED', 'This request was blocked for your security.');
    }
  });
}
