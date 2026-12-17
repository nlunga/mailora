# Code Review Log

## 2026-12-17: Slices 1–3: repository baseline, foundation, identity/organisations/RBAC/RLS

- **Files/modules:** entire repository (all first-party files are new in this change).
- **Intended behaviour:** register/login/logout, server-side sessions, organisation create/switch, members list, RBAC model, RLS tenant isolation, web shell and design system, CI, documentation.
- **Reviewer type:** (1) author self-review; (2) **independent review** by a separate review agent (read-only, with live probes against the test database) covering auth, sessions, CSRF, RLS, error handling, config, web guards.

### Checks executed (final state)

| Command                                              | Result                                                          |
| ---------------------------------------------------- | --------------------------------------------------------------- |
| `npm run format:check`                               | Pass                                                            |
| `npm run lint`                                       | Pass (first run failed on an unused import; fixed)              |
| `npm run typecheck` (shared, api, web, e2e)          | Pass                                                            |
| `npm test`                                           | Pass: shared 17, api 66, web 18 (101 tests)                     |
| `npm run build`                                      | Pass; web entry 113 KB gzip                                     |
| `npm run e2e` (Chromium desktop + Pixel 7)           | Pass: 5 passed, 1 skipped (mobile-only drawer test on desktop)  |
| `npm audit --omit=dev --audit-level=high`            | Pass, 0 vulnerabilities                                         |
| `npm audit` (incl. dev)                              | 4 moderate, dev-only (AUD-001)                                  |
| RLS mutation check (disable RLS on test DB)          | 4 DB-level isolation tests failed as expected; RLS restored     |
| Hardening mutation checks (proxy trust, CSRF prefix) | Each reintroduced bug failed its regression test; code restored |
| Production build start with owner role               | Exits 1 with RLS-bypass message (expected)                      |
| CI workflow on GitHub                                | **Not run** (not pushed)                                        |

### Findings

Self-review and E2E: AUD-003, AUD-005 to AUD-008 (all fixed), AUD-009 to AUD-012 (tracked).
Independent review: 1 × P1 (AUD-013), 8 × P3, 5 × P4. All P1/P2 fixed with regression tests;
remaining items tracked in [`audits/CODEBASE_AUDIT.md`](audits/CODEBASE_AUDIT.md).

### Outstanding risks

AUD-022 (password_hash readable by the app role), AUD-023 (audit-row forgery within app role),
AUD-009 (session cleanup), CI not yet executed remotely, deployment configuration unverified.

**Final status: Approved with documented non-blocking follow-ups.** No open P0/P1/P2 findings.

## 2026-12-17: Slice 4: job runner, worker process, expired-session cleanup

- **Files/modules:** `apps/api/src/jobs/*`, `apps/api/src/worker.ts`, `apps/api/scripts/pgboss-sql.ts`, `apps/api/drizzle/0003_job_queue.sql`, `apps/api/src/db/client.ts`, `apps/api/test/jobs.test.ts`, package scripts, docs.
- **Intended behaviour:** pg-boss queue installed by migration; a worker process running as the restricted DB role; hourly purge of expired sessions (closes AUD-009).
- **Reviewer type:** **self-review** (deliberate second pass). No independent agent was used for this slice. Its migration is generated vendor DDL plus guarded grants, and it does not touch auth or tenant data paths.

### Checklist notes

- Least privilege: the app role gets DML/EXECUTE on `pgboss` only. pg-boss runtime DDL is ruled out by disabling migrate/createSchema/reindex and forbidding partitioned queues; verified by reading `pg-boss/dist/plans.js` (`create_queue` creates tables only for partitioned queues).
- Idempotency/concurrency: the purge is a set-based `DELETE`, safe to retry or run concurrently. pg-boss sends cron jobs once across instances.
- Resource bounds: 5,000-row batches, max 100 per run, 60 s statement timeout, `localConcurrency: 1`, 3 + 2 worker connections.
- Upgrade safety: pg-boss pinned to an exact version; the drift test fails on schema mismatch.
- Migration: `BEGIN`/`COMMIT` stripped so Drizzle's transaction stays atomic; applied cleanly to the dev, test and e2e databases.

### Checks executed

| Command                                     | Result                                                                  |
| ------------------------------------------- | ----------------------------------------------------------------------- |
| `npm run check`                             | Pass: shared 17, api 72, web 18 (107 tests); build ok                   |
| `npm run e2e`                               | Pass: 5 passed, 1 skipped by design                                     |
| `npm audit --omit=dev --audit-level=high`   | 0 vulnerabilities                                                       |
| Production worker start, idle 26 s, SIGTERM | Started as app role, schedule registered, ~22–29 MB RSS, exited in ~2 s |

### Findings

None new. AUD-009 fixed.

**Final status: Approved.**

## 2026-12-17: Slice 5: platform email, verification, password reset, invitations and team management

- **Files/modules:**
  - API: `mail/`, `types/nodemailer.d.ts`, `jobs/{platform-email,queue,worker,config,session-cleanup}.ts`, `worker.ts`, `server.ts`, `modules/auth/{tokens,account-routes,routes}.ts`, `modules/invitations/routes.ts`, `modules/organisations/team-routes.ts`, `lib/http.ts`, `db/role-check.ts`, `app.ts`.
  - Migrations: `drizzle/0004_tokens_and_invitations.sql`, `drizzle/0005_invitations_rls_and_credential_access.sql`.
  - Shared: `schemas/account.ts`, name rules in `schemas/auth.ts`, `api-types.ts`.
  - Web: verify-email, forgot/reset-password and invitation pages; Team page rewrite; verification banner; `SelectField`, `ConfirmButton`, `use-url-token`.
  - Tooling: `scripts/setup-local-db.sh`, `apps/api/vitest.config.ts`, `e2e/mail-sink.ts`, Playwright worker and sink servers, `.env.example`.
- **Intended behaviour:**
  - The worker sends platform email over SMTP (MailHog/Mailpit locally).
  - Email verification, password reset (signs out everywhere, sends a change notice), and invitations with role assignment through `canAssignRole`.
  - Member role changes, removal and leaving, always keeping at least one owner.
  - Fixes AUD-022.
- **Reviewer type:** (1) author self-review; (2) **independent review** by a separate read-only review agent, which ran the test suite and probed grants, policies and function ACLs with `psql`.

### Design notes checked

- **Job payloads** carry ids only. The worker mints each token itself and commits its hash before sending, so no token or address sits in the queue.
- **Tokens:** 256-bit, stored as SHA-256. Redemption is a single conditional `UPDATE`, which makes it single-use, purpose-bound and expiry-checked. A newer token supersedes older ones.
- **Invitations:**
  - Forced RLS.
  - The invitee is resolved through an exact-match `SECURITY DEFINER` lookup (`search_path` pinned, PUBLIC execute revoked).
  - Acceptance is atomic, requires the invited email, and re-checks the inviter's authority.
- **Last-owner invariant:** owner rows are locked in id order, and the caller's role is re-read under lock.

### Checks executed (final state)

| Command                                            | Result                                                                                                                                                                                                                               |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `npm run check`                                    | Pass: shared 18, api 124, web 35 (177 tests); build ok                                                                                                                                                                               |
| `npm run e2e` (desktop + Pixel 7)                  | Pass: 11 passed, 1 skipped by design; three consecutive clean runs                                                                                                                                                                   |
| `npm run e2e:screenshots`                          | Pass; new screenshots for forgot-password, verification, invitation, team (desktop + mobile)                                                                                                                                         |
| `npm audit --omit=dev --audit-level=high`          | 0 vulnerabilities                                                                                                                                                                                                                    |
| Mutation checks (14)                               | All caught: role/email/last-owner/single-use/purpose/session-revocation/suspended/revoke checks, SSR source resolution, inviter re-check, per-requester throttle key, `password_hash` drift check, error sanitising, resend cooldown |
| `scripts/setup-local-db.sh` re-run on dev/test/e2e | `password_hash` not selectable by `mailora_app` afterwards                                                                                                                                                                           |

### Findings

The independent review found 0 P0/P1, 1 P2, 6 P3 and several P4 issues. They are recorded as AUD-027 to AUD-040. The P2 and every P3 are fixed or mitigated, each with a regression test (except AUD-030, see below).

The self-review, screenshot inspection and E2E runs found AUD-041 to AUD-044 (two P2, two P3). All four are fixed.

### Follow-ups

- **AUD-030:** no deterministic concurrency test; the fix rests on the lock-order reasoning.
- **AUD-037:** finished invitations are not purged yet. The app role needs an organisation context under RLS, so this wants a dedicated maintenance path.
- **AUD-004:** whether registration should defer sign-in until verification is a product decision for the owner.
- **AUD-011:** still open; moved to slice 6.

**Final status: Approved with follow-ups.**
