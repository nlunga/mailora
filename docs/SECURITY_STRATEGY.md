# Security Strategy

Reference standards: OWASP ASVS 4/5 (Level 2 target), OWASP Top 10. Mailora does not claim legal
compliance (POPIA, GDPR, CAN-SPAM, CASL). It will provide controls that support it, documented as
they land.

## Implemented controls

| Area                        | Control                                                                                                                                                     | Where                                                |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Passwords                   | Argon2id (m=19 MiB, t=2, p=1); 12–128 chars at registration; max 128 at login to bound cost                                                                 | `modules/auth/password.ts`, `shared/schemas/auth.ts` |
| Account enumeration (login) | Identical response for unknown email and wrong password; dummy hash equalises timing                                                                        | `modules/auth/routes.ts`                             |
| Sessions                    | 256-bit random tokens; SHA-256 stored; HttpOnly, SameSite=Lax, Secure + `__Host-` in production; rotated on login; deleted on logout; sliding 14-day expiry | ADR-0004                                             |
| CSRF                        | Origin/Referer must equal `APP_ORIGIN` for state-changing `/api/*`, plus SameSite                                                                           | `lib/csrf.ts`                                        |
| Brute force                 | Per-IP rate limit on login and registration (default 10/min)                                                                                                | `app.ts`, `modules/auth/routes.ts`                   |
| Authorisation               | Server-side RBAC, 7 roles × 24 permissions; membership and role re-read per request                                                                         | `shared/permissions.ts`, `lib/organisation-scope.ts` |
| Tenant isolation            | Explicit org filtering + forced RLS + restricted DB role + startup role guard                                                                               | ADR-0003                                             |
| Input validation            | Zod on every body; 256 KB body limit                                                                                                                        | `lib/errors.ts`, `app.ts`                            |
| Output/headers              | Helmet defaults (nosniff, frame-options, HSTS, CSP for API responses); JSON-only API                                                                        | `app.ts`                                             |
| Errors                      | Clients receive a code + safe message; internals logged only                                                                                                | `app.ts`                                             |
| Logging                     | Pino; cookie/authorization/set-cookie headers redacted                                                                                                      | `app.ts`                                             |
| Audit                       | Registration, organisation create/switch, login, failed login, logout; same transaction as the change; append-only for the app role                         | `lib/audit.ts`                                       |
| Open redirects              | `next` parameter restricted to same-site relative paths                                                                                                     | `web/features/auth/guards.tsx`                       |
| Secrets                     | Env vars only; `.env` git-ignored; config errors report variable names, never values                                                                        | `config.ts`, `.gitignore`                            |

## Known gaps (tracked in the audit register / roadmap)

- Email verification, password reset, MFA (TOTP), invitations: not yet implemented.
- Registration reveals whether an email is registered (409). Accepted until email verification lands, after which registration will respond uniformly (AUD-004).
- `users.password_hash` is readable by the app role; a future query bug could expose hashes across tenants (AUD-022, scheduled with the invitations slice).
- Audit rows with no organisation can be inserted from any context, and `is_platform_action` is writable by the app role (AUD-023, before the super-admin portal).
- Rate-limit and login-throttle state is in memory and resets on restart.
- No CSP for the SPA yet; it will be set in the Nginx config (deployment phase).
- Rate-limit store is in-memory (single instance only).
- Expired-session cleanup job not yet scheduled.

## Rules for contributors

- Never rely on frontend checks for security.
- Every tenant table needs RLS policies; every tenant query goes through the tenant helpers.
- Never log or return secrets, tokens, password hashes or full request bodies.
- Webhooks (later) must verify provider signatures before parsing payloads into business actions.
