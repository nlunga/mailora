# Codebase Audit and Findings Register

## Baseline (2026-12-17)

- **Remote:** `https://github.com/nlunga/mailora.git`. `git ls-remote` returned **no refs**: the repository is an empty baseline.
- **Local directory** `/Users/innocent/Development/ReactJS/mailora` existed but was not a Git checkout. It contained only `Mailora_Master_Development_Prompt.md` and `.DS_Store`; both were preserved. Git was initialised in place (`main`) with `origin` set to the canonical URL.
- **No pre-existing application code**, so there was nothing to audit retrospectively (brief §0.2). This register audits the initial scaffold and every change since.

## Coverage

| Module                                                         | Inspected                            | How                                                                                                        |
| -------------------------------------------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `apps/api` (all files)                                         | Yes                                  | Author self-review + independent review agent (auth, sessions, CSRF, RLS, errors, config) with live probes |
| `apps/api/drizzle` migrations + RLS                            | Yes                                  | Independent review; `psql` inspection of role and table flags; mutation check                              |
| `packages/shared`                                              | Yes                                  | Self-review; independent review of permissions and schemas                                                 |
| `apps/web`                                                     | Yes (auth guards, API client, shell) | Self-review, E2E on desktop + mobile, independent review of guards/client                                  |
| `scripts/setup-local-db.sh`                                    | Yes                                  | Self-review, independent review, executed                                                                  |
| `.github/workflows/ci.yml`                                     | Self-review only                     | **Not executed on GitHub yet**                                                                             |
| `apps/api/src/jobs`, `worker.ts`, `drizzle/0003_job_queue.sql` | Yes                                  | Self-review (slice 4); pg-boss DDL behaviour checked in its source                                         |

Severity scale: P0 critical · P1 high · P2 medium · P3 low · P4 informational (brief §3.3).

## Findings

| ID      | Sev    | Title                                                                                                                            | Location                            | Status                                                               |
| ------- | ------ | -------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- | -------------------------------------------------------------------- |
| AUD-001 | P4     | Dev-only transitive advisory (esbuild ≤0.24.2 via drizzle-kit)                                                                   | `node_modules/@esbuild-kit/*`       | Accepted risk                                                        |
| AUD-002 | P3     | Local Node 22.12 below ESLint 10's engine floor (22.13)                                                                          | dev machine                         | Open (environment)                                                   |
| AUD-003 | P2     | Forced RLS without `BYPASSRLS` on the owner role would make `pg_dump` backups fail                                               | DB roles                            | Fixed                                                                |
| AUD-004 | P3     | Registration reveals whether an email is registered                                                                              | `modules/auth/routes.ts`            | Accepted until email verification (slice 5)                          |
| AUD-005 | P2     | Post-sign-in redirect raced the guard and dropped `?next=` deep links                                                            | `web/features/auth/guards.tsx`      | Fixed                                                                |
| AUD-006 | P3     | Sign-out redirected to `/login?next=/app`                                                                                        | `web/features/auth/session.ts`      | Fixed                                                                |
| AUD-007 | P2     | Duplicate element IDs for the organisation switcher on mobile; drawer had no close button or focus management                    | `web/features/shell/AppShell.tsx`   | Fixed                                                                |
| AUD-008 | P2     | `zod` bundled into the entry chunk                                                                                               | `packages/shared/package.json`      | Fixed                                                                |
| AUD-009 | P3     | Expired sessions are never purged                                                                                                | `sessions` table                    | Fixed                                                                |
| AUD-010 | P4     | Argon2 bursts add ~76 MiB transient RSS (libuv pool × 19 MiB)                                                                    | `modules/auth/password.ts`          | Mitigated (documented `UV_THREADPOOL_SIZE=2`, rate limits)           |
| AUD-011 | P3     | Members list hard-capped at 500 without pagination                                                                               | `modules/organisations/routes.ts`   | Open → slice 5 (invitations)                                         |
| AUD-012 | P4     | Production Nginx/CSP/Docker configuration not yet written                                                                        | deployment                          | Open → slice 21                                                      |
| AUD-013 | **P1** | `TRUST_PROXY=true` trusted every hop: clients could forge their IP, bypass the login rate limit and falsify audit IPs            | `config.ts`, `app.ts`               | **Fixed**                                                            |
| AUD-014 | P2     | No per-account login throttle; rotating IPs could brute-force one account                                                        | `modules/auth/routes.ts`            | Fixed                                                                |
| AUD-015 | P3     | Organisation context was set before the membership check (switch, `/me`, org scope); safe today but fragile                      | `lib/organisation-scope.ts`, routes | Fixed                                                                |
| AUD-016 | P3     | CSRF check matched the raw request target; absolute-form request lines bypassed it                                               | `lib/csrf.ts`                       | Fixed                                                                |
| AUD-017 | P3     | `/api/v1` CSRF exemption would accept cookie sessions on future routes                                                           | `lib/http.ts`                       | Fixed                                                                |
| AUD-018 | P3     | Query errors logged bound parameters (emails, password hashes, token hashes)                                                     | `app.ts`                            | Fixed                                                                |
| AUD-019 | P3     | Sessions had no absolute lifetime; cookie expiry did not match the server                                                        | `modules/auth/sessions.ts`          | Fixed                                                                |
| AUD-020 | P4     | Registering while signed in left the previous session valid                                                                      | `modules/auth/routes.ts`            | Fixed                                                                |
| AUD-021 | P3     | No rate limit on organisation creation/switching                                                                                 | `modules/organisations/routes.ts`   | Fixed                                                                |
| AUD-022 | P3     | `users`/`sessions` have no RLS and `password_hash` is selectable by the app role                                                 | DB grants                           | Open → slice 5 (column-level grants + SECURITY DEFINER login lookup) |
| AUD-023 | P4     | Audit rows: `organisation_id IS NULL` insertable from any context; `is_platform_action` and `actor_user_id` not bound to context | `0001_row_level_security.sql`       | Open → before the super-admin portal (slice 20)                      |
| AUD-024 | P4     | Login does one extra audit INSERT for existing accounts (small timing signal)                                                    | `modules/auth/routes.ts`            | Accepted risk (throttles now bound probing)                          |
| AUD-025 | P4     | `safeNextPath` used string matching (`/\t/evil` slipped through, though the router neutralised it)                               | `web/features/auth/guards.tsx`      | Fixed                                                                |
| AUD-026 | P4     | Non-Fastify 4xx error messages were passed straight to clients                                                                   | `app.ts`                            | Fixed                                                                |

Counts (26 findings): P0 0 · P1 1 (fixed) · P2 5 (all fixed) · P3 12 (8 fixed, 1 accepted, 3 open) · P4 8 (3 fixed, 1 mitigated, 2 accepted, 2 open).

## Evidence for fixed findings

| ID              | Regression test / verification                                                                                                                                         |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AUD-003         | `tenancy.test.ts` fixtures as owner; `scripts/setup-local-db.sh` grants `BYPASSRLS`; `role-check.ts` + manual check: API with owner URL in production exits 1          |
| AUD-005/006/007 | `e2e/tests/auth-and-organisations.spec.ts` (deep-link return, sign-out URL, mobile drawer focus/close), desktop + mobile                                               |
| AUD-008         | `vite build`: entry 136 → 113 KB gzip                                                                                                                                  |
| AUD-009         | `jobs.test.ts`: purge correctness, batching, idempotency, and an end-to-end worker run as the app role                                                                 |
| AUD-013         | `hardening.test.ts` "rate-limits on the proxy-appended address…"; `config.test.ts` rejects `true`. **Mutation-checked:** reverting to blanket trust fails the test     |
| AUD-014         | `hardening.test.ts` per-account throttle tests; `login-throttle.test.ts`                                                                                               |
| AUD-015         | `hardening.test.ts` stale-organisation test; all tenancy tests                                                                                                         |
| AUD-016         | `hardening.test.ts` raw-socket absolute-form test. **Mutation-checked:** reverting the prefix check fails it (an `inject()` version did not catch it and was replaced) |
| AUD-017         | `hardening.test.ts` `/api/v1` cookie test                                                                                                                              |
| AUD-018         | `log-serializers.test.ts`                                                                                                                                              |
| AUD-019         | `hardening.test.ts` absolute-expiry tests; migration `0002_session_absolute_expiry.sql` (expand-only)                                                                  |
| AUD-020         | `hardening.test.ts` "deletes the old session row"                                                                                                                      |
| AUD-021         | `hardening.test.ts` organisation creation limit                                                                                                                        |
| AUD-025         | `guards.test.ts` origin-escape cases                                                                                                                                   |
| AUD-026         | `hardening.test.ts` error-handler tests                                                                                                                                |

## Hypotheses (not verified)

- Whether Nginx forwards absolute-form request lines unchanged. Moot after AUD-016, but recheck with the real proxy config.
- @fastify/rate-limit keeps separate per-route buckets, so login and register each allow N/min per IP. This is not a bypass.
