# Mailora

A lightweight, multi-tenant email marketing platform designed to run on a modest VPS.

> **Status:** early development. Identity, organisations, role-based access, database-enforced
> tenant isolation, email verification, password reset and team invitations are implemented and
> tested. Campaigns, the email builder and campaign sending are not yet built. See [`docs/PROJECT_STATUS.md`](docs/PROJECT_STATUS.md) and the
> [roadmap](docs/DEVELOPMENT_ROADMAP.md).

## Stack

Fastify · Drizzle ORM · PostgreSQL (row-level security) · React 19 + Vite · Tailwind CSS v4 ·
TanStack Query · Zod · Vitest · Playwright. Rationale: [ADR-0001](docs/adr/0001-modular-monolith-and-stack.md).

## Prerequisites

- Node.js ≥ 22.13 (see `.nvmrc`) and npm 10
- PostgreSQL 16+ running locally, with a superuser your shell can reach via `psql`

## Getting started

```bash
npm ci
scripts/setup-local-db.sh mailora_dev mailora_test mailora_e2e  # roles + databases (idempotent)
cp .env.example .env
npm run db:migrate
npm run dev:api        # http://127.0.0.1:3000
npm run dev:web        # http://localhost:5173 (proxies /api to the API)
npm run dev:worker     # background jobs: platform email, cleanup
mailhog                # local SMTP catcher (or Mailpit): SMTP :1025, inbox at http://localhost:8025
```

Open http://localhost:5173 and create an account. Verification, password-reset and invitation
emails appear in the MailHog/Mailpit inbox; nothing is sent to real addresses. Without a catcher,
set `MAIL_TRANSPORT=log` in `.env` and the worker prints each message instead.

## Quality checks

```bash
npm run check          # format, lint, typecheck, unit + integration + component tests, build
npm run e2e            # Playwright, desktop + mobile (first run: npx playwright install chromium)
npm run e2e:screenshots
```

## Repository layout

| Path              |                                                          |
| ----------------- | -------------------------------------------------------- |
| `apps/api`        | API, schema, migrations, integration tests               |
| `apps/web`        | Web app and design system                                |
| `packages/shared` | Permissions, validation schemas, API contracts           |
| `e2e`             | End-to-end tests                                         |
| `docs`            | Architecture, ADRs, strategies, audit and review records |

## Contributing

Read [`docs/CODE_REVIEW_STANDARDS.md`](docs/CODE_REVIEW_STANDARDS.md). Every tenant-owned table
needs RLS policies, and every change needs tests and a review-log entry.
