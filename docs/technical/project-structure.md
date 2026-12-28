# Project structure

One repository with npm workspaces. The API and the worker share a codebase; the browser and the
API share validation, permissions and the email document model through `packages/shared`.

```text
mailora/
├── apps/
│   ├── api/                  Fastify API and the worker (one codebase, two entry points)
│   │   ├── src/
│   │   │   ├── server.ts     API entry point
│   │   │   ├── worker.ts     worker entry point
│   │   │   ├── app.ts        builds the Fastify app: plugins, hooks, every route module
│   │   │   ├── config.ts     API settings, validated at start (jobs/config.ts for the worker)
│   │   │   ├── modules/      one folder per area: routes.ts (HTTP) and service code
│   │   │   ├── jobs/         worker handlers, one file per queue family; queue.ts declares queues
│   │   │   ├── delivery/     providers (SMTP, SES), DKIM, DNS checks, SNS, tracking, unsubscribe tokens
│   │   │   ├── db/           Drizzle schema, client, tenant context, migration runner, role check
│   │   │   ├── lib/          CSRF, audit, errors, pagination, secret box, TOTP, log serializers
│   │   │   ├── mail/         platform email (verification, reset, invitations) templates
│   │   │   ├── cli/          admin and Paystack plan commands, run inside the image
│   │   │   └── docs/         generator for the API reference page
│   │   ├── drizzle/          SQL migrations, in order (generated and hand-written)
│   │   ├── public/           the form embed script served to visitors' browsers
│   │   └── test/             integration tests against a real PostgreSQL
│   └── web/                  React app (Vite)
│       └── src/
│           ├── router.tsx    every route, lazily loaded
│           ├── features/     one folder per area (contacts, campaigns, designs/builder, …)
│           ├── components/ui design-system components
│           ├── lib/          API client and helpers
│           └── styles/       design tokens
├── packages/
│   ├── shared/               Zod schemas, API types, permissions, email document model and lint
│   └── email/                server-only renderer: MJML, sanitiser, merge fields, render thread
├── e2e/                      Playwright tests and the screenshot runs for the docs
├── deploy/                   Docker Compose, Nginx, PostgreSQL settings, operations scripts
├── loadtest/                 load and resource test kit
├── scripts/                  local database setup
├── docs/                     this documentation (Markdown, built with VitePress)
├── Dockerfile                app and web images
└── .github/workflows/ci.yml  continuous integration
```

## Conventions

**API modules.** `modules/<area>/routes.ts` handles HTTP only: it parses the input with the shared
schema, calls the service code and shapes the response. Business rules take a database transaction
and have no Fastify types, so the worker and the public API reuse them (for example contact
operations are shared by the web app and API v1, `modules/contacts/operations.ts`).

**Tenant data.** Every read or write of an organisation's data goes through `withTenant`,
`setTenantContext` or `inActiveOrganisation` ([Multi-tenancy](./multi-tenancy.md)). Every change
that matters writes an audit row in the same transaction (`lib/audit.ts`).

**Jobs.** Queues and their policies are declared once in `jobs/queue.ts` and created at worker
start. Job payloads carry ids, never personal data; handlers re-read what they need inside the
tenant scope ([Queues and jobs](./queues.md)).

**Migrations.** Never edited once applied anywhere that matters; a change is a new migration.
Row-level security policies, grants and SQL functions are written by hand in custom migrations
(`npx drizzle-kit generate --custom`). See [Database](./database.md).

**Web app.** Each page is a lazily loaded route. Server data lives in TanStack Query, with keys for
organisation data starting `['organisation', id, …]` so switching organisation discards them.
Components use design tokens only. Permission checks in the UI (`useCan`) only hide controls; the
API enforces them.

**Tests.** Unit tests sit beside the code (`*.test.ts`); API integration tests in
`apps/api/test/` run against a real PostgreSQL as the restricted application role, so row-level
security is exercised. Playwright covers user journeys on desktop and mobile. Strategy:
[Testing strategy](../TESTING_STRATEGY.md).

## Commands

| Command                   | Does                                                    |
| ------------------------- | ------------------------------------------------------- |
| `npm run dev:api`         | API with reload (`tsx watch`)                           |
| `npm run dev:worker`      | Worker with reload                                      |
| `npm run dev:web`         | Web app (Vite) on port 5173                             |
| `npm run db:migrate`      | Apply migrations as the owner role                      |
| `npm run check`           | Format check, lint, types, all tests, build             |
| `npm run e2e`             | Playwright on desktop and mobile                        |
| `npm run e2e:screenshots` | Regenerate the documentation screenshots                |
| `npm run docs:dev`        | This documentation site, with live reload               |
| `npm run help:dev`        | The help edition, behind `/docs/` on the web app        |
| `npm run help:build`      | The help edition the web image serves at `/docs/`       |
| `npm run docs:build`      | The static documentation site in `docs/.vitepress/dist` |

Local setup from scratch is in the repository [README](../../README.md).
