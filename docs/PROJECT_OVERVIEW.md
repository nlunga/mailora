# Mailora: Project Overview

Mailora is a multi-tenant email marketing platform: audiences and contacts, a drag-and-drop email
builder, campaigns, automations, deliverability tooling and analytics. It is designed to run
efficiently on a single modest VPS (2 vCPU / 2–4 GB RAM) and to grow without a rewrite.

- **Canonical repository:** https://github.com/nlunga/mailora.git
- **Product brief:** `Mailora_Master_Development_Prompt.md` (repository root)
- **Current state:** see [`PROJECT_STATUS.md`](PROJECT_STATUS.md)

## What exists today

The foundation slice: identity, organisations, role-based access control and database-enforced
tenant isolation, with a web app shell and design system. Everything else in the brief is planned;
see the [roadmap](DEVELOPMENT_ROADMAP.md).

## Repository map

| Path              | Contents                                                                              |
| ----------------- | ------------------------------------------------------------------------------------- |
| `apps/api`        | Fastify API, Drizzle schema, SQL migrations (`drizzle/`), integration tests (`test/`) |
| `apps/web`        | Vite + React SPA, design-system components, feature modules                           |
| `packages/shared` | Permission model, Zod schemas, API response contracts                                 |
| `e2e`             | Playwright end-to-end tests and screenshot capture                                    |
| `scripts`         | Local database setup                                                                  |
| `docs`            | Architecture, ADRs, strategies, audit register, review log, screenshots               |

## Key documents

- [System architecture](SYSTEM_ARCHITECTURE.md) and [ADRs](adr/)
- [Database design](DATABASE_DESIGN.md)
- [Security](SECURITY_STRATEGY.md), [performance](PERFORMANCE_STRATEGY.md), [testing](TESTING_STRATEGY.md), [deployment](DEPLOYMENT_STRATEGY.md)
- [Requirements and status](SOFTWARE_REQUIREMENTS_SPECIFICATION.md)
- [Codebase audit](audits/CODEBASE_AUDIT.md), [code review standards](CODE_REVIEW_STANDARDS.md), [review log](CODE_REVIEW_LOG.md)
