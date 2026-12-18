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

## 2026-12-17: Slice 6: contacts, audiences, tags, custom fields and consent history

- **Files/modules:**
  - API: `modules/contacts/{service,taxonomy-routes,contact-routes}.ts`, `lib/pagination.ts`, members pagination in `modules/organisations/routes.ts`, `findPgError` export in `lib/errors.ts`, `app.ts`.
  - Migrations: `drizzle/0006_contacts_and_audiences.sql` (hand-ordered), `0007_contacts_rls.sql`, `0008_suppression_list.sql`.
  - Shared: `contacts.ts`, `schemas/contacts.ts`, `api-types.ts`.
  - Web: Contacts list (bulk actions), contact detail, new contact, Audiences, Fields & tags; `Checkbox`, `use-debounced`; Team page "Load more"; `Alert` accepts `className`.
  - Tooling: E2E web server runs with `--bypass-lock` beside local dev (Vite 8).
- **Intended behaviour:** per-organisation contacts with per-audience subscription status, address-level suppression, typed custom fields, tags, append-only history, keyset lists and bulk actions; consent attestation for manual subscribes; unsubscribes are permanent for team actions. Fixes AUD-011.
- **Reviewer type:** (1) author self-review, including screenshot inspection; (2) **independent review** by a separate read-only review agent, which ran the suites, probed the API with throwaway tests and ran `EXPLAIN` as the app role.

### Design notes checked

- **Composite foreign keys** on `(organisation_id, id)` between tenant tables; the owner role (BYPASSRLS) still cannot link two organisations' rows (tested).
- **Forced RLS** on all eight new tables; `contact_events` and `suppressed_addresses` are select/insert only.
- **Effective state** has one definition (`effectiveState`), used by the list filter, audience counts and detail page.
- **History** records changed field names, not values; deleting a contact audits only its id.

### Checks executed (final state)

| Command                                   | Result                                                                                                                        |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`                           | Pass: shared 26, api 164, web 50 (240 tests); build ok; web entry chunk 115 KB gzip, contacts pages 2–3.5 KB each             |
| `npm run e2e` (desktop + Pixel 7)         | Pass: 13 passed, 1 skipped by design                                                                                          |
| `npm run e2e:screenshots`                 | Pass; eight new screenshots under `docs/screenshots/contacts/`                                                                |
| `npm audit --omit=dev --audit-level=high` | 0 vulnerabilities                                                                                                             |
| Mutation checks (17)                      | 16 caught. The cursor key pattern (AUD-048) survives alone because the 22007/22008 mapping catches the same input: two layers |
| Migrations 0006–0008 on dev/test/e2e      | Applied; RLS enabled and forced verified with `psql`                                                                          |

### Findings

The independent review found 1 P1, 4 P2, 4 P3 and 4 P4 issues (AUD-045 to AUD-057). The P1 (re-subscribing an unsubscribed contact via pending or removal) and every P2 and P3 are fixed with regression tests; two P4s are fixed, one accepted, one open. Fixing AUD-047 (unused trigram indexes) leaves search as an indexed scan of the organisation's rows, tracked as AUD-058.

The self-review found AUD-059 and AUD-060 (both fixed) and three layout problems in the screenshots (fixed).

### Follow-ups

- **AUD-058:** contact search speed on large lists is unmeasured.
- **AUD-055:** history is capped at the latest 100 events.
- **AUD-051:** no deterministic deadlock test; the fix rests on the fixed lock order.
- Lifting a suppression-list entry is reserved for the person's own confirmation (forms, slice 17).

**Final status: Approved with follow-ups.**

## 2026-12-18: Slice 7: CSV contact import and export

- **Files/modules:**
  - API: `modules/imports/{staging,process,routes}.ts`, `modules/contacts/{export-routes,filters}.ts` (list filters extracted from `contact-routes.ts`), `jobs/{queue,worker,session-cleanup}.ts`, `config.ts` (`IMPORT_MAX_BYTES`, `IMPORT_MAX_ROWS`), `app.ts`.
  - Migration: `drizzle/0009_contact_imports.sql` (hand-ordered index before FK; RLS; two `SECURITY DEFINER` maintenance functions).
  - Shared: `imports.ts` (statuses, start schema, mapping suggestions, row validator, CSV output with formula neutralising), `api-types.ts`.
  - Web: Import contacts page (upload + history), import detail (mapping with preview, progress, result), Import/Export on Contacts; `apiUpload` sends the file as the raw body.
  - Tooling: E2E setup now runs migrations (AUD-074); dependency `csv-parse` 7.0.3 (MIT, no dependencies).
- **Intended behaviour:** brief §8 import validation, previews, error reporting and background batches without loading the file into memory; export of the filtered list. Imports never alter existing memberships, so they cannot re-subscribe anyone; listed addresses come back suppressed; subscribed imports need consent attestation.
- **Reviewer type:** (1) author self-review, including screenshot inspection and load runs on the dev servers; (2) **independent review** by a separate read-only review agent (ran the suites, probed jsonb and csv-parse behaviour).

### Checks executed (final state)

| Command                                   | Result                                                                                                                                         |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`                           | Pass: shared 36, api 201, web 61 (298 tests); build ok; entry chunk 114.9 KB gzip; import pages 1.7–3.5 KB gzip                                |
| `npm run e2e` (desktop + Pixel 7)         | Pass: 15 passed, 1 skipped by design (new: import → problem report → export)                                                                   |
| `npm run e2e:screenshots`                 | Pass; four new screenshots (`import-mapping-desktop/mobile`, `import-result`, `imports-desktop`)                                               |
| `npm audit --omit=dev --audit-level=high` | 0 vulnerabilities                                                                                                                              |
| Mutation checks (24 distinct)             | All caught after the fixes. Before them, "cancel ignored between batches" survived (no mid-run cancel test); the review flagged the same gap   |
| Migrations from empty                     | All ten applied to a throwaway database, then dropped; 0009 patched into dev/test/e2e by hand (it was edited before ever leaving this machine) |
| Load (dev servers, this Mac)              | 100,000 rows / 7.7 MB: upload 4.5 s, import 20.7 s, worker peak about 97 MB; export of 132,500 contacts 4.6–7.4 s, API peak about 108 MB       |

### Findings

- **Independent review:** no P0–P2 issues; 4 P3 and 7 P4 (AUD-061 to AUD-072).
  - All four P3s are fixed with tests: NUL bytes, first-invalid-occurrence duplicates, stuck imports, and starting an expired upload.
  - Of the P4s, four are fixed (row numbers, apostrophe round trip, stale uploads, polling and `aria-live`).
  - Four P4s are accepted with reasons: the concurrent-create re-lock, attempt counting on runs over 3 hours, writes to fields deleted mid-run, and an expired report link.
- **Self-review:**
  - Measurement found a quadratic duplicate pre-pass (AUD-073, 48 s for 20,000 rows).
  - A wrong `singletonKey` claim (AUD-075).
  - The unmigrated E2E database (AUD-074).
  - A design limit recorded as AUD-076: the export is a synchronous streamed download.
  - Two layout problems in the mobile preview and a duplicated page heading, all fixed.

### Follow-ups

- Measure import, export and memory on the 2 vCPU / 2 GB target host, with the production build.
- Nginx `client_max_body_size` ≥ `IMPORT_MAX_BYTES` and request buffering off for `/api/imports` (deployment phase).
- AUD-068 before raising `IMPORT_MAX_ROWS`; AUD-076 if exports of very large lists become common.

**Final status: Approved with follow-ups.**

## 2026-12-18: Slice 8: segments

- **Files/modules:**
  - API: `modules/segments/{compile,service,routes}.ts`; segment filter on the contact list and export; `tagsFor` moved to `contacts/service.ts`; contact search case folding (`contacts/filters.ts`).
  - Migration: `drizzle/0010_segments.sql` (forced RLS, four policies, checks).
  - Shared: `segments.ts` (definition schema, operators, `segmentProblems`), `api-types.ts`, `segmentId` in the contact list query.
  - Web: Segments list, segment editor with builder and live preview, Segment filter on Contacts, navigation entry; `TextField` `hideLabel`.
  - Docs: ADR-0005.
- **Intended behaviour:** brief §4 "create subscriber segments". Saved filters over contacts, re-evaluated at each use; never silently widened when something they name is deleted.
- **Reviewer type:** (1) author self-review, including screenshot inspection and timing on the dev database; (2) **independent review** by a separate read-only review agent (ran the suites; probed with throwaway tests and `psql`).

### Checks executed (final state)

| Command                                   | Result                                                                                                        |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `npm run check`                           | Pass: shared 43, api 219, web 72 (334 tests); build ok; entry chunk 115.1 KB gzip; segment editor 6.5 KB gzip |
| `npm run e2e` (desktop + Pixel 7)         | Pass: 17 passed, 1 skipped by design (new: build → save → filter contacts → count)                            |
| `npm run e2e:screenshots`                 | Pass; three new screenshots under `docs/screenshots/segments/`                                                |
| `npm audit --omit=dev --audit-level=high` | 0 vulnerabilities                                                                                             |
| Mutation checks (18)                      | All caught                                                                                                    |
| Migration 0010                            | Applied to dev; test and E2E databases migrate themselves; RLS forced, verified with `psql`                   |
| Timing (dev servers, this Mac)            | Count + 10-contact sample over 232,500 contacts: 54–168 ms                                                    |

### Findings

- **Independent review:** no P0 or P1. One P2: year-0000 dates caused 500s (AUD-077). Four P3s: case folding (AUD-078), an unlimited segment-filtered list and an ineffective timeout (AUD-079), select errors not linked for screen readers (AUD-080). Eight P4s (AUD-081 to AUD-088). All are fixed, with tests except AUD-088 (a lock added; checked by inspection).
- **Self-review:** condition-row layout problems in the screenshots (AUD-089) and a stale-count guard that never matched (AUD-090), both fixed.

### Follow-ups

- Campaigns (slice 12) must evaluate a segment once at send time and freeze the recipient list.
- Measure tag, audience and custom-field conditions on the target host; substring conditions scan the organisation's rows (AUD-047).
- No test drives the 503 path through a route; the timeout mapping and the effective limit are tested directly.

**Final status: Approved with follow-ups.**
