# Mailora

A lightweight, multi-tenant email marketing platform designed to run on a modest VPS.

> **Status:** feature-complete for the first release (slices 1–20: contacts, the email builder,
> templates, campaigns and delivery, deliverability, analytics, automations, forms, the public API,
> billing and the admin portal), now in hardening and deployment (slice 21). Not yet deployed to a
> production server. See [`docs/PROJECT_STATUS.md`](docs/PROJECT_STATUS.md) and the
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
npm run coverage       # V8 coverage per workspace (diagnostic only)
```

Security tests, coverage and the release-readiness review are in [`docs/quality/`](docs/quality/RELEASE_READINESS.md).

## Documentation

The documentation is Markdown in [`docs/`](docs/index.md), also built into a site with search and
diagrams:

- [User manual](docs/user-manual/index.md): every screen, with screenshots.
- [Campaign setup guide](docs/campaign-guide/index.md): from email provider and DNS to monitoring.
- [Technical documentation](docs/technical/index.md): architecture, database, API, security and more.
- [Deployment](docs/deployment/README.md) and [architecture decisions](docs/adr/index.md).

```bash
npm run help:dev       # the part customers see, which the app opens at /docs/
npm run docs:dev       # live preview at http://localhost:5173 (or the next free port)
npm run docs:build     # static site in docs/.vitepress/dist
```

Screenshots in `docs/screenshots/` come from the running app: `npm run e2e:screenshots` captures
them again.

## Deployment

Production runs with Docker Compose on one server: [`docs/deployment/`](docs/deployment/README.md)
(start with the [single VPS guide](docs/deployment/single-vps.md)). To try the production stack on
a workstation with Docker:

```bash
deploy/scripts/local-setup.sh
cd deploy && docker compose --env-file local/compose.env -f compose.yaml -f compose.local.yaml up -d --build
# https://localhost:8443 (certificate from deploy/local/ca.pem), mail at http://localhost:8025
```

On a bare Debian or Ubuntu server, `sudo deploy/scripts/setup.sh staging` (a private machine, such as a
Proxmox VM) or `production` does all of it: [set up a server](docs/deployment/server-setup.md).

## Repository layout

| Path              |                                                             |
| ----------------- | ----------------------------------------------------------- |
| `apps/api`        | API, schema, migrations, integration tests                  |
| `apps/web`        | Web app and design system                                   |
| `packages/shared` | Permissions, validation schemas, API contracts              |
| `e2e`             | End-to-end tests                                            |
| `deploy`          | Docker Compose stack, Nginx, PostgreSQL, operations scripts |
| `docs`            | Architecture, ADRs, strategies, audit and review records    |

## Contributing

Read [`docs/CODE_REVIEW_STANDARDS.md`](docs/CODE_REVIEW_STANDARDS.md). Every tenant-owned table
needs RLS policies, and every change needs tests and a review-log entry.
