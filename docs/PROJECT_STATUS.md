# Project Status

_Last updated: 2026-12-17_

|                               |                                                                                                 |
| ----------------------------- | ----------------------------------------------------------------------------------------------- |
| Canonical repository          | `https://github.com/nlunga/mailora.git`                                                         |
| Local checkout                | `/Users/innocent/Development/ReactJS/mailora`, Git initialised in place                         |
| Branch / last verified commit | `main` / `daaa36d` (slices 1–4, pushed). Slice 5 is **uncommitted**; committing awaits approval |
| Current phase                 | Slices 1–5 delivered (… job runner, platform email + account flows + team management). Next: 6  |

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
- Tooling: npm workspaces, ESLint, Prettier, Vitest, Playwright (desktop + mobile), CI workflow.

## Partially implemented

- Audit logging: written for auth and organisation events; no viewer UI.
- CI: workflow written; **not yet executed on GitHub**.

## Outstanding (see roadmap)

Everything else in the brief: MFA, provider-specific (API) transports for platform email, contacts/audiences/imports, segments, email builder and renderer, templates, brand kits,
campaigns, delivery providers and webhooks, deliverability, analytics/dashboard, automations,
forms, public API, billing, super-admin portal, resource monitoring, HTML docs site, user manual,
deployment guides and verification.

## Known defects / open findings

Open: AUD-002, AUD-011 (P3); AUD-012, AUD-023, AUD-037 (P4). Mitigated: AUD-010, AUD-032.
Accepted: AUD-001, AUD-004 (product decision pending), AUD-024, AUD-039, AUD-040. No open P0–P2. Details: [`audits/CODEBASE_AUDIT.md`](audits/CODEBASE_AUDIT.md).

## Quality gates (last run 2026-12-17)

`npm run check` passed (format, lint, typecheck, 177 tests, build). `npm run e2e` passed: 11 tests,
1 skip by design, three consecutive clean runs. 14 mutation checks all caught. `npm audit --omit=dev`: 0 vulnerabilities. Known baseline: 4 moderate
dev-only advisories (AUD-001); local Node 22.12 is below ESLint's stated engine floor, but lint
runs (AUD-002).

## Resource observations

API RSS ~81 MB idle, ~170 MB after Argon2 login bursts (macOS, production build; measured in slice 3,
not re-measured with the API's new send-only queue client). Web entry chunk 114 KB gzip (slice 5). Worker ~22–29 MB RSS idle with 3 DB connections. See [`PERFORMANCE_STRATEGY.md`](PERFORMANCE_STRATEGY.md).

## Architectural decisions

ADR-0001 modular monolith/stack · ADR-0002 PostgreSQL job queue (pg-boss, implemented) · ADR-0003 RLS tenant
isolation · ADR-0004 server-side sessions.

## Code reviews

2026-12-17 slices 1–3: self-review + independent review. Approved with follow-ups.
2026-12-17 slice 4: self-review. Approved ([log](CODE_REVIEW_LOG.md)).
2026-12-17 slice 5: self-review + independent review. Approved with follow-ups.

## Local environment notes

- Databases `mailora_dev`, `mailora_test`, `mailora_e2e` and roles `mailora_owner`/`mailora_app` were created on the local Homebrew PostgreSQL 18 by `scripts/setup-local-db.sh`.
- `.env` (git-ignored) was created from `.env.example`.
- Docker daemon was not running; Docker is unused so far. MailHog is installed (`mailhog`: SMTP 1025, UI 8025) for local email; tests use an in-process SMTP server instead.
- Playwright Chromium headless shell installed in `~/Library/Caches/ms-playwright`.

## Next specific tasks

1. Owner decisions: approve committing and pushing slice 5; decide AUD-004 (defer sign-in on registration until the email is verified, or keep the current behaviour).
2. Confirm CI passes on GitHub (CI now also starts the worker and the SMTP sink for E2E).
3. Slice 6: contacts and audiences (RLS policies, keyset pagination, and the same pattern applied to the members list, AUD-011).
4. Before production: maintenance path to purge finished invitations (AUD-037); a provider API transport if SMTP is not used.
