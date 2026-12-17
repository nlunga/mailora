# Project Status

_Last updated: 2026-12-17_

|                               |                                                                                                 |
| ----------------------------- | ----------------------------------------------------------------------------------------------- |
| Canonical repository          | `https://github.com/nlunga/mailora.git` (remote had no commits)                                 |
| Local checkout                | `/Users/innocent/Development/ReactJS/mailora`, Git initialised in place                         |
| Branch / last verified commit | `main` / **no commits yet**; all work is uncommitted (committing awaits owner approval)         |
| Current phase                 | Slices 1–4 delivered (baseline, foundation, identity + tenancy core, job runner). Next: slice 5 |

## Implemented and verified

- Registration (user + first organisation as owner), login, logout, `/me`.
- Server-side sessions: hashed tokens, rotation on login and registration, 14-day idle and 30-day absolute expiry.
- Organisation create, list and switch; team members list.
- RBAC model (7 roles × 24 permissions) with server-side enforcement helper.
- Tenant isolation: explicit scoping + forced PostgreSQL RLS + restricted DB role + production startup guard.
- CSRF origin check, per-IP and per-account login throttling, safe trusted-proxy configuration, audit log.
- Web: design tokens and UI primitives, sign-in/registration, responsive app shell with organisation switcher, overview, team, new-organisation pages.
- Background jobs: pg-boss schema installed by migration; worker process (`npm run dev:worker`, `node apps/api/dist/worker.js`) running as the restricted DB role; hourly expired-session purge.
- Tooling: npm workspaces, ESLint, Prettier, Vitest, Playwright (desktop + mobile), CI workflow.

## Partially implemented

- Audit logging: written for auth and organisation events; no viewer UI.
- CI: workflow written; **not yet executed on GitHub**.

## Outstanding (see roadmap)

Everything else in the brief: platform email (verification, reset, invitations),
MFA, contacts/audiences/imports, segments, email builder and renderer, templates, brand kits,
campaigns, delivery providers and webhooks, deliverability, analytics/dashboard, automations,
forms, public API, billing, super-admin portal, resource monitoring, HTML docs site, user manual,
deployment guides and verification.

## Known defects / open findings

AUD-002, AUD-011, AUD-022 (P3); AUD-012, AUD-023 (P4). Accepted: AUD-001, AUD-004, AUD-024.
No open P0–P2. Details: [`audits/CODEBASE_AUDIT.md`](audits/CODEBASE_AUDIT.md).

## Quality gates (last run 2026-12-17)

`npm run check` passed (format, lint, typecheck, 107 tests, build). `npm run e2e` passed: 5 runs,
1 skip by design. `npm audit --omit=dev`: 0 vulnerabilities. Known baseline: 4 moderate
dev-only advisories (AUD-001); local Node 22.12 is below ESLint's stated engine floor, but lint
runs (AUD-002).

## Resource observations

API RSS ~81 MB idle, ~170 MB after Argon2 login bursts (macOS, production build). Web entry chunk
113 KB gzip. Worker ~22–29 MB RSS idle with 3 DB connections. See [`PERFORMANCE_STRATEGY.md`](PERFORMANCE_STRATEGY.md).

## Architectural decisions

ADR-0001 modular monolith/stack · ADR-0002 PostgreSQL job queue (pg-boss, implemented) · ADR-0003 RLS tenant
isolation · ADR-0004 server-side sessions.

## Code reviews

2026-12-17 slices 1–3: self-review + independent review. Approved with follow-ups.
2026-12-17 slice 4: self-review. Approved ([log](CODE_REVIEW_LOG.md)).

## Local environment notes

- Databases `mailora_dev`, `mailora_test`, `mailora_e2e` and roles `mailora_owner`/`mailora_app` were created on the local Homebrew PostgreSQL 18 by `scripts/setup-local-db.sh`.
- `.env` (git-ignored) was created from `.env.example`.
- Docker daemon was not running; Docker is unused so far.
- Playwright Chromium headless shell installed in `~/Library/Caches/ms-playwright`.

## Next specific tasks

1. Slice 5: platform email transport (Mailpit locally via SMTP, provider-adapter interface), queued through pg-boss; then email verification, password reset and invitations with role assignment (`canAssignRole`). Fix AUD-022 (column-level grants on `users.password_hash`) and AUD-004 (uniform registration response) in the same slice. Use an independent review (auth-sensitive).
2. Push to `origin` once approved and confirm CI passes on GitHub.
3. Slice 6: contacts and audiences schema design (RLS policies, keyset pagination).
