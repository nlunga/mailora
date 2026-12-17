# ADR-0004: Server-side sessions in PostgreSQL, not JWTs

- **Status:** Accepted, implemented
- **Date:** 2026-12-17

## Context

The web app and API are served from one origin. Users need immediate logout, revocation when
removed from an organisation, and role changes that take effect at once.

## Decision

- 32 random bytes per session token, sent as an `HttpOnly`, `SameSite=Lax` cookie (`Secure` and
  the `__Host-` prefix in production).
- Only the SHA-256 of the token is stored (`sessions.id`). A database leak yields no usable cookies.
- Sliding expiry (default 14 days), written at most once per hour per session to avoid a write per request.
- The session is rotated on login (the pre-existing session is deleted).
- Membership and role are re-read inside the tenant transaction on every org-scoped request
  (`apps/api/src/lib/organisation-scope.ts`), so permission changes are immediate.
- CSRF: state-changing `/api/*` requests must carry an `Origin` (or `Referer`) equal to
  `APP_ORIGIN`, in addition to `SameSite=Lax`.
- A future public REST API (`/api/v1`) will use API keys, not cookies, and is exempt from the origin check.

## Consequences

- One indexed primary-key lookup per authenticated request. Cheap, and no JWT key management.
- Expired sessions accumulate and need a periodic cleanup job (tracked; lands with the job runner).
