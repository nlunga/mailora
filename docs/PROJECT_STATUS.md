# Project Status

_Last updated: 2026-12-18_

|                               |                                                                                                 |
| ----------------------------- | ----------------------------------------------------------------------------------------------- |
| Canonical repository          | `https://github.com/nlunga/mailora.git`                                                         |
| Local checkout                | `/Users/innocent/Development/ReactJS/mailora`, Git initialised in place                         |
| Branch / last verified commit | `main` / `ce75324` (slices 1–7, pushed). Slice 8 is **uncommitted**; committing awaits approval |
| Current phase                 | Slices 1–8 delivered (… CSV import/export, segments). Next: 9 (email document model + renderer) |

## Implemented and verified

- Registration (user + first organisation as owner), login, logout, `/me`.
- Server-side sessions: hashed tokens, rotation on login and registration, 14-day idle and 30-day absolute expiry.
- Organisation create, list and switch; team members list.
- RBAC model (7 roles × 24 permissions) with server-side enforcement helper.
- Tenant isolation: explicit scoping + forced PostgreSQL RLS + restricted DB role + production startup guard.
- CSRF origin check, per-IP and per-account login throttling, safe trusted-proxy configuration, audit log.
- Web: design tokens and UI primitives, sign-in/registration, responsive app shell with organisation switcher, overview, team, new-organisation pages.
- Background jobs: pg-boss schema installed by migration; worker process (`npm run dev:worker`, `node apps/api/dist/worker.js`) running as the restricted DB role; hourly purge of expired sessions and used/expired one-time tokens.
- Platform email (slice 5): SMTP transport (MailHog/Mailpit locally; any SMTP provider in production, TLS required), queued through pg-boss with id-only payloads; HTML + text templates.
- Email verification (banner + resend), password reset (signs out everywhere; change notice), invitations (email link, role assignment via `canAssignRole`, resend/revoke, accept signed in or with a new account), member role changes, removal and leaving with a last-owner guarantee.
- Password hashes no longer readable by the app role (AUD-022); the startup check refuses production if that drifts.
- Contacts and audiences (slice 6): audiences with counts by subscriber state; contacts with typed custom fields, tags, per-audience subscription status and address suppression; append-only history including consent; keyset-paged list with search and filters; bulk actions (up to 500); consent attestation for manual subscribes; unsubscribes permanent for team actions; hashed per-organisation suppression list that survives deletion. Members list paginated (AUD-011).
- CSV import and export (slice 7):
  - Import: streamed upload (comma, semicolon, tab or pipe; size, row, column and cell limits) into RLS-protected staging; column mapping with suggested targets and a preview checked by the shared validator; background import in batches of 500 that can resume after a failure or be cancelled; duplicate and invalid rows reported in a downloadable problem CSV.
  - Import rules: existing memberships are never changed, listed addresses come back suppressed, and subscribed imports need consent attestation.
  - Retention: raw rows are cleared on import and purged after 7 days; stalled imports are failed hourly.
  - Export: streamed CSV of the filtered contact list, with formula neutralising, audited.
- Segments (slice 8): saved filters (groups of conditions on email, names, email status, audience and status, tags, date added and custom fields), compiled to parameterised SQL at each use (ADR-0005); builder with a live count and sample; the Contacts list and export filter by segment; segments naming deleted audiences, tags or fields are refused, never widened.
- Tooling: npm workspaces, ESLint, Prettier, Vitest, Playwright (desktop + mobile), CI workflow.

## Partially implemented

- Audit logging: written for auth and organisation events; no viewer UI.
- CI: workflow written; **not yet executed on GitHub**.

## Outstanding (see roadmap)

Everything else in the brief: MFA, provider-specific (API) transports for platform email, background (asynchronous) exports, email builder and renderer, templates, brand kits,
campaigns, delivery providers and webhooks, deliverability, analytics/dashboard, automations,
forms, public API, billing, super-admin portal, resource monitoring, HTML docs site, user manual,
deployment guides and verification.

## Known defects / open findings

Open: AUD-002, AUD-058 (P3); AUD-012, AUD-023, AUD-037, AUD-055 (P4). Mitigated: AUD-010, AUD-032.
Accepted: AUD-001, AUD-004 (product decision pending), AUD-024, AUD-039, AUD-040, AUD-054, AUD-067, AUD-068, AUD-070, AUD-072, AUD-076. No open P0–P2. Details: [`audits/CODEBASE_AUDIT.md`](audits/CODEBASE_AUDIT.md).

## Quality gates (last run 2026-12-18)

`npm run check` passed (format, lint, typecheck, 334 tests, build). `npm run e2e` passed: 17 tests,
1 skip by design. Slice 6: 17 mutation checks, 16 caught (the survivor is covered by a second layer). Slice 7: 24 mutation checks, all caught. Slice 8: 18 mutation checks, all caught. `npm audit --omit=dev`: 0 vulnerabilities. Known baseline: 4 moderate
dev-only advisories (AUD-001); local Node 22.12 is below ESLint's stated engine floor, but lint
runs (AUD-002).

## Resource observations

API RSS ~81 MB idle, ~170 MB after Argon2 login bursts (macOS, production build; measured in slice 3,
not re-measured with the API's new send-only queue client). Web entry chunk 115 KB gzip; contacts pages load on demand at 2–3.5 KB gzip each (slice 6). Contact search speed on large lists is unmeasured (AUD-058). Slice 7, measured on the dev servers on this Mac (not the target host): 100,000-row import, upload 4.5 s + 20.7 s background, worker peak about 97 MB; export of 132,500 contacts 4.6–7.4 s, API peak about 108 MB. Slice 8: segment count + sample over 232,500 contacts 54–168 ms. Worker ~22–29 MB RSS idle with 3 DB connections. See [`PERFORMANCE_STRATEGY.md`](PERFORMANCE_STRATEGY.md).

## Architectural decisions

ADR-0001 modular monolith/stack · ADR-0002 PostgreSQL job queue (pg-boss, implemented) · ADR-0003 RLS tenant
isolation · ADR-0004 server-side sessions.

## Code reviews

2026-12-17 slices 1–3: self-review + independent review. Approved with follow-ups.
2026-12-17 slice 4: self-review. Approved ([log](CODE_REVIEW_LOG.md)).
2026-12-17 slice 5: self-review + independent review. Approved with follow-ups.
2026-12-17 slice 6: self-review + independent review. Approved with follow-ups.
2026-12-18 slice 7: self-review + independent review. Approved with follow-ups.
2026-12-18 slice 8: self-review + independent review. Approved with follow-ups.

## Local environment notes

- Databases `mailora_dev`, `mailora_test`, `mailora_e2e` and roles `mailora_owner`/`mailora_app` were created on the local Homebrew PostgreSQL 18 by `scripts/setup-local-db.sh`.
- `.env` (git-ignored) was created from `.env.example`.
- Docker daemon was not running; Docker is unused so far. MailHog is installed (`mailhog`: SMTP 1025, UI 8025) for local email; tests use an in-process SMTP server instead.
- Playwright Chromium headless shell installed in `~/Library/Caches/ms-playwright`.

## Next specific tasks

1. Owner decisions: approve committing and pushing slice 8; decide AUD-004 (defer sign-in on registration until the email is verified, or keep the current behaviour).
2. Confirm CI passes on GitHub.
3. Slice 9: email document model + MJML renderer package. Campaigns (slice 12) must freeze segment recipients at send time.
4. Deployment phase: Nginx `client_max_body_size` ≥ `IMPORT_MAX_BYTES`; measure import/export on the target host.
