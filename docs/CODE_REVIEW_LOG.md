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
