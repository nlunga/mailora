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

## 2026-12-18: Slice 9: email document model and MJML renderer

- **Files/modules:**
  - Shared: `email/document.ts` (versioned design schema), `email/merge-tags.ts` (tag grammar, context-aware `fillMergeFields`, `personaliseText`), `email/lint.ts`, `email/starter.ts`; `EmailPreview` in `api-types.ts`.
  - New package `packages/email` (`@mailora/email`): `to-mjml.ts`, `sanitize.ts`, `merge.ts` (tokeniser), `plain-text.ts`, `render.ts`, `pool.ts` + `render-worker.ts`.
  - API: `modules/email/routes.ts` (`POST /api/email/preview`), renderer pool on the app (closed on shutdown), `EMAIL_SOCIAL_ICON_BASE_URL` and `EMAIL_RENDER_TIMEOUT_MS`.
  - Build: package added to the root build; E2E typecheck resolves workspace sources.
  - Docs: ADR-0006; screenshots in `docs/screenshots/email/`.
- **Intended behaviour:** brief §9.8: a structured, validated document as the source of truth; MJML rendering with responsive layout, inlined CSS, a plain-text alternative, link and image checks, accessible markup and a compatibility report; rendering never blocks requests.
- **Reviewer type:** (1) author self-review, including screenshot inspection and measurements; (2) **independent review** by a separate read-only review agent (probes in a scratch directory, parse5 checks of filled output), then (3) **independent re-review** of the fixes by the same agent.

### Checks executed (final state)

| Command                                   | Result                                                                                                                      |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`                           | Pass: email 33, shared 59, api 228, web 72 (392 tests); build ok; web entry chunk unchanged at 115.1 KB gzip                |
| `npm run e2e` (desktop + Pixel 7)         | Pass: 17 passed, 1 skipped by design                                                                                        |
| `npm run e2e:screenshots`                 | Pass; sample newsletter at desktop and phone widths, personalised, in `docs/screenshots/email/`                             |
| `npm audit --omit=dev --audit-level=high` | 0 high or critical; 41 moderate from MJML's dependencies, accepted (AUD-091)                                                |
| Mutation checks (32)                      | 31 caught; 1 equivalent (a redundant branch, deleted)                                                                       |
| Built package under plain `node`          | Worker resolves from `dist`; renders                                                                                        |
| Measurements (this Mac, built code)       | 20-row email: cold 1.2 s, warm p50 22 ms / p95 34 ms, event-loop lag ≤ 2.2 ms, RSS 76 → 175–210 → 93 MB after idle shutdown |

### Findings

- **Independent review:** two P1s. Merge tags were filled by a regex over finished HTML, so a tag could span markup (AUD-093). Contact values could become `javascript:` links (AUD-094). The fix was a redesign: per-render random tokens with a recorded context, filled by escaping, URL validation or percent-encoding. P3s: the shared worker could be tied up by heavy HTML (AUD-095), and the renderer trusted its input (AUD-096). P4s: AUD-097 to AUD-101.
- **Re-review:** confirmed both P1s and AUD-096 fixed and found no way to break the token design. It found a race in the per-user guard (AUD-105, P3), a remaining minifier cost (AUD-095, now capped at 1,500 HTML elements), a lint/sanitiser mismatch (AUD-106), and notes (AUD-107, AUD-108). All addressed.
- **Self-review:** fonts with quoted names crashed rendering (AUD-102, found by the screenshot test); stacked images were not fluid on phones (AUD-103, found in screenshots); the E2E typecheck depended on built output (fixed); accepted: MJML advisories (AUD-091), Outlook visibility limits (AUD-104); mitigated: third-party social icons (AUD-092).

### Follow-ups

- Self-host social icons and set `EMAIL_SOCIAL_ICON_BASE_URL` before any sending (slice 12).
- Templates and campaigns must store the document and render it, never stored HTML, and fill each output once with `fillMergeFields`; build send-time values only from the organisation's known merge tags.
- Per-organisation render limits with plans (billing slice); measure rendering on the target VPS.
- The builder UI (slice 10) should surface lint and render issues by block id.

**Final status: Approved with follow-ups.**

## 2026-12-18: Slice 10: saved email designs and the visual builder

- **Files/modules:**
  - Shared: `email/designs.ts` (create/update schemas with revision, `designNameSchema`, `copyName`); `restoreMergeTags` in `email/merge-tags.ts`; a 200 KB document size cap and `utf8Length` in `email/document.ts`; `DesignSummary`/`DesignDetail`/`DesignSaved` in `api-types.ts`.
  - API: migration `0011_email_designs` (forced RLS, four policies); `modules/designs/routes.ts` (list, get, create, revision-checked save, duplicate, delete); path-keyed validation errors shared with the preview route.
  - Web: `features/designs/` — designs list; full-screen lazy builder (`builder/`): pure model and reducer with history, drop logic, rich-text converter and inline editor, canvas, library (blocks, sections, layouts), inspector, preview pane, issues, export, autosave hook; nav item and routes.
  - Tests: `designs.test.ts`; web model, drop, rich-text, editor, autosave, API and page tests; `email-builder.spec.ts`; builder screenshots.
  - Docs: ADR-0007; screenshots in `docs/screenshots/builder/`.
- **Intended behaviour:** brief §9.1–9.5 and §9.10: component library, canvas, inspector, toolbar with save status, undo/redo, device previews, issues and export; drag and drop with keyboard and click alternatives; inline editing; autosave that never silently overwrites another person's work.
- **Reviewer type:** (1) author self-review, including screenshot inspection, browser measurements and mutation checks; (2) **independent review** by a separate read-only review agent (probe tests in a scratch directory). The fixes for its findings were verified by tests, mutation checks and measurement, **not by a second independent re-review**.

### Checks executed (final state)

| Command                                   | Result                                                                                                                                                                       |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`                           | Pass: email 33, shared 61, api 240, web 118 (452 tests); build ok; entry chunk 115.5 KB gzip (budget 130); builder chunk 27.9 KB gzip, loaded on demand                      |
| `npm run e2e` (desktop + Pixel 7)         | Pass: 23 passed, 3 skipped by design (drag and keyboard tests on the touch profile; one earlier skip)                                                                        |
| Builder screenshots                       | Designs list, editing, mobile preview and checks in `docs/screenshots/builder/`, reviewed                                                                                    |
| `npm audit --omit=dev --audit-level=high` | 0 high or critical (moderate advisories from MJML's dependencies, AUD-091)                                                                                                   |
| Mutation checks (34)                      | 31 caught; 3 survivors each covered by a tested second layer (row lock and revision-guarded UPDATE, caught together by a race test; list organisation filter, caught by RLS) |
| Measurements (this Mac)                   | 496-block model: edit 0.008 ms, checks 0.55 ms, schema 1.2 ms (p50). Browser, 493 blocks: 2 block renders per keystroke (dev StrictMode), slowest key event 56 ms            |

### Findings

- **Independent review:** no P0 or P1; tenant isolation, authorisation, the revision check, the rich-text converter, the preview sandbox and export were probed and held. P2s: edits typed during an in-flight save were lost on leaving, with no warning when changes could not be saved (AUD-109); valid documents could exceed the API body limit (AUD-110); canvas memoisation was defeated by the context, contradicting the performance doc (AUD-111); rows and blocks were not keyboard-selectable (AUD-112). P3s: 403/404 retried forever (AUD-113); name not validated before saving (AUD-115); preview and export colliding on the render guard (AUD-116); Delete from inspector controls (AUD-117). P4s: AUD-114, 118, 119 (accepted), AUD-120 (mitigated). All P2 and P3 findings fixed with tests.
- **Self-review:** autosave looped on 400 and retried 413 forever (AUD-121); focusing text without changes recorded an edit (AUD-122, found in screenshots); a late-attached rejection made a slice 9 pool test flaky (AUD-123); mutation survivors led to a revision-guarded UPDATE, a deterministic race test, and rename-audit and export-fallback tests.

### Follow-ups

- Slice 11: version history, templates, brand kits, reusable sections (versioned), image uploads and library (or an image proxy, AUD-120).
- Slice 12: campaigns copy the design's document at creation; test sends from the builder once delivery exists.
- Measure the builder in a production build on modest hardware; consider a layers panel for very long emails.

**Final status: Approved with follow-ups.**

## 2026-12-18: Slice 11: templates, version history, saved sections and brand kits

- **Files/modules:**
  - Shared: `email/brand.ts` (brand kit schema, `applyBrandKit`, `brandIssues`), `email/sections.ts` (saved rows, publish with `basedOn`), `email/designs.ts` (kinds, categories, version limits, restore), `email/document.ts` (`row.savedSection`, `image.brandLogo`, `settings.brandKitId`), `api-types.ts`.
  - API: migration `0012_templates_sections_brand` (forced RLS on four tables; version tables without UPDATE policies; composite foreign keys); `modules/designs/{routes,service,versions}.ts`; `modules/sections`, `modules/brand`, `modules/templates` (10 built-in templates).
  - Web: templates page, brand kits page, `Dialog`; builder: Template badge and details, save as template, history panel, saved-section library and panel, brand kit section and checks, thumbnails.
  - Tests: `templates.test.ts`, `sections-brand.test.ts`, `brand.test.ts`; web page, drop, autosave, history and dialog tests; `templates.spec.ts`; screenshots.
  - Docs: ADR-0008; database, security, performance, testing, architecture and roadmap updates; screenshots in `docs/screenshots/templates/`.
- **Intended behaviour:** brief §9.5–9.7 and §10: a template library with categories, search, previews and copying; organisation templates; brand kits applied to emails with consistency warnings; reusable versioned sections that never change sent or other emails unexpectedly; design version history with restore.
- **Reviewer type:** (1) author self-review, including screenshot inspection and mutation checks; (2) **independent review** by a separate read-only review agent, with probe tests against the development database. Fixes for its findings were verified by tests and mutation checks, not re-reviewed.

### Checks executed (final state)

| Command                                   | Result                                                                                                                                                                                                  |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`                           | Pass: email 33, shared 66, api 266, web 133 (498 tests); build ok; entry chunk 115.9 KB gzip (budget 130); builder 16.9 KB plus shared canvas 11.5 KB gzip on demand                                    |
| `npm run e2e` (desktop + Pixel 7)         | Pass: 27 passed, 5 skipped by design (the section and history flows run on desktop only)                                                                                                                |
| Screenshots                               | Template library, brand kit editor, saved-section copy and version history in `docs/screenshots/templates/`, reviewed                                                                                   |
| `npm audit --omit=dev --audit-level=high` | 0 high or critical (41 moderate from MJML's dependencies, AUD-091)                                                                                                                                      |
| Mutation checks (22)                      | 19 caught. 3 survivors, each behind a tested first layer: the revision- and version-guarded UPDATEs behind row-locked checks (restore, section publish); the default-kit organisation filter behind RLS |
| Measurements                              | Built-in library response 41 KB (5.2 KB gzip)                                                                                                                                                           |

### Findings

- **Independent review:** no P0 or P1. Tenant isolation, RLS, composite keys, permissions, cross-design restore, cross-organisation section publish, the default-kit race, the publish race and the named-version limit were probed and held. P2: a line break in a template description stopped every save (AUD-124, fixed). P3: version storage growth (AUD-125, mitigated), a 5 MB worst-case sections list (AUD-126, deferred to 11b), edits lost during a restore (AUD-127, fixed), thumbnails refetched on any design change (AUD-128, fixed). P4: AUD-129–135 (restore snapshot kept and dialog drag-close fixed; others accepted or open with reasons).
- **Self-review:** over-broad query invalidation would have remounted the builder; concurrent "make default" requests could break the unique index (advisory lock added before the review); the migration created a foreign key before its unique index. Mutation checks found two test gaps (per-kind limits, white and black always allowed), now tested, and colour checks now ignore case.
- **Unreproduced:** one web test failed once in the reviewer's first run and never again in 13 reruns (noted under hypotheses).

### Follow-ups

- Slice 11b: image uploads and library (AUD-120); list saved sections without rows (AUD-126).
- Billing slice: per-organisation storage quotas for versions and sections (AUD-125).
- Accessibility pass: tab panels on the templates page, keyboard handling for the builder's More menu (AUD-134).
- Slice 12: campaigns copy the design's document at creation.

**Final status: Approved with follow-ups.**

## 2026-12-19: Slice 12: campaigns

- **Files/modules:**
  - Shared: `campaigns.ts` (limits, statuses, schemas, free-mail domains), `api-types.ts` (campaign types; `DesignDetail.campaign`), `email/designs.ts` (`StoredDesignKind`).
  - API: migrations `0013_campaigns` (three tenant tables with forced RLS, composite and `SET NULL (column)` foreign keys, purge function) and `0014_campaign_review_fixes`; `modules/campaigns/{routes,check,recipients}.ts`; design routes, service and versions (campaign emails editable only as drafts, with `campaigns:write`); `renderAsUser` extracted from the preview route; jobs `campaigns.dispatch` and `campaigns.test-email`, transactional enqueue (`tx-executor.ts`), hourly sweeps.
  - Web: campaign list and campaign pages, builder support for campaign emails, autosave stop on `CAMPAIGN_LOCKED`, `/unsubscribe/test` page, nav item.
  - Tests: `campaigns.test.ts` (API, 17), `campaigns.test.ts` (shared, 5), `CampaignsPage.test.tsx`, `CampaignPage.test.tsx`, autosave; `campaigns.spec.ts`; screenshots.
  - Docs: ADR-0009; database, security, performance, testing, architecture and roadmap updates; screenshots in `docs/screenshots/campaigns/`.
- **Intended behaviour:** brief §11: compose (sender, subject, preview text, audience, segment, exclusions), pre-send checks, test emails, send now or schedule, campaign states. Never include unsubscribed or suppressed contacts. Delivery itself is slice 13: campaigns stop at `queued`, with recipients and email frozen, and nothing is sent to contacts.
- **Reviewer type:** (1) author self-review, including screenshot inspection and mutation checks; (2) **independent review** by a separate read-only review agent. Fixes for its findings were verified by tests and mutation checks, not re-reviewed.

### Checks executed (final state)

| Command                                   | Result                                                                                                                                                                                                                                                                                              |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`                           | Pass: email 33, shared 71, api 283, web 144 (531 tests); build ok; entry chunk 116.2 KB gzip (budget 130); campaign pages 3.3 and 5.2 KB gzip on demand                                                                                                                                             |
| `npm run e2e` (desktop + Pixel 7)         | Pass: 29 passed, 5 skipped by design. The campaign flow checks the test email in the SMTP sink and the worker queuing a "send now" campaign                                                                                                                                                         |
| Screenshots                               | Campaign list and campaign page in `docs/screenshots/campaigns/`, reviewed                                                                                                                                                                                                                          |
| `npm audit --omit=dev --audit-level=high` | 0 high or critical (41 moderate from MJML's dependencies, AUD-091)                                                                                                                                                                                                                                  |
| Mutation checks (20)                      | 18 caught. Survivors: the test-email limit re-check under its lock (behind a tested pre-check; matters only for concurrent requests); `campaigns:send` on scheduling (equivalent today: no role has `campaigns:write` without `campaigns:send`; the role matrix is tested in `permissions.test.ts`) |
| Migrations                                | 0013 and 0014 applied to the development, test and E2E databases                                                                                                                                                                                                                                    |

### Findings

- **Independent review:** no P0 or P1. Tenant isolation (RLS on all three tables, composite keys, ids checked against the organisation, members-only test recipients), recipient eligibility (subscribed, active, unsuppressed; exclusions fail closed), lock order, permissions on every design and version write path, the transactional enqueue and the `SECURITY DEFINER` function were traced and held. P2: campaigns could stay "scheduled" forever when dispatch never completed (AUD-136, fixed); test-send content was left behind on failure and retries could resend (AUD-137, fixed). P3: the RESTRICT design key (AUD-139, not reproduced, hardened), a slow count failing campaigns at send time (AUD-140), the send dialog stuck after `RECIPIENTS_CHANGED` (AUD-142), wording that implied delivery (AUD-143), all fixed. P4: AUD-138, 141, 144, 146 and 148 fixed; AUD-145 open for slice 13.
- **Self-review:** a migration edited after it was applied was rolled back and re-applied on the development and test databases (the test database lacked the purge function until then); migration foreign keys were reordered after their unique indexes; React's purity rule caught a `Date.now()` in render (now the query's fetch time). Mutation checks found two test gaps (a rescheduled campaign's earlier job; excluded segments that are unknown for a contact), both now tested.

### Follow-ups

- Slice 13: deliver `queued` campaigns from `sent_document` and `campaign_recipients`; decide recipient history on contact deletion (AUD-145); load-test counting and freezing (AUD-147); self-host social icons (AUD-092).
- Slice 14: sender domain verification (the `SENDER_DOMAIN_UNVERIFIED` warning is always shown until then).
- Later: A/B, automated, transactional and RSS campaigns; sending quotas (billing slice).

**Final status: Approved with follow-ups.**

## 2026-12-19: Slice 13: delivery engine

- **Files/modules:**
  - Shared: `delivery.ts` (recipient statuses and failures, limits, pause/resume/cancel rules, log query), `api-types.ts` (delivery progress, recipient log, unsubscribe info).
  - API: migration `0015_delivery_engine` (delivery columns, `campaign_contents`, `SET NULL (contact_id)`, two `SECURITY DEFINER` functions); `delivery/{providers,unsubscribe-token,sns,events,message-id}.ts`; `jobs/delivery.ts` and worker wiring (queue `campaigns.deliver`, stop signal, hourly sweep); public unsubscribe and SES webhook routes; pause, resume, cancel, delete rule and delivery log on campaigns; CSRF exemption for cookieless paths; `tsconfig.build.json` excludes tests.
  - Web: delivery card and log, pause/resume banners, public `/unsubscribe/:token` page.
  - Tests: `delivery.test.ts` (29), `delivery-volume.test.ts` (opt-in), provider, token and SNS unit tests, config tests, web delivery and unsubscribe tests; `campaigns.spec.ts` now delivers through the SMTP sink and unsubscribes.
  - Docs: ADR-0010; database, security, performance, testing, architecture, deployment and roadmap updates; `.env.example`.
- **Intended behaviour:** brief §12: queue-based sending with rate limits, batching, configurable concurrency, retries, idempotency, provider adapters (SES first), webhook validation, bounces, complaints, suppression, unsubscribe (RFC 8058 one-click), delivery logs, provider health. Never email unsubscribed or suppressed contacts; never send twice.
- **Reviewer type:** (1) author self-review with mutation checks and a 100,000-recipient volume run; (2) **independent review** by a separate read-only review agent (it ran the delivery tests). Fixes for its findings were verified by tests and mutation checks, not re-reviewed.

### Checks executed (final state)

| Command                                   | Result                                                                                                                                                                                                                                                                                                                                       |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`                           | Pass: email 33, shared 71, api 330 (+1 opt-in skipped), web 151 (585 tests); build ok; entry chunk 115.1 KB gzip (budget 130); campaign page 7.0 KB, unsubscribe page 0.7 KB gzip on demand                                                                                                                                                  |
| `npm run e2e` (desktop + Pixel 7)         | Pass: 29 passed, 5 skipped by design. The campaign flow sends through the local SMTP sink, checks the one-click headers, unsubscribes from the page and by one-click POST. One earlier run failed a password-reset step because I edited `config.ts` mid-run and the E2E API (`tsx watch`) restarted; it passed on rerun and in the full run |
| Volume (`MAILORA_VOLUME=100000`)          | Count 361 ms, freeze 1.95 s, engine about 1,360 messages a second without a provider, progress 29 ms, log 6 ms (development Mac)                                                                                                                                                                                                             |
| `npm audit --omit=dev --audit-level=high` | 0 high or critical (41 moderate, AUD-091)                                                                                                                                                                                                                                                                                                    |
| Mutation checks (8)                       | 8 caught (TESTING_STRATEGY)                                                                                                                                                                                                                                                                                                                  |
| Migrations                                | 0015 applied to the development, test and E2E databases (the message index was made non-unique after first applying it; patched by hand on development and test)                                                                                                                                                                             |

### Findings

- **Independent review:** no P0 or P1. Claim locking, at-most-once recovery, completion, RLS on the new table and policies, the `SECURITY DEFINER` functions, SNS signature handling, the unsubscribe token and the RFC 8058 headers were traced and held. Six P2s, all fixed: retried timeouts could send twice (AUD-149); early bounces were dropped (AUD-150); a shutdown lost the whole batch (AUD-151); throttling failed recipients (AUD-152); the per-IP unsubscribe limit would block mailbox providers (AUD-153); SES had no request timeout (AUD-154). P3: AUD-155 to 160 and 162 fixed; AUD-161 (suppressing a deleted contact's address) left open as a privacy decision. P4: AUD-163 to 165 fixed, AUD-166 mitigated.
- **Self-review:** the outage rule first treated a single temporary failure as an outage; a tiny slice ran no batch; a unique index on provider message ids made recording fail when an id repeated (now non-unique, missing ids stored as null); `npm run check` showed the API build compiling tests into `dist/` (AUD-167). AUD-145 (results lost on contact deletion) and AUD-147 (volume) closed.

### Follow-ups

- Slice 14: sending domains (SPF, DKIM, DMARC) and the deliverability dashboard; soft-bounce thresholds; bounce handling for plain SMTP providers.
- Measure delivery on the target host with a real relay and SES (sandbox), and self-host social icons (AUD-092) before real sending.
- AUD-161 with the privacy work; a second accepted unsubscribe key for secret rotation.

**Final status: Approved with follow-ups.**

## 2026-12-19: Slice 14: sending domains and deliverability

- **Scope:**
  - Shared: `domains.ts` (statuses, `normaliseDomain`, `coveringDomain`, `isDomainReady`, thresholds) and the API types.
  - API: migration `0016_sending_domains` (table with forced RLS, two `SECURITY DEFINER` functions, partial deliverability indexes); `lib/secret-box.ts`; `delivery/{dkim,dns-check,provider-domains}.ts`; `jobs/domains.ts`, queues `domains.check` and `domains.remove`, and the hourly sweep; sending-domain and deliverability routes; the sender-domain rule in campaign checks, dispatch and delivery; DKIM signing in the SMTP adapter; `DATA_ENCRYPTION_KEY`, `SENDING_DOMAIN_POLICY` and `SENDING_SPF_INCLUDE` settings.
  - Web: Deliverability page (warnings, domains, add, figures, chart with table, failures, suppression, pauses), domain page (records with copy, issues, check now, remove), nav item, a link from the campaign's sender issue.
  - Tests: `domains.test.ts` (17), the slice 14 block in `delivery.test.ts`, `dns-check`, `secret-box` and provider DKIM tests, web page tests, `domains.spec.ts`; the volume test now times the overview.
  - Docs: ADR-0011; database, security, deployment, performance, testing, architecture and roadmap updates; `.env.example`.
- **Intended behaviour:** brief §12.1 (sending domains with SPF, DKIM and DMARC checks) and §12.2 (deliverability dashboard: bounce and complaint rates, suppression, provider restrictions, warnings), without promising inbox placement.
- **Reviewer type:** (1) author self-review with mutation checks and a 100,000-recipient measurement; (2) **independent review** by a separate read-only review agent (it ran the domain, DNS and secret-box tests). Fixes for its findings were verified by tests and mutation checks, not re-reviewed.

### Checks executed (final state)

| Command                           | Result                                                                                                                                                                                                         |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`                   | Pass: email 33, shared 76, api 368 (+1 opt-in skipped), web 159 (636 tests); build ok; entry chunk 116.6 KB gzip (budget 130); deliverability 4.2 KB, domain 2.3 KB gzip on demand                             |
| `npm run e2e` (desktop + Pixel 7) | Pass: 31 passed, 5 skipped by design; the new domain flow runs against the real worker (a `.example` domain is not found)                                                                                      |
| Volume (`MAILORA_VOLUME=100000`)  | Deliverability overview 197 ms over 100,002 sends; engine 1,535 a second; RSS 63 → 60 MB (development Mac)                                                                                                     |
| `npm audit --omit=dev`            | 0 high or critical (41 moderate, AUD-091)                                                                                                                                                                      |
| Mutation checks (13)              | 13 caught (10 before the review, 3 for its fixes; TESTING_STRATEGY)                                                                                                                                            |
| Migrations                        | 0016 applied to the development, test and E2E databases; after the review the sweep function and a contact index were added to it by hand on databases that had already applied it (0016 is not yet committed) |

### Findings

- **Independent review:** no P0 or P1. RLS and policies, the `SECURITY DEFINER` functions, subdomain matching, AAD binding, secrets kept out of responses, logs and jobs, the production configuration and SES identity ownership were traced and held. Two P2s, both fixed: a brief SES error could take a verified domain out of service (AUD-168); a deletion racing a registration could leave an SES identity with no owner (AUD-169). P3: AUD-170 to 172 fixed; AUD-173 (a previous owner blocking the new owner) open until the super-admin portal. P4: AUD-174 to 176, 179, 181 and 182 fixed; AUD-177 and 178 open (SPF and DMARC refinements); AUD-180 accepted.
- **Self-review:** the campaign check test still expected the old "unverified domain" warning; error codes were read from the wrong place in the new tests; the overview first lacked an index for counting bounced and suppressed contacts (added); AUD-183 (no wire test that SES mail carries no extra signature) recorded.

### Follow-ups

- Verify a real domain end to end before real sending (DNS, SES BYODKIM, a signed message checked by a receiver); set and back up `DATA_ENCRYPTION_KEY`.
- AUD-173 with the super-admin portal; AUD-177/178 with SPF alignment (custom MAIL FROM); DKIM key rotation; a `DATA_ENCRYPTION_KEY` rotation procedure.
- Slice 15: analytics and custom tracking domains.

**Final status: Approved with follow-ups.**

## 2026-12-19: Slice 15: engagement tracking and analytics

- **Scope:**
  - Shared: `analytics.ts` (limits, range and comparison schemas, labels, rate helper), API types, `trackOpens`/`trackClicks` on campaigns.
  - API: migrations `0017_analytics` (five tables with forced RLS, three `SECURITY DEFINER` functions, engagement columns and indexes) and `0018_analytics_review` (delivered index, DELETE policy, `app_dirty_campaigns`); `delivery/tracking.ts`; tracking in the delivery job; public tracking routes; analytics routes (overview, campaigns, compare, audiences, report, three CSV exports); `stats.ts`, `dirty.ts`; the `analytics.rollup` queue and job; dirty marking from SES events and unsubscribes.
  - Web: the dashboard (replacing the overview), the Reports page (performance, comparison, audiences, export), the campaign report card, tracking settings, the Reports nav item, a two-series trend chart with table views.
  - Tests: `tracking.test.ts`, `analytics.test.ts`, additions to `delivery.test.ts` and the volume test, shared `analytics.test.ts`, web `AnalyticsPage.test.tsx` and campaign page additions, the E2E campaign flow (open, click, report, dashboard); the mail sink keeps HTML.
  - Docs: ADR-0012; database, security, architecture, deployment, performance, testing and roadmap updates.
- **Intended behaviour:** brief §7 (dashboard with ranges and comparisons), §15 (campaign reports, links, devices, clients, timeline, audience growth, comparisons, exports) and §2.5 (low resource use), with opens and clicks reported as estimates.
- **Reviewer type:** (1) author self-review with mutation checks, rendered screenshots of the dashboard and reports page (mocked data) and a 100,000-recipient measurement; (2) **independent review** by a separate read-only review agent (it ran the analytics tests and probed routes with `app.inject`). Fixes for its findings were verified by tests and mutation checks, not re-reviewed.

### Checks executed (final state)

| Command                           | Result                                                                                                                                                                                                                                               |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`                   | Pass: email 33, shared 80, api 402 (+1 opt-in skipped), web 164 (679 tests); build ok; entry chunk 116.6 KB gzip (budget 130)                                                                                                                        |
| `npm run e2e` (desktop + Pixel 7) | Pass: 31 passed, 5 skipped by design                                                                                                                                                                                                                 |
| Volume (`MAILORA_VOLUME=100000`)  | After the fixes: record an open 0.30 ms; rollup 164 ms over 47,214 events; report 7 ms (114 ms computed on view); dashboard 111 ms (30 days) / 89 ms (366 days); activity CSV 0.70 s for 8 MB; engine 1,527 a second with tracking (development Mac) |
| `npm audit --omit=dev`            | 0 high or critical (41 moderate, AUD-091)                                                                                                                                                                                                            |
| Mutation checks (17)              | 17 caught (13 before the review, of which 4 first survived and led to new tests; 4 for its fixes)                                                                                                                                                    |
| Migrations                        | 0017 and 0018 applied to the development, test and E2E databases; 0017's `analytics_dirty` SELECT policy was added by hand on the development and test databases that had applied it before the fix (0017 is not yet committed)                      |

### Findings

- **Independent review:** no P0 or P1.
  - Traced and held: token construction and verification, no open redirect, the `SECURITY DEFINER` functions (search path, grants, organisation matching, caps under lock), RLS on all five tables, tenant filtering in every query, merge-field ordering, CSV neutralisation and the export permission and audit, the aggregates and the chart table views.
  - Two P2s, both fixed: some link addresses broke sending or clicking (AUD-185), and request logs paired tracking tokens with IP addresses (AUD-186).
  - P3, all fixed: AUD-187 (period rates), AUD-188 (index), AUD-189 (lost rollup marks).
  - P4: AUD-192, 194 and 195 fixed; AUD-193 mitigated (per-IP limit for invalid tokens in slice 21).
- **Self-review:**
  - Found by tests: AUD-184 (`ON CONFLICT` needs a SELECT policy).
  - Impossible dates: AUD-190.
  - Found by E2E: a report computed early stayed stale (AUD-191).
  - Four test gaps found by mutation checks: AUD-196.
  - The dashboard first dropped the "You're working in …" line that specs and users rely on (restored).
  - Chart axis text was scaled down to about 7 px and the last date label was clipped; seen in screenshots and fixed.

### Follow-ups

- Custom tracking domains (slice 21); a per-IP limit for invalid tracking tokens (AUD-193, slice 21); conversions (slice 18); automation activity on the dashboard (slice 16).
- Measure the rollup and tracking endpoints on the target host.

**Final status: Approved with follow-ups.**

## 2026-12-25: Slice 16: automations

- **Scope:**
  - Shared: `automations.ts` (trigger and step schemas, graph rules and problems, limits, labels), API types, contact and permission additions.
  - API: migration `0019_automations` (three tables with forced RLS, two `SECURITY DEFINER` functions, two replaced, campaign `kind` and `automation_id`, `campaign_recipients.run_id`); `modules/automations` (routes, service, enrolment, webhooks); the `automations.tick` and `automations.sweep` jobs; automation emails in the delivery job; `kind = 'regular'` filters in campaign and analytics routes; enrolment from `recordContactEvents`.
  - Web: automations list, the automation page (flow canvas with drag and drop and a keyboard alternative, step panel, trigger fields, run history), the nav item, builder access for automation emails.
  - Tests: shared `automations.test.ts`, `webhook.test.ts`, `test/automations.test.ts`, the opt-in `automation-volume.test.ts`, web `graph`, `AutomationsPage` and `AutomationPage` tests, `e2e/tests/automations.spec.ts`.
  - Docs: ADR-0013; database, security, architecture, deployment, performance, testing, roadmap and status updates.
- **Intended behaviour:** brief §13 (visual workflow builder, triggers, steps, live progress, history, retries, failure handling, duplicate protection), within the consent rules ("never send marketing campaigns to unsubscribed or suppressed contacts") and §2.5 (low resource use). Form and e-commerce triggers wait for slices 17 and 18.
- **Reviewer type:** (1) author self-review with mutation checks, a socket-level check of webhook connection pinning, E2E and a 100,000-contact measurement; (2) **independent review** on 2026-12-25 by a separate read-only review agent (it ran the automation and webhook tests and probed the address classifier and PostgreSQL date handling). Its findings were fixed the same day and verified by tests and mutation checks, not re-reviewed.

### Checks executed (final state)

| Command                           | Result                                                                                                                                                                                              |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`                   | Pass: email 33, shared 94, api 502 (+2 opt-in skipped), web 179 (808 tests); build ok; entry chunk 116.95 KB gzip (budget 130)                                                                      |
| `npm run e2e` (desktop + Pixel 7) | Pass: 33 passed, 5 skipped by design (two desktop sign-out tests first failed: AUD-204)                                                                                                             |
| Volume (`MAILORA_VOLUME=100000`)  | Enrolment 71 µs a contact; worker 1,101 steps a second; builder 17 ms, list 3 ms (33 and 7 ms before AUD-213); date sweep 73 ms over 100,002 contacts (development Mac)                             |
| `npm audit --omit=dev`            | 0 high or critical, 31 moderate (AUD-091), after `overrides` for 42 newly published high advisories in MJML's dependencies (AUD-216); built-in templates render identically                         |
| Mutation checks                   | 21 of 24 caught before the review (3 unreachable guards); for the review fixes: AUD-205 to 215 and 213, 19 rules, all caught except two redundant checks found and merged or kept as a second layer |
| Migrations                        | 0019, 0020 and 0021 applied to the development, test and E2E databases; 0020 was edited by hand on the development and test databases that had applied it earlier (not yet committed)               |

### Findings

- **Self-review:**
  - P2, fixed before the first commit: runs of paused automations stayed due and filled every batch, so they could stop all organisations' automations (AUD-197).
  - P3, found by tests: every builder insert point had the same accessible name (AUD-198).
  - P4: loading labels read "deleted tag" (AUD-199); no "ready to publish" message with only warnings left (AUD-200, found by E2E); webhook transport rules and five enrolment and consent guards had no failing test (AUD-201, found by mutation checks).
  - Open, both for slice 21: no retention on automation step history (AUD-202); no per-host rate limit on webhooks (AUD-203).

- **Independent review:** one P1 and three P2s, all fixed.
  - P1: a contact date of year 0000 made the date sweep throw, stopping date and campaign-activity triggers for every organisation (AUD-205).
  - P2: yearly date triggers with the default "once" fired only in their first year (AUD-206); "opened/clicked" checks failed after an email was revised (AUD-207); one organisation's backlog could delay every other organisation's automations (AUD-208).
  - P3, all fixed: the campaign-activity watermark (AUD-209), unbounded revise drafts (AUD-210), IPv6 forms of internal addresses passing the webhook check (AUD-211), DNS outside the webhook deadline (AUD-212), count queries scanning all history (AUD-213, counters kept by triggers), the sweep's 10,000-automation cap (AUD-214).
  - P4, fixed: run updates relying on RLS alone, "Try again" racing a new entry, a removed webhook step completing the run (AUD-215). ADR-0013 corrected where it disagreed with the code.
  - Traced and held: webhook pinning and signing, enrolment and consent guards, RLS on the new tables and the `SECURITY DEFINER` functions, automation emails kept out of campaign lists and totals, permissions.
- **Found while verifying:** the new nav item hid "Sign out" on short desktop screens (AUD-204, found by E2E, fixed); 42 new high npm advisories in MJML's dependencies (AUD-216), fixed with npm `overrides` to patched `domutils`, `parse5` and `css-what`, with rendering of every built-in template unchanged.

### Follow-ups

- AUD-216: drop the `overrides` once MJML depends on fixed versions; re-check on each MJML release.
- AUD-202 and AUD-203 in slice 21; form triggers (slice 17), e-commerce triggers (slice 18); automation activity on the dashboard.
- Measure the worker and enrolment on the target host.

**Final status: Approved with follow-ups.**

## 2026-12-25: Slice 17: forms and landing pages

- **Scope:**
  - Shared: `forms.ts` (form schema, limits, templates, public field naming, submission validation, origin matching), the `form_submitted` trigger in `automations.ts`.
  - API: migrations `0022_forms` (three tables with forced RLS, three `SECURITY DEFINER` functions) and `0023_forms_review` (the cross-organisation confirmation counter); `modules/forms` (team routes, public routes, submission and confirmation, hosted pages, form tokens); `apps/api/public/form-embed.js`; `lib/window-counter.ts`; cookieless paths in `lib/csrf.ts`; the `form-confirmation` platform email; the hourly purge; trigger plumbing in contacts and automations.
  - Web: forms list, form editor with preview, embed codes and figures, the nav item, the automation trigger picker.
  - Tests: shared `forms.test.ts`, `test/forms.test.ts`, web `forms.test.tsx`, `e2e/tests/forms.spec.ts`.
  - Docs: ADR-0014; database, security, architecture, deployment, performance, testing, roadmap and status updates.
- **Intended behaviour:** brief §6 (embedded forms, pop-ups, landing pages, templates, custom fields, double opt-in, consent tracking, thank-you options, conversion stats) under the consent rules (AUD-045) and §2.5 (low resource use).
- **Reviewer type:** (1) author self-review with mutation checks, E2E (including the embed script on a separate-origin site) and a latency measurement; (2) **independent review** on 2026-12-25 by a separate read-only review agent (it ran the forms tests). Its findings were fixed the same day and verified by tests and mutation checks, not re-reviewed.

### Checks executed (final state)

| Check                             | Result                                                                                                                          |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`                   | Pass: email 33, shared 109, api 526 (+2 opt-in skipped), web 187 (855 tests); build ok; entry chunk 117.12 KB gzip (budget 130) |
| `npm run e2e` (desktop + Pixel 7) | Pass: 37 passed, 5 skipped by design (before and after the review fixes)                                                        |
| Measurement                       | Submission p50 4.7 ms, p95 6.9 ms; definition p50 1.0 ms (development Mac, in-process); embed script 4.25 KB gzip               |
| Mutation checks                   | 12 before the review, all caught after AUD-226; 8 for the review fixes, all caught after the cooldown test was tightened        |
| Migrations                        | 0022 and 0023 applied to the development database; the test and E2E databases migrate in their setup                            |

### Findings

- **Self-review:**
  - P4: no test failed if the submit path created confirmations for suppressed addresses; only the worker's second check was asserted (AUD-226, found by a mutation check, fixed).
  - Accepted: no CAPTCHA (AUD-227). Open: in-memory form limits (AUD-228).
- **Independent review:** no tenant-isolation, XSS, CSRF or consent defect; two P2s, four P3s and P4 notes, all fixed except one open P4.
  - P2: confirmation emails limited per audience, so one account could mail a victim 100 times a day from the platform address (AUD-217); pop-up views counted on every page load (AUD-223).
  - P3: form saves not audited (AUD-218); a repeat submission from a subscriber started automations (AUD-219); a possible deadlock between confirming and submitting (AUD-220); IPv6 rotation escaping per-IP limits (AUD-221).
  - P4, fixed: a distinguishable honeypot answer (AUD-222), ADR drift (AUD-224), the unsubscribed status check (AUD-225). Open: no focus trap in the pop-up (AUD-229).
  - Traced and held: RLS and the definer functions, no session use on public paths, CORS without credentials, escaping and CSP on hosted pages, the embed script's DOM handling, AUD-045, the double opt-in link (GET never confirms, hashed token, expiry, idempotent), the job enqueued in the transaction, body limits, bounded counters.

### Follow-ups

- AUD-228 before a second API instance; AUD-229 with the next embed change; revisit AUD-227 with real traffic.
- Automated browser test for the pop-up path (AUD-223); measure on the target host.

**Final status: Approved with follow-ups.**

## 2026-12-25: Slice 18: public API, API keys, outbound webhooks and e-commerce events

- **Scope:**
  - Shared: `integrations.ts` (limits, scopes, key format, webhook events and retry schedule, endpoint and commerce schemas, v1 request schemas, revenue formatting), `order_placed` and `cart_abandoned` triggers in `automations.ts`, revenue in the analytics types.
  - API: migration `0024_public_api` (five tables with forced RLS, three `SECURITY DEFINER` functions); `modules/api-v1` (key hook, scopes, limits, request log, contacts, lists, campaigns, events, OpenAPI); `modules/integrations/keys.ts`; `modules/webhooks` (outbox emitters, endpoint routes); `jobs/webhooks.ts` and its queue; `modules/contacts/operations.ts` (contact rules shared by the app and v1); emitters in contacts, forms and delivery; revenue in analytics; `lib/client-key.ts`; `WindowCounter.take`.
  - Web: Settings → Integrations (keys, webhooks, request log), the webhook page (settings, test, secret rotation, on/off, delivery log with payloads and resend), revenue on the dashboard and campaign report, the commerce triggers, `CopyButton` shared.
  - Tests: `test/api-v1.test.ts`, `test/webhooks.test.ts`, web `IntegrationsPage.test.tsx`, `e2e/tests/integrations.spec.ts`.
  - Docs: ADR-0015; database, security, architecture, deployment, performance, testing, roadmap and status updates.
- **Intended behaviour:** brief §10 (public REST API, API keys, webhooks, Zapier-style integrations through webhooks) and the e-commerce parts of §7 and §9 (order and abandoned-cart triggers, conversions and revenue), under the consent rules (AUD-045) and tenant isolation.
- **Reviewer type:** (1) author self-review with mutation checks, E2E and a latency measurement; (2) **independent review** on 2026-12-25 by a separate read-only review agent (it ran the API v1 and webhook tests, 23 passed, and probed the schemas). Its findings were fixed the same day and verified by tests and mutation checks, not re-reviewed.

### Checks executed

| Check                             | Result                                                                                                                                                                                    |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`                   | Pass: email 33, shared 109, api 558 (+2 opt-in skipped), web 191 (891 tests) after the review fixes; build ok; entry chunk 117.38 KB gzip (budget 130)                                    |
| `npm run e2e` (desktop + Pixel 7) | Pass: 41 passed, 5 skipped by design, before and after the review fixes (the integrations spec failed first on the revoke button's name, AUD-233)                                         |
| Measurement                       | v1 create p50 4.1 ms, p95 6.0 ms; list p50 2.2 ms; event p50 4.6 ms; webhook tick 165 deliveries in 94 ms (fake receiver)                                                                 |
| Mutation checks                   | 16 (scope, per-key limit, three key-lookup conditions, consent ×2, resubscribe, import filter, retries ×2, auto-disable, attribution and others), all caught after AUD-230–232            |
| Migrations                        | 0024 applied to the development database; its request-log index was corrected before any commit and swapped by hand on the development and test databases; `db:generate` reports no drift |

### Findings

- **Self-review:**
  - P4, fixed: the "nothing for imports" test ran no import (AUD-230); the attribution window and consent on the v1 subscription route had no failing test (AUD-231, AUD-232, found by mutation checks); the revoke button hid its armed label from screen readers (AUD-233, found by E2E).
  - P4, open: webhook payloads keep a deleted contact's data until the 30-day purge (AUD-234); API key limits are per process (AUD-235).
  - Accepted: webhook addresses are checked for form when saved and for resolved addresses at each send (AUD-236).
  - Traced: RLS on all five tables; the definer functions' conditions (revoked, expired, suspended organisation, active endpoints only); sessions refused on `/api/v1`; secrets shown once with `no-store` and sealed; delivery payloads behind `contacts:read`; consent and resubscribe rules shared with the app; outbox rows in the same transaction; imports emit nothing.

- **Independent review:** changes required. Two P2s, five P3s, five P4s, all fixed (AUD-246 partly accepted: `matched` stays visible to `events:write` keys):
  - P2: the per-IP bad-key limit also blocks valid keys from a shared address (AUD-237); an email change frees a complained or unsubscribed address for re-creation (AUD-238, existed in the app before).
  - P3: `updatedSince` misses subscription and tag changes (AUD-239) and has no index (AUD-240); manual disable strands pending deliveries (AUD-241); backdated orders start automations (AUD-242); bulk deletion sends no `contact.deleted` (AUD-243).
  - P4: poison deliveries retried without limit (AUD-244), concurrent upsert 409 (AUD-245), contact membership visible to `events:write` keys (AUD-246), 429s still logged (AUD-247), endpoint list counts scan (AUD-248).
  - Test gaps named: scopes checked on 3 routes only (a table over every route is needed), and no tests for the cases above.
  - Traced and held: key format, hashing and lookup; every route's scope; sessions refused and the origin exemption safe; roles; RLS and composite keys on all five tables; cursors; consent and resubscribe rules (apart from AUD-238); SSRF guard and signing; secrets sealed, shown once, never listed or audited; outbox in the caller's transaction; atomic claim and lease; retry indexing; auto-disable audited once; commerce idempotency and attribution; no XSS in payload display.

### Follow-ups

- AUD-234 and AUD-235 remain open; measure on the target host.
- AUD-234 and AUD-235; measure on the target host.

**Final status: Approved with follow-ups.**

## 2026-12-26: Slice 19: billing and plan limits (Paystack, ZAR)

- **Scope:**
  - Shared: `billing.ts` (plan and limit keys, settings, effective plan, meters, VAT, rand formatting, usage periods, schemas and types); `details` on API errors.
  - API: migration `0026_billing` (seven tables, `campaigns.pause_cause`, ten `SECURITY DEFINER` functions, plan seed); `modules/billing` (entitlements, usage counters, Paystack and fake providers, service, routes, webhook route); limits wired into contacts, imports, forms, team and invitations, audiences, automations, integrations, the v1 plugin, campaign checks, dispatch and delivery; `jobs/billing.ts` and two queues; billing emails; config; `scripts/sync-paystack-plans.ts`; OpenAPI `PLAN_LIMIT`.
  - Web: Settings → Billing (plan, usage meters, plans, cancel and resume, card update, billing details, invoices), the printable invoice, the test payment page, a Billing nav item and an app-wide banner.
  - Tests: `test/billing.test.ts`, `provider.test.ts`, shared `billing.test.ts`, web `BillingPage.test.tsx`, `e2e/tests/billing.spec.ts`; a test-only trigger giving existing suites an unlimited plan.
  - Docs: ADR-0016; database, security, architecture, deployment, performance, testing, roadmap and status updates; `.env.example`.
- **Intended behaviour:** brief §18 (configurable plans, limits on contacts, monthly emails, users, audiences, automations, integrations and API requests, subscriptions, history, invoices, upgrades, downgrades, cancellation, usage, payment status, notifications, backend enforcement, no hard-coded limits), §4 (billing records per organisation) and §14 (billing calculations tested). Gateway Paystack and prices in ZAR, chosen by the owner.
- **Reviewer type:** (1) author self-review with mutation checks, E2E and a measurement; (2) **independent review** on 2026-12-26 by a separate read-only review agent (it ran the billing and provider tests, 35 passed). Its findings were fixed the same day and verified by tests and mutation checks, not re-reviewed.

### Checks executed

| Check                             | Result                                                                                                                                                                                                                                    |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`                   | Pass: email 33, shared 121, api 593 (+2 opt-in skipped), web 198 (945 tests) before the review; after the fixes api 607, web 200 (961 tests); build ok; entry chunk 118.28 KB gzip (budget 130)                                           |
| `npm run e2e` (desktop + Pixel 7) | Pass: 43 passed, 5 skipped by design, before and after the review fixes. The billing spec first failed on an ambiguous heading lookup (test fixed) and on a meter showing "0 of not included" (UI fixed)                                  |
| Measurement                       | Bounded contact count 5.5 ms at 50,000 contacts (index-only scan)                                                                                                                                                                         |
| Mutation checks                   | 18, all caught once four missing tests were added (AUD-249); 25 more on the review fixes, all caught once four tests were strengthened                                                                                                    |
| Migrations                        | 0026 applied to the development database; regenerated twice before any commit (customer index made non-unique; the review's columns, indexes, table and functions), rolled back and re-applied on the development, test and E2E databases |
| Flakiness                         | Two tests assumed the order of emails delivered in one run; made order-independent and run four times in a row                                                                                                                            |

### Findings

- **Self-review:**
  - P4, fixed: four guards with no failing test (AUD-249, found by mutation checks); a full meter shown in the error colour, and "0 of not included" for limits the plan lacks (UI, found by E2E).
  - P3, open: Paystack's signature scheme, event names and response fields are from memory (AUD-250); confirm with test keys before launch.
  - P4, accepted: organisations without a subscription, including all created before this slice, are on Free (AUD-251).
  - Traced: RLS on every billing table; invoices immutable to the app role; webhook events unreadable to it; every limit through `entitlements.ts` under the advisory lock; provider calls outside transactions; checkout completion re-reads the provider and matches six fields; webhook bodies are only a trigger to re-read; production refuses the fake provider.

- **Independent review:** changes required. One P1, five P2s, four P3s and ten P4s; all fixed except three P4s accepted (AUD-267, AUD-269, AUD-270):
  - P1: the provider's subscription code could fail to be stored (webhook before checkout dropped; cancel skipping the provider; one customer's two organisations taking each other's subscription) (AUD-252).
  - P2: a downgrade failing part-way left a subscription renewing (AUD-253); a scheduled downgrade turned into a cancellation and "Keep my plan" billed both (AUD-254); a full form revealed who is a contact (AUD-255); the grace end left the subscription live and later charges were invoiced on Free (AUD-256); a declined or abandoned attempt was final, losing a later payment (AUD-257).
  - P3: a stale cheaper checkout downgraded at once (AUD-258); tick starvation (AUD-259); test keys accepted in production (AUD-260); one hot usage row (AUD-261).
  - P4: invitation renewal over the limit (AUD-262), webhook body edge cases (AUD-263), silent exhausted retries (AUD-264), unguarded resume loop (AUD-265), duplicate billing emails (AUD-266), unverified billing address (AUD-267, accepted), old-price renewals (AUD-268), amount mismatch only logged (AUD-269, accepted), plain email token (AUD-270, accepted), nav visible without access (AUD-271).
  - Test gaps named: eleven, one per finding; each now has a test.
  - Traced and held: payment matching and idempotency, webhook signature and intake, the fake provider unreachable in production, RLS, grants and definer functions, permissions and no IDOR, limit wiring on every creation path, monthly email accounting, effective plan and UTC periods, secrets and personal data, the web pages, the test-only trigger.

### Follow-ups

- AUD-250: confirm Paystack's signature, events and response fields (and the customer endpoint used to find subscriptions) with test keys before launch.
- Platform alerting for errors logged by billing (slice 20).

**Final status: Approved with follow-ups.**

## 2026-12-26: Slice 20: super-admin portal and resource monitoring

- **Scope:**
  - API: migration `0027_platform_admin` (six tables, `users.locked_at`, about twenty `SECURITY DEFINER` functions behind one session check, the AUD-023 policy, filtered automation and webhook ticks, grants); `modules/admin` (session, routes, monitoring), `modules/platform` (settings cache, status route, maintenance gate); `lib/totp.ts`, `lib/platform-errors.ts`; suspension and lock effects in auth, sessions, public forms and delivery; `/api/health/worker`; `jobs/platform.ts` (heartbeat, monitor, alerts) and the alert email; `scripts/admin.ts`; startup role check extended.
  - Shared: `admin.ts`; `MeResponse.suspendedOrganisations`.
  - Web: `/admin` (code entry, overview, monitoring, organisations, organisation, users, plans, settings, audit log); maintenance and announcement banner, admin link, suspended-organisation notice, sign-ups-closed message.
  - Tests: `test/admin.test.ts`, `lib/totp.test.ts`, `admin/monitoring.test.ts`, role-check test, web `AdminLayout.test.tsx` and shell tests, `e2e/tests/admin.spec.ts`, `admin-screenshots.spec.ts`.
  - Docs: ADR-0017; audit, security, database, architecture, deployment, performance, testing, roadmap and status; `.env.example`; `docs/screenshots/admin/`.
- **Intended behaviour:** brief §16 and §2.9; the owner's choices: admins made only by a CLI with owner credentials, TOTP on every entry and 30 idle minutes, metadata only with every view audited, `/admin` in the same app.
- **Reviewer type:** (1) author self-review with mutation checks, E2E and screenshots; (2) **independent review** on 2026-12-26 by a separate read-only review agent (it ran the admin, TOTP, monitoring and role-check tests, 56 passed, and probed the functions as the app role). Verdict: changes required. Its findings were fixed the same day and verified by tests and mutation checks, not re-reviewed.

### Checks executed

| Check                             | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`                   | Pass: email 33, shared 121, api 640 (+2 opt-in skipped), web 209 (1,003 tests); build ok. After the review fixes: api 653 (+2 skipped), web 210 (1,017 tests)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `npm run e2e` (desktop + Pixel 7) | Pass: 47 passed, 5 skipped by design. The admin spec first failed on a shared organisation name across parallel projects (test fixed), a missing suspension notice and a hidden "Leave admin" on phones (both fixed)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Mutation checks                   | 14 on the guards (session tie, replay step, AUD-023 policy, delivery, form and tick suspension filters, maintenance gate and exemption, alert repeat window, lock filter); 11 caught at first, all 14 once three tests were strengthened (AUD-274). After the review: 15 on the new guards (token bound to its session, idle activity, request IP, code limit, row lock, replay audit, domain rule, webhook drop, sweep skip, critical alerts, renewal stop, reasons, two role-check clauses, error-log limit), all caught (one first aimed at the wrong test, then caught); 8 of the earlier ones rerun on the new code, 7 caught; the survivor, the API's own session-match check, is now a second layer behind the database's, which is caught |
| Screenshots                       | `docs/screenshots/admin/` (code entry, overview, monitoring desktop and mobile, organisation, suspend dialog, plans, settings, audit), reviewed; cramped table headers on phones fixed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Measurement                       | Database size in the monitor: 2,776 ms with `pg_database_size`, 2.7 ms estimated (AUD-273)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Migrations                        | 0027 regenerated once before any commit (inet column), rolled back and re-applied on the development and test databases; RLS on the admin tables added in place and applied to development, test and E2E. Regenerated again for the review fixes (`totp_secret`, code-failure columns, index), rolled back and re-applied on development, test and E2E; one function changed in place afterwards (the audit view recorded after the read) and re-applied to all three                                                                                                                                                                                                                                                                             |
| `npm run e2e` after the fixes     | Pass: 47 passed, 5 skipped by design, both admin specs on desktop and Pixel 7                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Screenshots after the fixes       | Plans and settings recaptured with the reason fields, reviewed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

### Findings

- **Self-review:**
  - P2, partly fixed: a rerun of `setup-local-db.sh` re-grants what migrations narrowed (AUD-272); 0027's part fixed and guarded by the role check; earlier migrations' part open.
  - P3, fixed: slow database size (AUD-273), "Leave admin" hidden on phones (AUD-275), suspended members told nothing (AUD-276).
  - P4, fixed: three guards without a failing test (AUD-274). Accepted: macOS memory reading (AUD-277), `platform_errors` without forced RLS (AUD-278), no backup codes (AUD-279).
  - Closed: AUD-023 (platform actions only through definer functions) and AUD-173 (domain release).
  - Traced: no grant on admin tables; internal functions not executable by the app; every function starts with the session check; token hashed; cookie host-only, httpOnly, SameSite=Strict; code replay and throttling; tenant data limited to counts and metadata; every view and change audited with a reason; suspension stops sending, forms, keys, automations and webhooks while keeping data; maintenance spares sign-in, administrators and cookieless paths; alerts carry no tenant data.

- **Independent review (2026-12-26), verdict changes required:**
  - P1, fixed: the app role could read the administrators' TOTP secrets and open an admin session without a code (AUD-280). Codes are now checked in the database; the app role can only submit one.
  - P2, fixed: domain release could free a domain that still verifies (AUD-281); the wrong-code limit was in memory, per process and racy (AUD-282).
  - P3, fixed: idle time extended by background requests (AUD-283); an alert silenced by a failed send, and no re-send on turning critical (AUD-284); audit rows with the session's address, and failed codes not marked as platform actions (AUD-285); changes without a reason and unaudited views (AUD-286); the CLI needing the data key (AUD-287); an unindexed sending count (AUD-288); a suspended organisation still renewing, and late webhooks after reactivation (AUD-289); a burst of date enrolments after reactivation (AUD-290).
  - P4, fixed: AUD-291–300 (stolen cookie touching the session, search wildcards, billing log context, duplicate alert emails, `organisations.status` writable, the worker health route unlimited, connection counts, admin data kept after the session ended, the public announcement's copy, twelve guards without tests). Accepted: API keys survive a user lock (AUD-301), the TOTP secret unsealed in backups (AUD-302). Mitigated: `worker_down` needs the external uptime monitor (AUD-303).
  - Owner's call taken by default and reported: suspension stops a live Paystack renewal (members cannot reach Billing while suspended); "Keep my plan" undoes it after reactivation.

### Follow-ups

- AUD-272: reapply the earlier migrations' narrowed grants in `setup-local-db.sh`, or stop re-granting everything.
- Before launch: grant the first administrator on production with the CLI, and point an uptime monitor at `/api/health/worker`.

**Final status: Independently reviewed; all findings fixed or accepted and verified; not re-reviewed.**

## 2026-12-26: Slice 21a: production packaging, Nginx, backups and deployment guides

- **Scope:**
  - Packaging: `Dockerfile` (targets `app` and `web`), `.dockerignore`, `deploy/compose.yaml`,
    `deploy/compose.local.yaml`, `deploy/.env.example`, `deploy/mailora.env.example`.
  - Nginx: `deploy/nginx/` (main configuration, common locations, proxy and header includes, HTTP
    and HTTPS templates, the start script that picks one).
  - PostgreSQL: `deploy/postgres/10-mailora-roles.sh`, `deploy/postgres/postgresql.conf`.
  - Scripts: `deploy/scripts/` (`backup.sh`, `restore.sh`, `update.sh`, `rollback.sh`,
    `wait-healthy.sh`, `local-setup.sh`).
  - API: the admin and plan-sync CLIs moved from `apps/api/scripts/` to `apps/api/src/cli/`
    (compiled into `dist/cli/`); `package.json` scripts updated and `start:*` scripts added.
  - CI: a `deploy` job; the test database moved to PostgreSQL 18 to match production.
  - Docs: `docs/deployment/` (README, single VPS, environment, email and DNS, operations, scaling,
    troubleshooting); ADR-0018; README, deployment, security, performance and testing strategies,
    audit, roadmap and status.
- **Intended behaviour:** brief §2.7, §2.8, §22.3 and §26; the owner's choices on 2026-12-26: Docker
  Compose, slice 21 split with deployment first, verification on a workstation until a server
  exists, no claim of production readiness.
- **Reviewer type:** (1) author self-review with end-to-end verification on a workstation;
  (2) **independent review** on 2026-12-26 by a separate agent that had not written the code, with
  read-only access to the repository and the running stack. Verdict: changes required, narrow.

### Checks executed

| Check                            | Result                                                                                                                                                                                                                                                      |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`                  | Pass (email 33, shared 121, api 653 + 2 opt-in skipped, web 210); build ok                                                                                                                                                                                  |
| ShellCheck (8 scripts), hadolint | Clean, after AUD-315 and two documented intentional exceptions (word splitting of `MAILORA_COMPOSE_ARGS`; envsubst's literal variable list)                                                                                                                 |
| Images                           | Both build; `app` 557 MB, `web` 99 MB; workspace build in a 1 GB, 2 CPU container (31 s)                                                                                                                                                                    |
| Stack                            | Migrations exit 0; API and Nginx healthy; idle about 190 MB in all                                                                                                                                                                                          |
| Through Nginx (`curl`)           | HTTP 301 to HTTPS; TLS 1.1 refused; CSP, one HSTS header, `X-Frame-Options`, `no-cache` on the app; immutable gzip assets; health endpoints and the form embed script served; spoofed `X-Forwarded-For` replaced                                            |
| User journey                     | Register over HTTPS (`__Host-` cookie), verification email through Mailpit over STARTTLS, verify; admin CLI in the image; computed TOTP code opened the portal; monitoring shows the container                                                              |
| CSP in Chromium                  | 14 pages, no violations; the builder preview's inline email styles applied                                                                                                                                                                                  |
| Hardening                        | API runs as uid 1000; root filesystem read-only, `/tmp` writable; a crashed worker drained and restarted                                                                                                                                                    |
| Backup and restore               | Volume destroyed and recreated; restore matched every table's row count; app role still refused on `password_hash` and the admin tables; forced RLS intact; old password and TOTP secret worked. After AUD-306: site up, worker held, campaign list printed |
| Update and rollback              | Both completed healthy (rollback after the lesson in AUD-310)                                                                                                                                                                                               |
| Worker DNS                       | c-ares resolves through Docker's DNS                                                                                                                                                                                                                        |

### Findings

- **Self-review and verification:** AUD-304–315.
  - P3, fixed: CLIs not runnable in production (AUD-304), Nginx health check behind the HTTPS
    redirect (AUD-305), restore resuming campaigns at once (AUD-306). Mitigated: data since the last
    backup lost on restore, unsubscribes included (AUD-307).
  - P4, fixed: missing or doubled HSTS (AUD-308), duplicate Nginx directive (AUD-309), an
    unparsable apostrophe in the Nginx start script (AUD-315). Mitigated: rollbacks across
    `compose.yaml` changes (AUD-310). Open: floating image tags (AUD-311). Accepted: TypeScript in
    the image (AUD-312), trusted socket inside the database container (AUD-313), passwords visible
    to Docker users (AUD-314).

### Not verified

Let's Encrypt issuance and renewal; a real VPS (memory, CPU and disk under load are slice 21b);
delivery through a real provider; the certbot container. The guides say so.

### Independent review

- **Findings:** two P2s, six P3s and eight P4s (AUD-316–331), all fixed:
  - P2: restore would repeat scheduled campaigns, automation steps and webhooks without warning
    (AUD-316); restore dropped the live database before proving the backup restores (AUD-317).
  - P3: Nginx's API address fixed at start, with health checks that would not notice (AUD-318);
    tokens in Nginx's and the API's logs (AUD-319); the render thread's heap outside the container
    limit (AUD-320); base images never updated (AUD-321); update and rollback image names and a
    `:previous` overwritten by a broken release (AUD-322); weak TLS 1.2 ciphers (AUD-323).
  - P4: body limit everywhere (AUD-324), cached asset 404s (AUD-325), public source maps (AUD-326),
    API stop grace (AUD-327), docs (AUD-328), ignore files (AUD-329), container hardening and host
    names (AUD-330), CI gaps (AUD-331).
- **Confirmed correct by the reviewer:** spoofed forwarding headers do not get around the API's
  limits; headers per location; routing; ports; container users and filesystems; no secrets in
  image history; role privileges after a restore; backup modes and rotation; the CI job.

### Checks after the fixes

| Check                                           | Result                                                                                                                                                                                                                                                                           |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`                                 | Pass: email 33, shared 121, api 655 + 2 opt-in skipped, web 210                                                                                                                                                                                                                  |
| `npm run e2e`                                   | 46 passed, 5 skipped by design, 1 timeout: the desktop campaign test, which then passed alone in 28.6 s against its 30 s limit (it ran while the local stack rebuilt; AUD-332)                                                                                                   |
| ShellCheck (with the shared `lib.sh`), hadolint | Clean                                                                                                                                                                                                                                                                            |
| Restore                                         | Damaged file (10 bytes short): failed in staging, live database and site untouched. Good file: swapped in, counts equal to `mailora_previous`, worker held; listing showed an overdue scheduled and a sending campaign, not next week's                                          |
| Nginx                                           | Followed the API to a new address with the old one taken by another container; weak ciphers refused; other host names dropped; 413 for 2 MB except on imports; maps 404; missing asset not cached; one HSTS header; CSP unchanged; Chromium over 14 pages with no CSP violations |
| Logs                                            | Test tokens in queries and paths absent from Nginx's and the API's logs                                                                                                                                                                                                          |
| Containers                                      | Nginx read-only with four capabilities, process limits, cannot reach PostgreSQL; API 448 MB with heaps 192 + 128 MB and 15 s grace; worker healthy through the heartbeat check                                                                                                   |
| Update and rollback                             | Update kept the running image as `:previous`; an update run with Nginx down kept the old `:previous`; rollback put the previous image id back                                                                                                                                    |
| CI steps                                        | Run locally: both `nginx -t` modes; all five entry points load; a removed dependency fails the check; the documented override file merges                                                                                                                                        |

### Follow-ups

- AUD-332: lengthen or split the desktop campaign E2E test.
- On the first server: pin image digests (AUD-311), verify certificates and renewal, restore a
  backup there.

**Final status: Independently reviewed; all findings fixed and verified on a workstation; not re-reviewed.**

## 2026-12-26: Slice 21b: load and resource tests

- **Scope:**
  - Load-test kit: `loadtest/` (`run.mjs` driver over the public HTTP API, `compose.loadtest.yaml`,
    `sample.sh`, `summarise.sh`, README); `loadtest/results/` git-ignored; ESLint gives the driver
    Node globals.
  - Database: migration 0028 (touch triggers update by primary key), migration 0029 and the schema
    (16 descending indexes rebuilt `DESC NULLS FIRST`), a schema guard test in `tenancy.test.ts`.
  - Deployment: `deploy/compose.yaml` (no CPU cap on PostgreSQL), `deploy/postgres/postgresql.conf`
    (`max_parallel_workers_per_gather = 0`).
  - Docs: `docs/performance/LOAD_TESTS.md` (new), performance strategy, scaling guide, database
    design, ADR-0018 table, audit, roadmap and status.
- **Intended behaviour:** brief §2 (2 vCPU / 2 GB minimum) and its performance-testing list: large
  imports and audiences, campaign scheduling, queue processing, concurrent users, database queries,
  email compilation, memory and CPU, under constrained configurations. Measured on a workstation;
  no claim about a VPS.
- **Reviewer type:** (1) author self-review with measurements before and after each fix;
  (2) **independent review** on 2026-12-26 by a separate agent that had not written the code, with
  read-only access to the repository, the databases and the running stack. Verdict: approve with
  follow-ups (no P0–P2).

### Checks executed

| Check                       | Result                                                                                                                                       |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`             | Pass (email 33, shared 121, api 656 + 2 opt-in skipped, web 210); build ok                                                                   |
| `npm run e2e`               | 47 passed, 5 skipped by design (4.9 min)                                                                                                     |
| Mutation checks             | AUD-239 test fails with the new trigger's update disabled; the schema guard fails with a planted `DESC NULLS LAST` index                     |
| Plans                       | `auto_explain` on a fresh database before and after 0028; `EXPLAIN ANALYZE` as the app role before and after 0029 (123 ms sort → 0.07 ms)    |
| Import, queries, campaign   | [Load tests](performance/LOAD_TESTS.md) §1–3: 100,000 rows in 54.7 s; first page 12 ms at 120,000; 120,000 sent, 0 failed, each exactly once |
| Concurrent users            | §4: 50 users p95 112 ms; 300 users straight to the API 107 requests a second, 0 errors                                                       |
| Memory                      | No container near its limit; restart count 0 and `OOMKilled` false everywhere                                                                |
| Migrations on existing data | 0028 and 0029 applied by the stack's migrate service to the 120,000-contact database; dev and test databases migrated                        |
| Local settings              | `auto_explain` and other diagnosis settings reset (`postgresql.auto.conf` empty)                                                             |

### Findings

- P2, fixed: the touch-trigger plan on large first imports (AUD-333); descending indexes no list
  used (AUD-334); 500 errors from parallel hash joins filling `/dev/shm` (AUD-336).
- P3, fixed: PostgreSQL capped at one core (AUD-335). Open: audience counts recomputed on every
  list (AUD-337), contact search reads every contact (AUD-338).
- P4, open: Nginx's per-address limit for offices behind one address (AUD-339).

### Not verified

- A real server: the figures come from an Apple M1 under Docker Desktop with the stack pinned to two
  cores; CPU-bound figures on a VPS will be lower.
- A real email provider: Mailpit stood in for SMTP; SES events were not exercised under load.
- Migration 0029's lock time on a large production database; there is no production database yet.
  (Corrected after the independent review: as first written it blocked reads too; see AUD-340.)

### Independent review

Both migrations correct: same rows and conditions as 0025, RLS and grants intact (`prosecdef` false,
pinned `search_path`, no PUBLIC grant), every descending query matches its index, snapshots chain.
Findings, all fixed (AUD-340–348):

- P3: 0029 blocked reads of all 16 tables until it committed, not only writes (AUD-340); "at least
  one core" for PostgreSQL was not true with caps alone (AUD-341); the 4 GB guidance would bring
  back the `/dev/shm` failure (AUD-342); figures disagreed with the logs (AUD-343); the audit's
  counts line was already wrong before this slice (AUD-344); no guard against running the driver
  on a real server (AUD-345).
- P4: small defects in the kit (AUD-346); trigger lock order (AUD-347); the schema guard missed
  `ASC NULLS FIRST` (AUD-348).

### Checks after the fixes

| Check                    | Result                                                                                                                                                                          |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`          | Pass (email 33, shared 121, api 656 + 2 opt-in skipped, web 210); build ok                                                                                                      |
| Migration 0029           | In a rolled-back transaction on 120,000 contacts: 0.8 s, no leftovers, `lock_timeout` back to default; a read served during a build, a write refused after its 2 s lock timeout |
| All migrations           | Applied to a new database: 30 migrations, no nulls-mismatched indexes, ordered trigger loops, no PUBLIC grant                                                                   |
| Revised 0028 functions   | Applied to the dev, test, E2E and stack databases; grants unchanged                                                                                                             |
| Schema guard             | Fails with a planted `ASC NULLS FIRST` index and with a planted `DESC NULLS LAST` index                                                                                         |
| Driver guards            | Refused a remote address (exit 2), a worker not delivering to Mailpit, and non-numeric arguments; a short real run passed                                                       |
| Sampler                  | Samples every 2 s                                                                                                                                                               |
| Capacity, final settings | 300 users 105.9 requests/s, 0 errors; no pauses 109.6 requests/s; PostgreSQL `cpu_shares` 2048 confirmed                                                                        |
| Audit counts             | Recounted by script: 347 findings, matching the counts line                                                                                                                     |
| `npm run e2e`            | 47 passed, 5 skipped by design (5.0 min)                                                                                                                                        |

**Final status: Independently reviewed; all findings fixed and verified; not re-reviewed.**

## 2026-12-26: Slice 21c: documentation site, technical docs, user manual, campaign guide

- **Scope:**
  - Site: VitePress 2.0.0-alpha.21 and Mermaid 13.0.0 (pinned), `docs/.vitepress/` (config, theme,
    browser-side Mermaid with a dark-mode redraw, links outside `docs/` sent to GitHub, a folder's
    `README.md` served as its index), `docs:dev`, `docs:build`, `docs:preview`; CI builds the site.
  - Generated API reference: `apps/api/src/docs/api-reference.ts` (routes via an `onRoute` hook,
    the OpenAPI document and the permissions model), `docs/technical/api-reference.md`, with a drift
    test (`UPDATE_API_REFERENCE=1` rewrites it).
  - Docs: `docs/technical/` (21 pages), `docs/user-manual/` (18 pages), `docs/campaign-guide/`
    (8 pages), site home and ADR index; stale lines in `SYSTEM_ARCHITECTURE.md`.
  - Screenshots (§23): `e2e/tests/module-screenshots.spec.ts` (deliverability, sending, reports,
    automations, forms, integrations, billing); shared `capturePage` (no cut sidebar) and `signUp`
    (verified, no banner) helpers used by every screenshot spec; all captures regenerated.
  - Defects fixed from the visual pass and from writing the manual: AUD-350–AUD-361 (web wording,
    campaign report chart, colour swatch, sent-campaign checks, policy-aware deliverability
    warnings, custom-field merge tags, navigation labels in messages, diagrams).
- **Intended behaviour:** brief §22 (technical docs, user manual, deployment docs, campaign setup
  guide, HTML site with search, diagrams, screenshots, cross-links and version information) and §23
  (run each module, capture real screenshots, inspect and fix). Markdown stays the source of truth.
- **Reviewer type:** (1) author self-review: pages checked against the code (labels, limits,
  permissions, figures) and every screenshot inspected; the independent review still found wrong
  claims (below), so the self-review was not complete; (2) **independent review** on 2026-12-26 by a
  separate agent that had not written the change, read-only. Verdict: approve with follow-ups (no
  P0–P2).

### Checks executed

| Check                     | Result                                                                                                                                            |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`           | Pass (email 33, shared 121, api 657 + 2 opt-in skipped, web 214); build ok                                                                        |
| `npm run e2e`             | 45 passed, 5 skipped by design; 2 failed (`domains.spec.ts`, desktop and mobile) on the old warning text, updated for AUD-354: 2 passed           |
| `npm run e2e:screenshots` | 11 passed; captures inspected                                                                                                                     |
| `npm run docs:build`      | Pass, no dead links, no missing images                                                                                                            |
| Browser check             | Built site in headless Chromium: 32 diagrams on 19 pages render (light and dark), no page errors, no broken images, search works, phone layout ok |
| `npm audit`               | 35 moderate, dev-only (AUD-001 set)                                                                                                               |

### Findings

- P3, fixed: deliverability warnings wrong under the `warn` policy (AUD-354); custom-field merge tags
  shown without `contact.` (AUD-355).
- P4, fixed: AUD-350–353, AUD-356–361.
- Accepted: VitePress pre-release (AUD-349).
- P3, open: feature gaps found while writing the manual (AUD-362: no organisation rename, no profile
  or password change while signed in, no two-factor sign-in for ordinary accounts).

### Not verified

- The site served from a real host (only `vitepress preview` locally).
- A real DNS check: E2E has no DNS, so after capturing a domain waiting for its record, the
  screenshot spec records the check as passed (AUD-366); the manual says screenshots use test data.
- Search quality beyond spot checks.

### Independent review

Verified as correct: about 200 UI labels and 50 numbers and behaviours against the code, the
security of the site plugins and the route list, that `SENDING_DOMAIN_POLICY=warn` cannot reach
production, no secrets or personal data in the docs, every referenced screenshot present. Findings,
all fixed (AUD-363–370):

- P3: deliverability rates said to cover 24 hours, not 30 days (AUD-363); `contacts:write` said not
  to include deletion (AUD-364); exports said open to "Analysts and above" (AUD-365); screenshots
  showing development-only sending from an unverified domain (AUD-366).
- P4: smaller documentation errors (AUD-367); diagram placeholders not `v-pre` (AUD-368); a database
  client not closed on failure (AUD-369); checks still run, and their errors shown on fields, once a
  campaign was under way (AUD-370, mutation-checked).

After the fixes: `npm run check` passed (1,025 tests, 2 opt-in skips); `npm run e2e` 47 passed, 5
skipped by design; `npm run e2e:screenshots` 11 passed (a first run found two organisations
verifying the same domain, which Mailora refuses; the automation test now has its own domain);
`npm run docs:build` passed. Fixes verified by tests, not re-reviewed.

## 2026-12-26: Slice 21d: security test pass, coverage report and release-readiness review

- **Scope:**
  - `apps/api/test/security-matrix.test.ts` (new): every registered route (218) checked for
    authentication (also with an empty body), CSRF, the super-admin portal, read-only permissions
    (valid bodies per route), cross-tenant access by path and by body (compared with ids that exist
    nowhere, victim's reads identical before and after) and hostile input. `memberWithRole` now
    returns the member's cookie.
  - `apps/api/src/modules/webhooks/routes.ts`: endpoint bodies validated after the permission check
    (AUD-371).
  - `scripts/setup-local-db.sh`: no blanket re-grant (AUD-272); `tenancy.test.ts` pins the app
    role's privileges; CI re-runs the script after the suite and checks again.
  - E2E: suppression (a suppressed contact is left out of a campaign and receives nothing); the
    campaign test's timeout raised to 90 s (AUD-332).
  - Coverage: the same V8 settings in every workspace, `npm run coverage`.
  - Reports: `docs/quality/SECURITY_TESTS.md`, `COVERAGE.md`, `RELEASE_READINESS.md`, in the docs
    site; testing and security strategies, README and roadmap updated.
- **Intended behaviour:** brief §21 (security testing: tenant isolation, unauthorised access,
  privilege escalation, input validation, authentication, uploads, webhooks; a coverage report that
  is diagnostic, not gamed) and §26 (production readiness judged on evidence).
- **Reviewer type:** (1) author self-review with mutation checks for every new check; (2)
  independent review (separate agent, 2026-12-26): **approve with follow-ups**, all fixed before
  commit (below).

### Checks executed

| Check                | Result                                                                                                                                                                                                                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `npm run check`      | After the review fixes: pass (email 33, shared 121, api 665 + 2 opt-in skipped, web 216); build ok                                                                                                                                                                                         |
| `npm run e2e`        | 49 passed, 5 skipped by design. A first run failed the desktop campaign test at 29 s of 30 (AUD-332); fixed and re-run. After the review fixes a run failed the automation test (AUD-384, AUD-385): fixed, 12 of 12 repeats, then the full suite passed                                    |
| Mutation checks      | Caught: webhook validation before the session (401 check), audience deletion needing only `contacts:read` (read-only check), the old setup script's grants (privilege test, on a scratch database)                                                                                         |
| Privilege snapshots  | Scratch database: old script's re-run added write access on six tables and the invoice-number sequence (`plans`, `billing_invoices`, `billing_events`, `form_confirmation_limits`, two counters); new script's re-run changes nothing; local dev, test and E2E databases match a clean one |
| `npm run coverage`   | Lines: shared 92.1%, email 96.6%, api 89.8%, web 62.7% (gaps explained in the report)                                                                                                                                                                                                      |
| `npm audit`          | No high or critical; 31 moderate in production dependencies, all through MJML (AUD-091)                                                                                                                                                                                                    |
| Secrets scan         | Tracked files and full history: test fixtures only                                                                                                                                                                                                                                         |
| `npm run docs:build` | Pass                                                                                                                                                                                                                                                                                       |

### Findings

- P2, fixed: AUD-272 (the setup script widened the app role on re-run).
- P4, fixed: AUD-371 (webhook bodies validated before the session), AUD-332 (slow E2E test).
- P4, accepted: AUD-372 (many write routes validate before the role check; nothing is written).
- P4, open: AUD-373 (no web test for the admin Users page).
- Closed as stale: AUD-012 (done in slice 21a); AUD-058 superseded by AUD-338.
- No route let one organisation read or change another's data, or a member act beyond their role.

### Independent review

Verdict: approve with follow-ups. It confirmed the isolation and permission results, and found the
matrix weaker than reported in places:

- P3: the cross-tenant check passed two routes without testing them, and accepted any two equal
  answers (AUD-374); victim ids in bodies were tried only on routes without a path id (AUD-375); the
  read-only check left out the exports (AUD-376); the CSRF and read-only checks accepted any 403
  (AUD-377); the CI step filtered by test name (AUD-378); hostile bodies mostly stopped at a 404 and
  the docs said "every route" (AUD-380).
- P4: the webhook deliveries list answered an empty page for another organisation's endpoint
  (AUD-379); stale or wrong figures in the reports and status (AUD-381); the invoice-number sequence
  not pinned (AUD-382); the E2E suppression test's loose fixtures (AUD-383).

All fixed. The cross-tenant check now requires 404 (94 of 95 path routes; checkout completion's
`unknown` answer by design) and tries the victim's ids in 13 routes' bodies, which the test lists so
the check cannot shrink. The CSRF and read-only checks require `ORIGIN_REJECTED` and `FORBIDDEN`.
Hostile bodies use real ids and an API key, and the report states what they reach: 62 of 121 write
routes answer validation errors. Re-running E2E for the fixes exposed an intermittent automation
failure with two real causes, both fixed with component tests that fail without the fix: publishing
during a save sent a second save that was refused (AUD-384), and the new-automation dialog missed an
audience list that arrived late (AUD-385).

### Release readiness

Not ready for production yet; ready for a staging deployment. Not met: real-provider sending.
Partly met: backups, monitoring and deployment verified on a workstation only. The owner has to
accept or schedule the residual risks (`docs/quality/RELEASE_READINESS.md`).

## 2026-12-26: Slice 22a: account settings and organisation rename (AUD-362)

- **Scope:**
  - `apps/api/src/modules/auth/settings-routes.ts` (new): `PATCH /api/account/profile`,
    `POST /api/account/password`, `POST|DELETE /api/account/email`,
    `POST /api/auth/email-change/confirm`.
  - `organisations/routes.ts`: `PATCH /api/organisation` (rename, `organisation:update`).
  - Migration 0030: token purpose `email_change`, `users.pending_email` with column grants.
  - `jobs/platform-email.ts`, `mail/templates.ts`: the confirmation link, the taken-address notice,
    the changed-address notice, and the password notice's wording for a change made while signed in.
  - Web: Account page (name, email, password), Organisation page, `/confirm-email`, menu entries.
  - ADR-0019; user manual (Settings), security and testing strategies, roadmap, readiness report.
- **Intended behaviour:** brief §6 (user profiles, secure sessions, audit logging); the owner's
  choices of 2026-12-26: split AUD-362 into 22a and 22b, and change the address only once the new
  inbox confirms it.
- **Reviewer type:** (1) author self-review with mutation checks; (2) independent review (separate
  agent, 2026-12-26): **approve with follow-ups**, all addressed before commit (below).

### Checks executed

| Check              | Result                                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------------------------ |
| `npm run check`    | After the review fixes: pass (email 33, shared 121, api 681 + 2 opt-in skipped, web 224); build ok           |
| `settings.test.ts` | 14 tests after the review; 17 mutation checks in all, each caught (listed in the testing strategy)           |
| Security matrix    | Passes with the new routes classified: four self-service account routes, the confirmation public by token    |
| `npm run e2e`      | 51 passed, 5 skipped by design (includes `account.spec.ts` on desktop and mobile; 6 of 6 repeats beforehand) |

### Findings

- P3, partly fixed: AUD-362 (settings and rename done; two-factor sign-in is slice 22b).
- P4, accepted: AUD-386 (the previous address held in the notice job for up to 7 days).
- P4, open: AUD-387 (no undo link from the previous address).
- P4, fixed: AUD-388 (a role-check test restored grants from a hard-coded list and broke the shared
  test database when a column was added).

### Independent review

Verdict: approve with follow-ups; no P1. It confirmed authentication and permissions on every
route, the Origin check, the password check and its throttle, token races, address normalisation,
the grants and the invoice snapshot, and found:

- P2: a pending email change survived a password reset, a password change and a lock, and a locked
  account could still confirm (AUD-389).
- P3: the form revealed taken addresses through the pending state (AUD-392); the copy said
  contacts never see the organisation name (AUD-395).
- P4: audit gaps (AUD-390), expired requests shown for ever (AUD-391), links not bound to their
  address (AUD-393), the confirm page posting on load (AUD-394), the rename race between tabs
  (AUD-396), smaller items (AUD-397), and a test whose 429 came from the wrong limit (AUD-398).

Fixed: reset, change and lock cancel a pending change (the lock in migration 0031), a locked
account's link is refused, and the current address is warned when a change is requested; requests
expire with their link and stay pending for a taken address too; links store their address; the
confirm page waits for **Confirm new address**; the rename names its organisation; addresses and
cancellations are audited. Accepted: the user's own name in the confirmation email (AUD-397).
Ten more mutation checks, each caught. After the fixes: `npm run check`, the security matrix and
privileges tests, and `npm run e2e` pass (figures in the project status).

## 2026-12-27: Slice 22b: two-factor sign-in (AUD-362)

- **Scope:**
  - Migration 0032: `user_mfa`, `user_recovery_codes` (no app-role privileges), `mfa_challenges`,
    `users.mfa_enabled_at` (read-only for the app); the checker `mfa_code_check` and the
    `app_mfa_*` functions; `app_admin_reset_user_mfa`.
  - `modules/auth/mfa.ts`, `mfa-routes.ts` (new): `POST /api/auth/mfa`, `GET /api/account/mfa`,
    `POST /api/account/mfa/{setup,enable,disable,recovery-codes}`; `routes.ts`: sign-in answers
    `mfa_required` with a challenge cookie, and `openSession` shared by both steps;
    `confirm-password.ts` (moved out of the settings routes).
  - Admin: `POST /api/admin/users/:id/mfa-reset`. Notices: one template for the five changes.
  - Web: the two-factor card on Your account, the code step on the sign-in page, **Reset
    two-factor** in the admin users list.
  - ADR-0020; user manual, security and testing strategies, roadmap, readiness report.
- **Intended behaviour:** brief §6 (multi-factor authentication support); the owner's choice of
  2026-12-26: optional, authenticator app plus recovery codes.
- **Reviewer type:** (1) author self-review with mutation checks; (2) independent review (separate
  agent, 2026-12-27): **approve with follow-ups**; no P1 or P2, no way found to a session without
  the second factor. All findings addressed before commit (below).

### Checks executed

| Check           | Result                                                                                             |
| --------------- | -------------------------------------------------------------------------------------------------- |
| `npm run check` | After the review fixes: pass (email 33, shared 121, api 700 + 2 opt-in skipped, web 228)           |
| `mfa.test.ts`   | 13 tests after the review; 20 mutation checks in all, each caught (listed in the testing strategy) |
| Security matrix | Passes: the code step public by challenge cookie, four self-service routes                         |
| `npm run e2e`   | 53 passed, 5 skipped by design (includes `two-factor.spec.ts`)                                     |
| `docs:build`    | Pass                                                                                               |

### Self-review notes

- Checked that no other path opens a session for an existing account (registration and new-account
  invitations create accounts; a password reset signs no one in), so the code step cannot be
  skipped.
- The code check runs as its own statement before the challenge is used, so a refused code still
  counts towards the limit (a rolled-back transaction would have forgotten it).
- Drizzle spreads a JS array into separate parameters; recovery-code hashes are sent as one
  `string_to_array` parameter (hex, so the comma is safe). Found by the tests.
- Secrets and codes are sent `no-store` (added during the self-review, with a test).
- Left open: no QR code (AUD-399), not enforceable per organisation and not shown to administrators
  (AUD-400).

### Independent review findings (fixed: AUD-401–AUD-406)

- P3: the admin reset accepts platform administrators and the acting administrator (the lock
  refuses them), and for a user without two-factor it still audits and sends a false notice.
- P3: the wrong-code limit is a fixed five per 15 minutes with no escalation and no email to the
  user when it trips (about 0.14% a day for someone holding the password); the same limit lets a
  password-holder keep the real user throttled.
- P3: the replay assertion in `mfa.test.ts` can flake across a 30-second step boundary.
- P4: sign-in challenges survive a password reset, a password change and turning it off; the
  recovery-code notice should also say to make new codes; "try again in 15 minutes" overstates the
  wait and sends no `retry-after`; a TOTP and a recovery code racing on one challenge can use the
  recovery code without a notice; test gaps (production cookie, the `none` branch, a challenge
  after an admin reset); the sign-in page forgets the email after "Start over".

Fixes (migration 0033 for the database parts): administrators and users without it refused by the
reset, with nothing audited or sent; the code limit escalates to an hour from the third pause in a
day, each pause is audited and emailed, recovery codes work while paused, and a password reset
clears it; challenges end on a password reset, a password change and turning it off; the recovery
notice says to make new codes; the real wait is given with `Retry-After`; the recovery notice is
sent before the challenge is used; the sign-in page keeps the email (keyed forms; it had reused the
code box's input). Tests: explicit time steps, and the gaps listed. Nine more mutation checks, each
caught. The mutation scripts ran from a scratch folder and are not kept in the repository.

## 2026-12-27: AUD-337 and AUD-338: audience counts kept by triggers, contact search by prefix

Scope: migrations 0034 and 0035, `contacts/taxonomy-routes.ts` (audience list), `contacts/filters.ts`
(list and export search), the contacts search placeholder; ADR-0021. Search semantics chosen by the
owner: "starts with" (email, domain, "first last", last name).

Self-review (of the first design; the counts were redesigned after the independent review):

- Row-level security: both counts tables are forced, read-only to the application role and filtered
  by `app_current_org_id()`; the trigger functions are `SECURITY DEFINER` owned by `mailora_owner`
  with `search_path` pinned and no execute for the application role or PUBLIC. Tests check the
  privileges, a write refused (42501) and another organisation's counts invisible.
- Correctness: a PL/pgSQL transition table exists only for its own event, so the trigger has one
  branch per event. An inactive contact's memberships are subtracted before the contact is deleted
  (`BEFORE DELETE`), so the membership cascade, which no longer finds the contact, does not count
  them twice. Decrements only update, so a cascade from a deleted audience or organisation never
  re-creates a row. Updates take counters in (audience, status) order (wrong across statements, and
  superseded: see the independent review below). Tests compare the kept counts
  with a full recount after every API action that changes memberships or contact status, and under
  random bulk SQL inserts, status changes, moves between audiences and deletes.
- Search: `starts_with` and `text_pattern_ops` are leakproof, so under FORCE RLS each of the four
  conditions is an index range (a test reads the plan as the application role). The term's spaces
  are collapsed in the application and its case folded by `lower()` in SQL, which the planner folds
  to a constant. A first version lower-cased in JavaScript and broke the AUD-078 test (`İ` folds
  differently); fixed. The term is a parameter, never a pattern, so `%` and `_` are literal.
- Found while measuring and fixed before the tests: functions re-created by hand as the superuser on
  the local databases had the wrong owner (`permission denied for function audience_counts_add`);
  migrations run as `mailora_owner`, which the test database confirms.
- Left: the load tests were not re-run on the stack; the figures are from a local 150,000-contact
  copy as the application role (counts read under 0.1 ms; search 1–5 ms, worst seen 30 ms). Inserting
  contacts is about a third slower with the four extra indexes.

Mutation checks (each caught): no `BEFORE DELETE` trigger for inactive contacts; no email-status
trigger; no update trigger on the membership counts; inactive members not subtracted in the list;
no domain condition; no lower-casing; a "contains" condition added back. The scripts ran from a
scratch folder and are not kept in the repository.

Independent review: approve with follow-ups; four P3s and four P4s (AUD-407–AUD-414), all fixed.

### Independent review findings (fixed: AUD-407–AUD-414)

- P3: the count triggers sorted before the touch trigger that locks the contact, and the automation
  step did not lock it, so a bounce committed while an automation added the contact to an audience
  could leave it counted under its old state for good; the same order allowed a new deadlock.
- P3: counters updated in place: per-row contact triggers took counter rows in scan order, so bulk
  suppress or delete could deadlock with a bounce or another bulk action (the claimed lock order held
  only within one statement), and every write to an audience queued behind the others.
- P3: migration 0034 rewrote `contacts` three times under one long lock; the ADR said once.
- P3: nothing detected or repaired drift, and a negative figure would show.
- P4: a bounce during an audience delete failed on the counters' foreign key; `@gmail` found
  nothing; JavaScript and the stored columns treated white space differently; collation upgrades
  unmentioned; test gaps (unseeded `random()`, organisation delete, upserts, contact moves,
  cross-tenant changes, function privileges, concurrency); stale comments.

Fixes: the counts were redesigned (migration 0035 rewritten, not yet committed). Triggers append to
`audience_count_changes` and never lock a counter; a minute job folds the changes
(`audience_counts_compact`, one at a time) and the list adds unfolded changes itself. Membership
triggers lock the contacts `FOR SHARE` in id order before reading their status and sort after the
touch triggers; the automation step locks its contact. No foreign key on the audience in the
changes. `audience_counts_rebuild` and `counts:rebuild` repair drift; the list floors at zero and
logs. 0034 is one `ALTER TABLE` (about 2 s at 150,000 contacts). Search ignores a leading `@` for
the domain and normalises the term in SQL with the stored columns' own expression. Tests: eight in
`audience-counts.test.ts`, including two-connection interleavings and a no-wait check. Mutation
checks, each caught: no `FOR SHARE` with the triggers sorted before the touch triggers; no `FOR
SHARE` alone (caught by the case where the touch trigger takes no lock); no contact delete trigger;
no status trigger; no organisation check on contact delete; no zero floor; unfolded changes not
read; no `@` stripping; no white-space collapse. The local databases were rolled back to 0033 and
re-migrated; the scratch database was dropped.

## 2026-12-27: Slice 11b: image library (AUD-120, AUD-126)

Scope: image uploads and imports optimised with sharp, disk or S3 storage, per-plan storage limit,
the library page and picker, file deletion through a queue, backups of the images volume, and saved
sections listed without rows. ADR-0022; migration 0036.

### Checks executed

- `npm run check`: email 33, shared 121, api 747, web 234 (2 opt-in skips). New: `images.test.ts`
  (34: formats, rotation and metadata removal, type from the bytes, SVG and disguised files, size
  and pixel limits, deduplication, the 402 storage limit with no orphaned file, permissions,
  paging, rename, usage, cross-tenant 404s, the deletion queue and cleanup job with retries,
  organisation deletion, the app role kept off the queue and the key column, `/i/` path checks,
  import with redirects, private addresses, a private DNS answer, errors and size caps),
  `image-store.test.ts` (5: keys, disk store, S3 commands with a mocked client, configuration),
  web `ImagesPage.test.tsx` (6), tenancy grants, the security matrix (image routes added; session
  and permission checked before the body), the API reference regenerated.
- `npm run e2e`: 56 passed, 6 skipped by design. New `images.spec.ts`: upload, describe and refuse
  a non-image on desktop and phone; use a library image in an email on desktop. `templates.spec.ts`
  covers inserting a saved section, now fetched on use (AUD-126).
- `docs:build`, `format:check`, `db:generate` (no drift).
- Mutation checks, caught: no limit check under the lock; no rotation; no public-address check on
  import; cleanup not deleting; upload allowed with `templates:read`; a failed save keeping its file;
  both pixel-limit layers removed. Equivalent survivors, kept as defence in depth: the first dedupe
  lookup (the one in the transaction also dedupes, after writing a file it then deletes); the
  redirect cap (the loop bound stops at the same count); the header pixel check alone (the decoder's
  own limit also refuses with 413).
- Memory measured with the production settings: a 40-megapixel WebP adds about 170 MB, PNG about
  65 MB, a large JPEG under 20 MB, a 58-megapixel animated GIF under 10 MB. The API limit was raised
  to 576 MB (AUD-420).
- Production stack rebuilt locally: upload through Nginx, file served from the volume with its
  headers, backup, delete, cleanup by the worker, restore with the file back. Nginx configuration
  checked with `nginx -t` and by requests for valid, missing, traversal and wrong-extension paths.

### Self-review notes

- The session and permission are checked before the body (the security matrix caught an upload
  that answered 415 to a request without a session).
- Test organisations are on Enterprise; storage-limit tests set a plan of their own.
- The API reads the built shared package: after adding the limit key, `npm run build -w
@mailora/shared` was needed before the API saw it.
- Findings recorded: AUD-415–AUD-418 accepted with reasons, AUD-419 (stale RLS table count in docs)
  and AUD-420 (API memory) fixed. AUD-120 fixed for library images; AUD-126 fixed.
- Not tested against a real S3 bucket: the S3 store is covered by a mocked client only.

### Independent review

A separate reviewer (fresh context, read-only, with targeted tests and read-only queries) probed
tenant isolation, upload processing, the quota and duplicate races, the import guard, serving, keys,
the cleanup job, backup and restore, permissions, the web code, AUD-126 and the docs. Verdict:
changes required, for one P1.

Held up under probing: forced RLS and grants (column-level UPDATE, no access to `storage_deletions`,
pinned `search_path` on the `SECURITY DEFINER` functions); cross-tenant ids on every route (404);
six concurrent uploads near a 1 MB limit and four concurrent identical uploads (limit kept, one row,
no orphan files); type from the bytes, header pixel check, orientation, and metadata removal for
every output; the import guard against redirects to `127.0.0.1`, `[::ffff:127.0.0.1]`, `0x7f.1` and
`[::ffff:a00:1]`, a dripping body and a silent server; `/i/` in the API and the Nginx regex
location (traversal, encoded slashes, case); key randomness and `assertKey` coverage; the cleanup
lease and backoff.

Findings, all addressed (AUD-421 to AUD-435):

- **P1, AUD-421:** upload bodies were read before the session check, and every upload waiting for
  the optimiser kept its 10 MiB body: one account (or unauthenticated requests) could get the API
  container killed. Now an `onRequest` gate checks the session, a free place (4 per process, else
  503 `BUSY` with `Retry-After`), the permission, the storage limit and the hourly allowance before
  the body is read; bodies must arrive within 60 s; work whose request has gone is skipped; Nginx
  allows two uploads in progress per address; the app retries on `BUSY`.
- **P2, AUD-422:** no height limit (a 1 × 39,000,000 PNG held the queue for 22 s). Refused when
  taller than 8,000 px at 1200 px wide, from the header.
- **P3:** long file names refused (AUD-423; now shortened); `backup.sh` could fail on a live volume
  and then skip copying the dump off (AUD-424; dump copied first, `compose run`, `*.tmp` excluded,
  changed or vanished files tolerated); wrong advice if extracting images failed in a restore
  (AUD-431; own stage); memory understated, 230 MB not 170 (AUD-432; docs and budget corrected).
- **P4:** cleanup did not check for a live row (AUD-425) and files without rows were never removed
  (AUD-426): migration 0037 drops queued keys that have a row again and adds
  `app_storage_orphans_queue` for a daily `maintenance.storage-sweep`; S3 timeouts and checksum mode
  (AUD-427); the meter rounds down to a tenth (AUD-428); the saved-section click uses the fetched
  version and the current email (AUD-429); test gaps (AUD-430); caches keep deleted images
  (AUD-433, accepted, documented); the app role can run the queue functions (AUD-434, accepted,
  documented); the import timeout message (AUD-435). AUD-418's reasoning corrected (the hosted
  page's CSP also blocks http images; the editor's hint says to use https).
- Not confirmed and noted: real S3-compatible providers (only a mocked client is tested; ADR-0022
  says to try one upload first); a fresh host's volume ownership; very large animated GIFs (the 30 s
  timeout bounds them).

### After the fixes

- `npm run check` passed: email 33, shared 121, api 761 (2 opt-in skips), web 236. `npm run e2e`:
  56 passed, 6 skipped by design. `docs:build`, `format:check` and `db:generate` (no drift) passed;
  `nginx -t` passed.
- Mutation checks, each caught by a new test and then restored byte for byte: the gate moved into
  the handler (the signed-out oversized upload got 413 instead of 401); the height limit removed;
  places never released; the abandoned-work check removed.
- Local production stack rebuilt (migration 0037 applied). Through Nginx: a signed-out 9 MiB upload
  got 401 after 64 KB (0.06 s); a 1 × 20,000 PNG got 413; three slow uploads at once from one
  address: two accepted, one 429; the API used 137 MiB of 576 MiB. `backup.sh` with the API
  container stopped wrote the dump and the images archive (no `*.tmp`), copying the dump off first;
  a deleted image's file was gone in about 50 s, and `restore.sh` brought the file and its row back.
- The memory figure (230 MB) is the reviewer's measurement; a flat 40-megapixel test image here
  peaked far lower, so the reviewer's figure is used.

## 2026-12-27: AUD-161, suppressing addresses of deleted contacts on bounce or complaint

- **Problem:** a hard bounce or complaint for a contact deleted since the send matched its recipient
  row, but the row keeps no address and its `contact_id` is cleared, so nothing was suppressed: a
  re-import or a re-added contact could be emailed again.
- **Change:** `parseSesEvent` keeps the addresses SES names (`bouncedRecipients` /
  `complainedRecipients`, else the message's only `destination`), validated with `emailSchema`,
  `Name <address>` unwrapped, at most 10. `applyProviderEvent`, for a hard bounce or complaint whose
  recipient has no contact, adds each address's SHA-256 to `suppressed_addresses` (reason `bounced`
  or `suppressed`) and marks contacts that have the address now, recording history with
  `sentToDeletedContact: true`. Those contacts are locked before the recipient row (the existing lock
  order). No migration: the hashed list and its RLS already exist.
- **Privacy:** nothing new is kept about the person. Deleting a bounced or suppressed contact already
  keeps the same hash; this covers the event arriving after the deletion instead of before.
- **Tests (`delivery.test.ts`):** a soft bounce suppresses nothing; a hard bounce after deletion lists
  the hash once, however often repeated, and the address comes back suppressed when added again; a
  complaint marks a contact re-added before it arrived, with history; the destination fallback;
  another organisation's contact with the same address is untouched. Mutation checks, all caught:
  the bounce call removed, the complaint call removed, re-added contacts not marked, no unwrapping,
  no destination fallback.
- **Docs:** ADR-0010 (events; the deferred item removed), campaign guide, user manual, audit,
  release readiness, project status.

### Independent review

A separate reviewer (read-only; targeted tests, a parser probe and read-only queries) checked hash
consistency, trust in the event, locks, semantics, privacy, RLS, tests and docs. Verdict: changes
required, for one P2. All addressed:

- **P2, AUD-436:** the change preferred the address the bounce or complaint report names (a DSN's
  Final-Recipient) over the address mailed. Forwarding left the mailed address unsuppressed; a
  hostile mail server could list other addresses. Now only the message's single destination is
  used, and a named recipient list must include it.
- **P3, AUD-437:** a hard bounce or complaint after the contact's address changed marked the contact
  on its new address and never suppressed the old one. Now the mailed address is suppressed and the
  contact on another address is left alone (`afterSend: 'address changed'`).
- **P4:** stale comment and docs, including an overstated "nothing new is stored" (a late event for
  a contact deleted while active does add a hash; ADR-0010 now says so), the security strategy, the
  status line, and release readiness still listing AUD-126 and AUD-362 (AUD-438); test gaps
  (AUD-439); a suspected lock-order gap, closed by locking the linked contact and contacts holding
  the mailed address in one ordered statement (AUD-440); a contact created at the same moment can
  show `active` while listed, but is never mailed (AUD-441, accepted).
- Held up: the hash is computed the same way everywhere (lower-case check constraint, `emailSchema`
  on every write); organisation isolation through the `SECURITY DEFINER` lookup and forced RLS;
  idempotency; soft-then-hard and re-add timing; no addresses in logs; the audit arithmetic.

### After the fixes

- `delivery.test.ts`, `delivery-volume.test.ts` and `sns.test.ts`: 64 passed. New: parser cases
  (normalisation, display names, confirmation by the named list, mismatches, malformed lists, several
  or no destinations, Delivery and Reject), the forwarding mismatch, the changed address, a hard
  bounce leaving a suppressed re-added contact alone, and the sending organisation's list in the
  cross-organisation test. The test fixture now takes the message's destination.
- Mutation checks, each caught and restored byte for byte: the named list ignored, the changed
  address ignored, the active-only guard removed, several destinations accepted.

## 2026-12-27: AUD-202 and AUD-234, step history retention and webhook payload erasure

Decisions (the owner's): step details kept for 90 days after a run finishes; deleting a contact
erases its data from earlier webhook deliveries.

- **AUD-202:** `AUTOMATION_LIMITS.stepHistoryDays = 90`. The hourly cleanup calls
  `app_purge_automation_steps(90, 5000)` (migration 0038, `SECURITY DEFINER`, up to 20 batches),
  which deletes steps older than 90 days of runs that finished over 90 days ago (index
  `automation_run_steps_occurred_idx`, oldest first). It sets a transaction-local
  `mailora.step_retention`, and the count trigger skips its decrement then, so the per-step totals
  are not lowered; a contact deletion still lowers them by the steps still kept (AUD-213). The
  History tab explains an old run with no steps.
- **AUD-234:** `webhook_deliveries.contact_id` records the contact in `data.contact.id` (set on
  insert, backfilled by the migration; index on organisation and contact). Deleting contacts (single
  or bulk) replaces the data of their earlier deliveries, sent or waiting, with
  `{ contact: { id }, erased: true }` through `app_erased_webhook_payload`. The `contact.deleted`
  event keeps the address until it leaves `pending` (delivered or given up on, by any path), when the
  trigger `webhook_deliveries_erase_contact_deleted` erases it. The migration also erases
  deliveries already held for contacts deleted earlier.
- **Tests:** `webhooks.test.ts` (sent and waiting deliveries erased, waiting ones go out erased, the
  deletion event delivered with the address and erased after, bulk deletion, failure for good,
  another contact and another organisation untouched) and the new `automation-retention.test.ts`
  (old run's steps removed, recent and still-waiting runs kept, totals unchanged, run as the app
  role, a later contact deletion still lowers totals). Mutation checks, all caught: the purge
  lowering totals, steps of unfinished runs purged, the trigger dropped, no erasure on single
  deletion, contact id not recorded. The migration's backfill of existing rows is not covered by a
  test (the development database had no deliveries).
- **Docs:** ADR-0013, ADR-0015, technical webhooks, database design, operations, user manual
  (automations, integrations), security strategy, audit, project status.

### Independent review

Approve with follow-ups. Recorded as AUD-442 to AUD-452 and handled:

- **AUD-442 (P2), fixed:** "Send again" copied a delivery without `contact_id`, so the copy escaped
  erasure. The resend copies it; a test resends, deletes the contact through the API and checks the
  copy is erased.
- **AUD-443 (P3), fixed:** the purge re-read every old step of runs not yet purgeable on each batch
  (1.9 s a batch on 10 million steps). Reworked within the unreleased migration 0038: the steps
  index on `occurred_at` is replaced by `automation_runs_finished_idx (finished_at, id)`, and the
  purge walks finished runs from a stored position (`automation_step_retention`, no access for the
  app role), deleting through the run index; 2,000 runs a batch, up to 50 batches an hour. It now
  returns runs covered. A test checks batches resume where they stopped. Plans checked with
  EXPLAIN: both statements use the indexes.
- **AUD-444 (P3), fixed:** the purge runs last in the hourly cleanup, and its failure is logged.
- **AUD-445 (P3), mitigated:** the operations guide says to run the 0038 update at a quiet time.
- **AUD-446 (P4), accepted:** a delivery already picked up by the worker goes out unerased; ADR-0015
  and the webhooks guide say so.
- **AUD-447 (P4), mitigated:** erasure and both ways of turning an endpoint off lock deliveries in id
  order; one rare ordering remains, where PostgreSQL aborts one side.
- **AUD-448 (P4), fixed:** the purge never uses less than 90 days; tested.
- **AUD-449 (P4), accepted:** any role can set the retention flag; only its own totals could be
  overstated. Noted in ADR-0013.
- **AUD-450 (P4), fixed:** the setting test now calls the purge and reads the setting on the same
  connection.
- **AUD-451 (P4), partly fixed:** resend, API deletion and order payloads tested; the migration's
  backfill and one-off erasure are not.
- **AUD-452 (P4), fixed (owner's decision):** erasure keeps the event's own details (an order's id,
  total and items, the form, which fields changed) and reduces `data.contact` to its id; tested.

Migration 0038 had not left this machine, so it was rewritten rather than followed by another; it
was undone on the local development and test databases and applied again. Mutation checks on the
new protections, both caught: the resend without `contact_id`, the purge without its 90-day floor.

## 2026-12-27: Open-findings pass (ADR-0023, migrations 0039 and 0040)

### Scope

Every finding still open on the register: AUD-002, AUD-037, AUD-055, AUD-131, AUD-134, AUD-177,
AUD-178, AUD-183, AUD-203, AUD-228, AUD-229, AUD-235, AUD-250, AUD-311, AUD-339, AUD-373, AUD-387,
AUD-399, AUD-400, AUD-451, and the sending-domain E2E test that sometimes failed.

Choices made in this pass, where the register left them open:

- a server-rendered SVG QR code (`qrcode`, MIT) rather than a browser library (AUD-399);
- an organisation setting that requires two-factor sign-in, plus a column on the admin users page
  (AUD-400);
- an undo link in the notice to the previous address (AUD-387);
- Nginx limits per session with a per-address ceiling (AUD-339);
- a PostgreSQL store for the shared limits instead of Redis (ADR-0023).

### Self-review

- **Shared limits:** the table is unlogged and the application role has no access to it; the
  counting functions use `SECURITY DEFINER` with a pinned `search_path`; a refused hit is not
  counted; keys are hashed before they leave the process; the tenancy test checks the grants.
- **Two-factor requirement:** enforced in `inActiveOrganisation`, so every organisation route is
  covered, and the account routes stay reachable. Enabling it requires that the caller already uses
  two-factor.
- **Tests:** written for each fix (see TESTING_STRATEGY, "Open-findings pass").
- **Paystack:** checked against Paystack's official OpenAPI description, since the documentation
  site refused automated reading. Two request fields were corrected. The webhook header and event
  names are still unconfirmed (AUD-250 stays partly fixed).
- **Mutation checks, all caught:** the two-factor requirement turned off; the undo token accepted as
  a confirm token; SES signing as well.

### Independent review

Request changes: one P1, one P2, three P3s and seven P4s, recorded as AUD-453 to AUD-464.

- **AUD-453 (P1), fixed:** the undo did not shut out whoever made the change.
  - They knew the password, and it kept working. The undo now replaces the password with an unknown
    one.
  - It now also turns off two-factor sign-in turned on from 24 hours before the change, through
    `app_mfa_clear_for_undo` (migration 0040). That function works only in the transaction that has
    just used the link.
  - A second change deleted the owner's link. Undo links are now dated at their change: older ones
    survive, and using one kills the newer ones.
  - A late notice could mint a link after the owner's undo. The worker now sends none in that case.
  - Tests cover A→B→C with the attacker undoing first, the late notice, both two-factor cases and
    the password. Four mutation checks caught.
- **AUD-454 (P2), fixed:**
  - The shared per-host ceiling is now read before either counter is taken, so held calls no longer
    spend the organisation's allowance.
  - The ceiling went from 600 to 6,000 a minute.
  - Held deliveries say "Waiting" in the log.
  - Mutation-checked.
- **AUD-455 (P3), fixed:** session-free paths keep the per-address Nginx limit whatever cookie is
  sent. Checked with `nginx -t` and a location probe in a container.
- **AUD-456 (P3), fixed:** menu items are out of the tab order.
- **AUD-457 (P3), fixed:** a locked account cannot be undone.
- **AUD-458 to AUD-462 (P4), fixed:**
  - a test comment now asserts the real behaviour;
  - the counter test uses an hour's window;
  - a wrong key from an address already over the limit is answered after a read, with no write;
  - only a readable kit becomes the default;
  - two-factor status is shown only to managers.
- **AUD-463 (P4), accepted and documented:** API keys are not asked for two-factor.
- **AUD-464 (P4), no change:** the reviewer could not verify the digests offline; they were read
  from the registry.

The fixes were verified by tests and mutation checks, but not re-reviewed.

## 2026-12-27: Slice A, the organisation's audit log and automation activity on the dashboard (ADR-0024, migration 0041)

Scope: `GET /api/organisation/audit` and **Settings → Audit log**; `automations` on the dashboard
overview and its card; indexes on `automation_runs` and `automation_run_counts`.

### Self-review

- **Isolation:** the route reads through the application role under forced RLS, and also filters
  on the organisation. Another organisation's rows are tested to stay out.
- **Staff rows:** administrator, reason, details and address are removed on the server. A member
  filter adds `not staff`, so an administrator's id cannot be used to find their rows. Both are
  tested.
- **Input:** cursors are checked as timestamp text and a bigint id (`BIGINT_ID`) before use.
  Category prefixes are bound parameters with `_` escaped (tested).
- **Security matrix:** the cross-organisation check met a new difference, the victim's own export
  rows. The snapshot was narrowed to drop only those.
- **Accuracy:** account events are recorded with no organisation, so the manual does not claim
  sign-ins are listed. Accounts are never deleted, so a missing actor is Mailora itself.
- **Mutation checks, all caught (10):**
  - staff metadata, address and actor shown;
  - `_` unescaped;
  - an inclusive cursor;
  - a member filter that matches staff;
  - an exclusive `to` day;
  - UUID cursor ids;
  - the entered-period bound removed;
  - in-progress counting every status.

### Independent review

Changes required: four P3s and six P4s, recorded as AUD-466 to AUD-475. No P1 or P2.

- **AUD-466 (P3), fixed:** dates are UTC days whatever the session's time zone. Tested at UTC+14 and
  UTC−11; mutation caught.
- **AUD-467 (P3), fixed:** impossible dates are a 400, not a 500 that writes a platform error.
  Mutation caught.
- **AUD-468 (P3), fixed:** each entry has an actor kind. API keys are named; forms and unsubscribes
  read "Not a member".
- **AUD-469 (P3), fixed:** former members are shown without their name or email. There are three
  guards: the membership join, the `users` join and the actor kind. A test with all three removed
  fails.
- **AUD-470 to AUD-474 (P4), fixed:**
  - index-only scans (migration 0041 regenerated before commit);
  - dashboard wording, and failures counted as activity (mutation caught);
  - a narrower snapshot in the security matrix;
  - every page of members loaded (mutation caught);
  - a label for staff viewing the audit log.
- **AUD-475 (P4), partly fixed:** React keys fixed. Two points accepted: the date range limit, and
  the ISO date style that cursors rely on.

The reviewer judged showing former members' past actions acceptable, and their current details
not. The fix follows that view. The fixes were verified by tests and mutation checks, but not
re-reviewed.

## 2026-12-27: Slice B, background exports (ADR-0025, migration 0042)

Scope: `GET/POST /api/exports`, `GET /api/exports/:id/download`, `DELETE /api/exports/:id`; the
`exports.build` and `maintenance.export-cleanup` jobs; the export store (disk or S3); the CSV
sources shared with the streaming exports; the **Exports** page and the export buttons.

### Self-review

- **Privacy:** RLS on organisation and person, and the routes filter the same way. Tested through
  the routes and in the database with another person's id.
- **Authorisation:** every permission the kind needs, when asking, on every page of the build
  (`asMember`) and when downloading. A role change before the build and before the download is
  tested.
- **Files:** random keys checked before use; 0600 files in 0700 folders (tested); work files on
  the exports volume, because the containers' `/tmp` is a 64 MB tmpfs (found while writing the
  docs, fixed before the review).
- **Mutation checks, all caught (7):** the download permission check, the build permission
  check, the unfinished limit, deletion of a file built for a removed export, deletion on expiry,
  the not-ready check, the expiry-time check.

### Independent review

Changes required: one P2, two P3s and seven P4s, recorded as AUD-476 to AUD-485. No P1.

- **AUD-476 (P2), fixed:** a write error could crash the worker. Writes go through a stream
  pipeline; the work folder is made inside the error handling.
- **AUD-477 (P3), fixed:** builds stop at the queue's abort and when the export is no longer
  running; the cut-off counts from the start of the build.
- **AUD-478 (P3), fixed:** 512 MB a file, 10 kept per person, 1 GB free space.
- **AUD-479 to AUD-485 (P4):** download audited only once the file opens; "asked for" actions and
  the Exports category; search text dropped after the build (other retention points documented);
  S3 versioning documented; Exports page fixes; tests for each claim; formulas after leading
  spaces.
- **Mutation checks of the fixes, all caught (13):** the per-page status check, the abort check,
  the claim's status filter, the advisory lock, the generic failure, the sweep's eighth day, the
  kept cap, the search text kept, and the lock, two-factor and suspension checks in `asMember`.
  Two mutations survived at first (the per-page status check and the claim's filter); the tests
  were strengthened until they were caught.

The fixes were verified by tests and mutation checks, but not re-reviewed.

## 2026-12-27: Slice C, conditional content (ADR-0026)

### Self-review

- **Forging regions:** markers carry the render's random nonce and only the renderer writes them
  (as `mj-raw`); regions are resolved before any contact value goes in; a contact value that
  looks like a start or end marker stays text (tested).
- **When in doubt, hidden:** a region with a missing or invalid rule is dropped; stray markers are
  removed.
- **Who sees everything:** test emails, the preview (by default) and the HTML export show every
  row.
- **Mutation checks, all caught (8):** an invalid rule kept, `is not` inverted, case-sensitive
  comparison, all treated as any, no resolution before filling, no markers in HTML, none in text,
  test emails without every row.

### Independent review

Changes required: one P2, four P3s and eight P4s, recorded as AUD-486 to AUD-493. No P1. The
reviewer found no way to forge or close a region, and checked that dropping a region leaves
balanced HTML (Outlook comments included) in every layout tried.

- **AUD-486 (P2), fixed:** an unsubscribe link only in a conditional row passed the check.
- **AUD-487 to AUD-490 (P3), fixed:** saved sections and rules; deleting a field in use; yes/no,
  number and date values; reserved field keys.
- **AUD-491 to AUD-493 (P4):** stronger structure test and UI tests, resolution skipped without
  markers, fieldsets per rule, spaces-only values; three accepted as documented.
- **Mutation checks of the fixes, all caught (9):** the unsubscribe link counted in a conditional
  row, no all-conditional warning, spaces-only values, rules kept in saved sections, keys not
  reserved, a replaced row losing its rule, a replaced row taking the section's rule, deletion of a
  field in use, and a start marker inside a section.

The fixes were verified by tests and mutation checks, but not re-reviewed.

## 2026-12-28: Form field types (ADR-0014, no migration)

### Self-review

- **Choices:** the server accepts only choices the form lists, from the script and the hosted page
  alike (tested with a forged value); choices are escaped on the hosted page and set as text by the
  script.
- **Repeated names:** the form parser now keeps every value of a repeated name, for multiple choice.
  Fields with one answer still read the last; a repeated honeypot counts as filled.
- **Web addresses:** only http and https, without a user name or password.
- **Fixed on the way:** the form editor was wider than a phone's screen (the embed code stretched the
  page's one column); the same grid was corrected on the contact, campaign and segment pages.
- **Found while taking screenshots (AUD-606):** setting up two-factor sign-in showed the password just
  typed, as plain text, in the code box: React reused the input for the next step. Fixed with keys; the
  test fails without them.
- **Email builder (AUD-607, AUD-608):** a block's actions and its text formatting are now one bar that
  stays inside the canvas. Testing it found that adding a link to formatted text crashed the editor; also
  fixed. The tests cover desktop and phone.
- **Server set-up (`deploy/scripts/setup.sh`):** run in full on clean systems with systemd, in containers:
  staging on Debian 13 (sign-up, caught email, administrator, update, taken ports, data kept) and
  production on Ubuntu 24.04 (settings, refusal of a test key and of missing DNS, certificate from a
  local ACME server, redirect, update after a backup, renewal). Not run on a real VM, with the real
  Let's Encrypt, a real email provider or Paystack. It refuses the Proxmox host, staging on a public
  address, one kind of server over the other, and a second copy over an existing database; secrets are
  generated in files only root can read. Found and fixed: images built from a clone with a strict umask
  held files the containers could not read. No independent review.
- **Help at `/docs/`:** static files, readable without signing in, so only customer-facing pages are built
  in; checked that the output holds no operator page, repository link or audit number. The page policy is
  the app's own: VitePress's inline scripts are moved to files rather than allowing inline scripts. Every
  page, link, anchor and picture was checked behind a real Nginx with the shipped configuration (its
  paths and one memory zone adapted to macOS). The image itself was not built (Docker was not running).
  No independent review.
- **Public home page:** one new public endpoint, `GET /api/plans`: plan names, prices and limits only, never provider codes or anything about an organisation (tested, and listed in the access-control matrix). Not reviewed independently.
- **Known limits:** several choices are one text value, so a choice whose text is part of another
  ("News", "Newsletter") also matches it with **contains** in a segment. Adding a question makes its
  contact field at once, so leaving the form without saving keeps the field.

### Independent review

Not done yet.

## 2027-01-02: Real email from a staging server (ADR-0038, migration 0056)

### Self-review

- **Found sound:** the code check follows the portal sign-in's rules and shares its count of wrong
  codes; the app role has no privilege on the table; the 24-hour limit is a table constraint; the
  database is asked before every message, and no copy goes out if it cannot answer.
- **AUD-609 (P2), fixed:** a hung relay could collect copies and send them after real email was off.
- **AUD-610 (P3), fixed:** the worker refuses the live relay as the usual SMTP server.
- **AUD-611 (P4), fixed:** wording of unconfirmed copies; order of the manual's page.
- **Found while testing, not part of this change:** AUD-612 and AUD-613 (P3), both in tests, fixed.
- **Mutation checks of the fixes:** 3 of 3 caught.
- **Not tested:** a real provider.

### Checks executed

On a server with 2 cores and 2 GB, the suites in parts: shared 149, email 36, web 315, API 1,016
(2 opt-in skips); lint, type checks, build, both documentation builds, no schema drift, `npm audit`
with nothing high; `npm run e2e` 68 passed, 6 skipped by design. Tests that timed out while parts ran
side by side passed when run alone; one, which parses 1.5 million lines, needed a longer limit.

### Independent review

Not done yet. The change can send email to real people and should have one before release.

## 2026-12-28: Interface redesign, custom tracking domains (ADR-0037, migration 0055), AUD-092 and AUD-193

### Self-review

- **Tracking domains:** the worker connects only to public addresses, and only once the CNAME names
  Mailora; the reply is capped at 64 bytes and five seconds. A name changed or removed while a check
  runs keeps its own status (tested). Nginx was run locally with the real templates: a tracking name
  answers only `/api/t/`, certificate challenges work for any name, other unknown names are still
  dropped, a 176-character name loads, and an incomplete certificate folder is skipped.
- **Fixed on the way:** `certbot renew && reload` would have skipped the reload for every site when one
  customer's name failed to renew.
- **AUD-193:** a valid link still answers from an address that has used up its invalid-link allowance
  (tested).
- **End-to-end suite:** the first run failed five tests (each on desktop and mobile) that looked for the
  old interface's wording or layout; updated, the suite passes: 60 passed, 6 skipped by design.
- **Not tested:** certificates from Let's Encrypt and `tracking-certs.sh` end to end (no server; Docker
  was not running), and icons in real mail clients.

### Independent review

Not done yet. The tracking-domain part is security-sensitive and should have one before release.

## 2026-12-28: Follow-up, the accepted F findings fixed (AUD-579, AUD-591, AUD-600)

- **AUD-579:** data key ids are scoped to the installation's origin; values under ids not
  recognised open by trying each key, a recognised id opens with its own key only.
- **AUD-591:** the permission is checked before a DKIM key is generated.
- **AUD-600:** the worker refuses to start when SES says a named configuration set does not exist.
- **Mutation checks:** 8 of 8 caught.

### Independent review

No P1 or P2; two P3s and three P4s, recorded as AUD-602 to AUD-605. The reviewer confirmed stored
v1 and v2 values still open, the new prefix passes the reseal function's shape check, every
caller derives the same origin, the permission check matches the main transaction's errors, and
`NotFoundException` is SESv2's name for a missing set.

- **AUD-602, AUD-603 (P3), fixed:** the spy test checks a positive count; only a missing set stops
  the worker.
- **AUD-604 (P4), fixed;** AUD-605 (P4) accepted.

The fixes were verified by tests, but not re-reviewed.

## 2026-12-28: Slice F3, platform email through the SES API (ADR-0036)

### Self-review

- **Shape:** the same nodemailer message as SMTP, through its SES transport (raw MIME), the same
  request bounds as campaign delivery, the job's own retries.
- **Mutation checks before the review:** 7 of 7 caught.

### Independent review

One P2, four P3s and three P4s, recorded as AUD-593 to AUD-600. No P1. The reviewer read
nodemailer's SES transport to confirm the per-message configuration set and message id, and found
no token or address in logs or errors, no new header injection, and no other code path reading
`MAIL_TRANSPORT`. It confirmed SES events with unknown message ids touch no campaign data.

- **AUD-593 (P2), fixed:** empty env lines mean unset for the worker's optional mail settings,
  so the shipped template works with `ses`.
- **AUD-594 to AUD-597 (P3), fixed:** the campaigns' configuration set refused and the default-set
  behaviour documented; SES error names recorded; the missing tests; the status page.
- **AUD-598 to AUD-600 (P4):** fixed (a failed load retried, IAM and credentials notes, set names
  and the development sender checked); a missing set found only at the first send, accepted.
- **Mutation checks of the fixes:** 7 of 7 caught.
- **AUD-601 (P3), fixed:** the final run, just after midnight UTC, found two analytics tests that
  depended on the time of day; they now keep their sends on today's UTC date.

The fixes were verified by tests and mutation checks, but not re-reviewed.

## 2026-12-28: Slice F2, DKIM key rotation (ADR-0035, migrations 0053 and 0054)

### Self-review

- **Provider behaviour:** AWS does not document what a verified identity does while it confirms a
  changed BYODKIM key, so Mailora switches only after its own lookup finds the record and keeps
  the domain in service for 72 hours while SES still sends for it.
- **Ownership:** identities under any of the domain's own selectors count as Mailora's, so an
  interrupted switch is finished rather than reported as someone else's domain.
- **Mutation checks before the review:** 13 of 17 caught; four tests added for the survivors (a
  rotation replaced during a check, the sync accepting the next selector, the removal job's
  selectors, the wrong-record warning).

### Independent review

No P1 or P2. Five P3s and eight P4s, recorded as AUD-580 to AUD-592. The reviewer checked tenant
isolation and permissions, moving the sealed key between columns with the same context, reseal
racing the switch, migration 0054 against 0052 on a fresh database, the constraints on a live
table, deadlocks, the guarded write, sync racing the switch, an unregistered identity, relay
signing in flight, the grace rule and rollback, and found them sound.

- **AUD-580 to AUD-584 (P3), fixed:** a found but unswitched record shown and retried hourly; no
  cancelling once found; remove an exposed key's record at once; the new record marked needed; a
  test for the next key's data key rotation.
- **AUD-585 to AUD-592 (P4):** seven fixed (re-read after a lost race, a lock timeout, refreshed
  after refusals, a dated time, one rotation a week, the rollback note, the copy), one accepted
  (key generation before the permission check, as when adding a domain).
- **Migration 0054** was changed after it was applied (the due-checks function): applied again by
  hand to the dev, test and E2E databases and its recorded hash updated.
- **Mutation checks of the fixes:** 7 of 7 caught, after a test for a check losing a race.

The fixes were verified by tests and mutation checks, but not re-reviewed.

## 2026-12-28: Slice F1, data key rotation (ADR-0034, migration 0052)

### Self-review

- **Cryptography:** the key id is an HMAC under the key with its own label, so it names the key
  and reveals nothing; a forged id only picks that key, and the GCM tag fails. `v1` values are
  opened by trying each key, the current first; context binding still ties a value to its row.
- **Tenant isolation:** the listing function returns ids only; values are read and written inside
  each organisation's tenant transaction, under RLS, filtered by organisation as well.
- **Mutation checks before the review:** 8 of 11 caught; three tests were added for the
  survivors (a value with extra parts, the compare-and-swap with a held row lock, many unreadable
  values in small batches).

### Independent review

Changes required: one P1, five P3s and five P4s, recorded as AUD-569 to AUD-579. No P2. The
reviewer confirmed the four sealed columns are all there are (admin TOTP secrets are never
sealed, and no sealed value reaches job payloads, exports or the audit log), that every process
opening values gets the previous keys, each column's context, the compare-and-swap under READ
COMMITTED, the definer function's settings and the config parsing.

- **AUD-569 (P1), fixed:** outside a rotation values are sealed in the `v1` format the previous
  release reads, so an ordinary rollback stays safe; `v2` only during a rotation. Rollback during
  and after a rotation is documented as not possible. A test opens a value the way the previous
  release does.
- **AUD-570 to AUD-574 (P3), fixed:** paging in id order past unreadable organisations; leak,
  backup and restart guidance; tests for the log line, scheduling, paging and stopping.
- **AUD-575 to AUD-579 (P4):** four fixed (one start job, time checked before every batch, a full
  count, only a key prefix accepted), one accepted (key ids are linkable across dumps).
- **Migration 0052** was changed after it was applied: applied again by hand to the dev, test and
  E2E databases and its recorded hash updated.
- **Mutation checks of the fixes:** 10 of 10 caught, after a test for running out of time partway
  through an organisation.

The fixes were verified by tests and mutation checks, but not re-reviewed.

## 2026-12-27: Slice E4, countries in reports (ADR-0033, migration 0051)

### Self-review

- **Privacy:** the address is used once, for the lookup, and only for a person; the database
  function and a check keep a country off a proxy's or scanner's event.
- **Memory:** measured with the real DB-IP Lite file under the API's 192 MB heap. A first version
  kept the loading arrays alive through its closures (44 MB); the lookup now holds only typed
  arrays (about 20 MB).
- **Mutation checks before the review:** 8 of 11 caught; the three survivors are redundant guards
  (Node's own IPv6 validation, the function's person check behind the route's, the check behind
  the roll-up's filter).

### Independent review

No P1: the reviewer confirmed no address is stored, logged or carried in an error. One P2, five
P3s and eight P4s, recorded as AUD-555 to AUD-568. The reviewer checked address parsing (zones,
mapped and hex forms, `::` edges, leading zeros, long input), the binary search, typed-array and
BigInt maths, gzip errors, the function body against migration 0017, the grants, the roll-up, CSV
safety and the licence's attribution, and found them sound.

- **AUD-555 (P2), fixed:** the country is an optional argument of the one recording function, so
  the previous release keeps recording during an update and after a rollback (a test calls it
  with eight arguments).
- **AUD-556 to AUD-560 (P3), fixed:** the check added `NOT VALID`; any line not of three columns
  refuses the file; `docker compose restart api` for updates; `deploy/geoip/` in the repository;
  the install folder.
- **AUD-561 to AUD-568 (P4), fixed:** streams closed; tighter limits; overlaps refused; "Other
  countries" last; the new tab announced; privacy notes; stronger tests; the header comment, the
  CSV credit's blank line and a safe download.
- **Migration 0051** was changed after it was applied: the changes were applied by hand to the
  dev, test and E2E databases and its recorded hash updated.
- **Mutation checks of the fixes:** 6 of 7 caught. The survivor is closing the file handles, which
  no test observes without reaching into the streams.

The fixes were verified by tests, mutation checks and the real file, but not re-reviewed.

## 2026-12-27: Slice E3, SES MAIL FROM (ADR-0032, migration 0050)

### Self-review

- **Never gating sending:** `BehaviorOnMxFailure: USE_DEFAULT_VALUE`, readiness ignores the
  MAIL FROM columns, and an SES error setting it is kept apart from the identity's status.
- **Ownership:** MAIL FROM is set only after the ownership check, so another account's identity is
  never changed.
- **Mutation checks before the review:** 8 of 8 caught, after one test was strengthened.

### Independent review

No P1 or P2. Six P3s and six P4s, recorded as AUD-543 to AUD-554. The reviewer checked the SES v2
field names and statuses, the record values against AWS's documentation, the ownership order,
churn and rate limits, readiness, moving between SES and a relay, other users of the record type,
and database permissions, and found them sound.

- **AUD-543 (P3), fixed:** the TXT record is looked up by Mailora itself; SES checks only the MX.
- **AUD-544 to AUD-548 (P3), fixed:** the card's wording; SES errors logged by name; two tests
  that could not fail or did not run the path; the deployment docs and the domain guide.
- **AUD-549 to AUD-554 (P4), fixed:** the unused `failed` status removed; SES's behaviour on a
  missing MX set back; stale records cleared for an identity no longer Mailora's; the priority in
  its own row; the note's way out; no MAIL FROM for over-long domains.
- **Migration 0050** was rolled back on the dev and test databases (it was not committed) and
  generated again with the new column and the narrower check.
- **Mutation checks of the fixes:** 17 of 17 caught, after unit tests of the SPF lookup were added.

The fixes were verified by tests and mutation checks, but not re-reviewed.

## 2026-12-27: Slice E2, bounce mailbox (ADR-0031, migration 0049)

### Self-review

- **Trust:** a bounce report is untrusted mail. It is acted on only when it reaches a signed bounce
  address whose HMAC covers the recipient row and a failed address, so a forger can only bounce
  the address they were mailed at.
- **Library:** `mailparser` drops `message/delivery-status` parts, so the IMAP server's own MIME
  parsing is used (`bodyStructure`, then one part downloaded and decoded).
- **Checked by hand:** the IMAP adapter against a local GreenMail server, twice (before and after
  the fixes).
- **Mutation checks before the review:** 18 of 18 caught.

### Independent review

No P1: nobody without the secret can bounce, suppress or count an address other than one they
were mailed at. Four P2s, seven P3s and six P4s, recorded as AUD-528 to AUD-542. The reviewer
checked the HMAC input and comparison, the token pattern, the definer function, parsing limits and
ReDoS, the imapflow options, lock and logout, logging, the job's policy and the config, and found
them sound.

- **AUD-528 (P2), fixed:** the IMAP client's error events are heard, so a dropped connection
  cannot end the worker.
- **AUD-529 (P2), fixed:** no config error repeats the IMAP address or its password.
- **AUD-530 (P2), fixed:** without delivery events, a message that drew no report within 3 days
  counts as delivered for the soft-bounce count.
- **AUD-531 (P2), fixed:** sender, routing, system and protocol codes are soft.
- **AUD-532 to AUD-538 (P3), fixed:** tests; unreadable reports kept; forwarded mail verified
  against its original recipient; keywords instead of `\Seen`; repeated failures skipped; the
  scheme's case; docs (DMARC on DKIM alone).
- **AUD-539 to AUD-542 (P4), fixed:** the local-part limit, Last-Attempt-Date, reports about
  unsent recipients kept and shutdown heard, the expunge note, a duplicate comment, `%` validated.
- **Mutation checks of the fixes:** 21 of 21 caught, after four tests were strengthened.

The fixes were verified by tests, mutation checks and the GreenMail check, but not re-reviewed.

## 2026-12-27: Slice E1, soft-bounce limit (ADR-0030, migration 0048)

### Self-review

- **Locks:** the delivery reset reads the recipient's contact without a lock, updates the contact,
  then the recipient: contact before recipient, as everywhere else. A count of 0 locks nothing.
- **Found while testing:** the column grant on `organisations.soft_bounce_limit` was missing, and
  SES delivery events carried no mailed address; both fixed before the review.

### Independent review

No P1 or P2. Three P3s and five P4s, recorded as AUD-520 to AUD-527. The reviewer checked lock
order, repeated events, a hard bounce after a soft one, deleted contacts and changed addresses,
every path that changes an address or its status, the migration's grant and check, RLS in the
event path and the route, the permission and audit of the route, validation and the web card, and
found them sound.

- **AUD-520 (P3), fixed:** refusals of the message itself do not count.
- **AUD-521 (P3), fixed:** the history entry says the limit marked the address.
- **AUD-522 (P3), fixed:** the missing tests added; this found a test that dropped the new grant.
- **AUD-523 to AUD-527 (P4), fixed:** repeated deliveries, an unknown address, the ADR's cost
  note, a database check on the count, "100 or more" at the cap.
- **Mutation checks of the slice:** 10 of 10 caught.

The fixes were verified by tests and mutation checks, but not re-reviewed.

## 2026-12-27: Slice D3, RSS campaigns (ADR-0029, migration 0047)

- **Files/modules:** `jobs/rss.ts` (new), `jobs/queue.ts`, `jobs/worker.ts`, `jobs/delivery.ts`,
  `modules/campaigns/{routes,check}.ts`, `modules/images/fetch.ts` (headers as options), migration
  0047, shared `rss.ts` and the `rss` block, the renderer, the builder (library, canvas,
  inspector), the campaign pages and `RssCampaign.tsx`.
- **Intended behaviour:** a campaign kind that checks a feed on a schedule and sends its new posts
  as an issue, an ordinary campaign sent through dispatch.
- **Reviewer type:** author self-review, then an independent review agent (read-only).

### Checks executed (final state)

| Command                              | Result                                                   |
| ------------------------------------ | -------------------------------------------------------- |
| `npm run check`                      | Pass: shared 145, email 36, API 867 (2 skipped), web 284 |
| `npx prettier --check .`             | Pass                                                     |
| `npm run docs:build`                 | Pass                                                     |
| Drift check (`drizzle-kit generate`) | No schema changes                                        |
| Migrations on a fresh database       | Pass, function and foreign key present                   |
| `npm run e2e`                        | Pass: 60 passed, 6 skipped                               |
| Mutation checks                      | 19 of 19 (after two weak assertions were strengthened)   |

### Self-review

- Feed content is untrusted and reaches an email only as plain text and checked links; the fetch is
  the image import's (https, public addresses, redirects checked, size and time limits).
- The due list is a SECURITY DEFINER function returning ids; everything else runs under the
  organisation's RLS. Each check is leased, reads the feed with no transaction open, then
  rechecks status and settings under the row lock before making an issue; the issue's dispatch
  job is queued in the same transaction.
- An RSS campaign never sends itself: delivery skips it and resume queues no delivery job.

### Independent review

Changes required: five P2s, seven P3s and seven P4s, recorded as AUD-508 to AUD-519. No P1: the
reviewer found the fetch, the merge-tag protection, the function, RLS, the foreign key, the lease
and the lifecycle sound.

- **AUD-508 to AUD-512 (P2), fixed:** entities and relative links; brace runs; long names; the
  first successful read as the baseline; character-safe cutting and a catch-all that records
  unexpected errors.
- **AUD-513 to AUD-518 (P3), fixed:** the size check, undotted links, parallel ticks, suspended
  organisations, docs and tests.
- **AUD-519 (P4):** fixed except two, accepted and documented.

The fixes were verified by tests and mutation checks, but not re-reviewed.

## 2026-12-27: Slice D2, transactional emails (ADR-0028, migrations 0045 and 0046)

- **Files/modules:** `modules/api-v1/transactional.ts` (new), `jobs/wake.ts` (new),
  `jobs/delivery.ts`, `delivery/tracking.ts`, `modules/campaigns/{routes,check}.ts`,
  `modules/designs/*`, `modules/email/routes.ts`, the OpenAPI document, shared campaign and
  integration schemas, the campaign pages, the builder's merge tags and preview.
- **Intended behaviour:** a campaign kind sent by an organisation's app to one address at a time
  through API v1, with per-request data, an idempotency key and a status route.
- **Reviewer type:** author self-review, then an independent review agent (read-only).

### Checks executed (final state)

| Command                              | Result                                                   |
| ------------------------------------ | -------------------------------------------------------- |
| `npm run check`                      | Pass: shared 130, email 36, API 849 (2 skipped), web 277 |
| `npx prettier --check .`             | Pass                                                     |
| `npm run docs:build`                 | Pass                                                     |
| Drift check (`drizzle-kit generate`) | No schema changes                                        |
| Migrations on a fresh database       | Pass, trigger present                                    |
| `npm run e2e`                        | Pass: 60 passed, 6 skipped                               |
| Mutation checks                      | 17 of 17, then 13 of 13 for the review fixes             |

### Self-review

- Sending checks run in order: the email, a repeated key, live, declared fields, the month's
  emails, the contact. Delivery skips only the subscription check for this kind; suppression,
  bounces and complaints still apply; data is cleared on every settled outcome.
- Two first-pass gaps found by mutation checks were fixed: a test email with an unsubscribe link
  hid the unsubscribe rule, and a deduplicated job hid delivery queued while paused.

### Independent review

Changes required: six P2s and nine P3s, recorded as AUD-500 to AUD-507. No P1: the reviewer found
tenant isolation, scope checks, escaping of data values and header safety sound, and no conflict
target relying on the old index.

- **AUD-500 to AUD-505 (P2), fixed:** link numbers kept across versions; a render failure pauses;
  no deadlock between concurrent requests; requests wake delivery; no change during automatic
  pauses; data cleared with its contact and bursts refused at the month's limit.
- **AUD-506, AUD-507 (P3):** fixed, one accepted (figures recomputed over all messages,
  documented).

The fixes were verified by tests and mutation checks, but not re-reviewed.

## 2026-12-27: Slice D1, A/B tests (ADR-0027, migrations 0043 and 0044)

### Self-review

- **State machine:** held recipients are never claimed until a winner is recorded; a campaign
  completes only when nobody is pending, sending or held; the decision and a person's choice both
  re-read the campaign under its row lock, so only one wins.
- **Mutation checks, caught (12 of 13):** see TESTING_STRATEGY; the permission swap is
  equivalent under today's roles.

### Independent review

Changes required: two P2s, three P3s and several P4s, recorded as AUD-494 to AUD-499. No P1. The
reviewer checked the stately job policy with a job hours ahead, the sweep, pause, resume, cancel,
plan-limit pauses, stale claims and every other place that counts recipient statuses, and found
them sound.

- **AUD-494 (P2), fixed:** the wait now starts once the sample has gone.
- **AUD-495 (P2), fixed:** no bulk release; delivery claims held recipients in batches.
- **AUD-496, AUD-497 (P3), fixed:** sample chosen in the freeze; results kept when decided.
- **AUD-498 (P3), fixed:** tests for each claim.
- **AUD-499 (P4):** fixed, one accepted (the migration's table scan, documented).
- **Mutation checks of the fixes:** 9 of 10 caught; the one not caught is reachable only when a
  person chooses during a run.

The fixes were verified by tests and mutation checks, but not re-reviewed.

## 2027-01-02: Test emails from the builder (migrations 0057 and 0058)

### Independent review

Changes required: one P2 and three P4s, recorded as AUD-614 to AUD-617. The reviewer probed
recipients, permissions, tenant isolation, concurrent requests, changes made during the render and
merge tags in the subject, and found them sound.

- **AUD-614 (P2), fixed:** usage is counted from a record that outlives what was tested. The
  campaign route had the same gap before this change.
- **AUD-615 and AUD-616 (P4), fixed; AUD-617 (P4), partly fixed** (a result that arrives while the
  dialog is closed is not shown on reopening). The menu item's guard during a restore has no test of its own.
- **Test gaps, closed:** concurrent requests across both routes, a design deleted or a role changed
  during the render, and merge tags in a design's name.

### Re-review of the fixes

Approved with follow-ups, by the same reviewer: repeated create, test and delete through both routes,
with the purge running, stopped at 30. Left open: the rest of AUD-617. Accepted: tests sent through
the previous release while an update or rollback is in progress are not counted (at most one extra
hour's allowance).
