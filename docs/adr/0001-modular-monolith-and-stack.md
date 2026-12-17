# ADR-0001: Modular monolith and core technology stack

- **Status:** Accepted
- **Date:** 2026-12-17

## Context

The repository `nlunga/mailora` was empty (no refs on the remote) when work started, so there was
no existing stack to preserve. The product must run on a 2 vCPU / 2 GB RAM VPS at minimum
(brief §2), with every infrastructure component justified against that budget.

## Options considered

| Area             | Options                                     | Notes                                                                                                                                                                                                                                                             |
| ---------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shape            | Microservices · **modular monolith**        | Microservices multiply processes, memory and ops work for no current benefit.                                                                                                                                                                                     |
| Frontend         | Next.js (SSR) · **Vite + React SPA**        | The product is an authenticated app; SSR adds a resident Node process (~150–300 MB) for little gain. A static SPA is served by Nginx with no runtime memory cost. Public pages (forms, landing pages, unsubscribe) will be server-rendered by the API when built. |
| HTTP server      | NestJS · Express · **Fastify**              | Fastify is fast, low-overhead and has first-party plugins for cookies, helmet and rate limiting. NestJS adds DI/decorator weight we do not need.                                                                                                                  |
| ORM / SQL        | Prisma · Kysely · **Drizzle**               | Drizzle is a thin, typed SQL layer with no engine process. It keeps keyset pagination, bulk operations and RLS-friendly raw SQL straightforward. Migrations are plain SQL files.                                                                                  |
| Validation       | **Zod**                                     | One schema shared between API and web (`@mailora/shared`).                                                                                                                                                                                                        |
| Password hashing | bcrypt · **Argon2id** (`@node-rs/argon2`)   | Memory-hard, OWASP-preferred; prebuilt binaries (no node-gyp).                                                                                                                                                                                                    |
| Styling          | **Tailwind CSS v4** with design tokens      | Zero-runtime CSS; tokens in `apps/web/src/styles/index.css`.                                                                                                                                                                                                      |
| Server state     | **TanStack Query**                          | Small, handles caching/invalidation; no global store needed.                                                                                                                                                                                                      |
| Routing          | **React Router 7**                          | Mature, supports lazy route modules. v8 was available but chosen against until its API changes are assessed.                                                                                                                                                      |
| Tests            | **Vitest**, Testing Library, **Playwright** | As recommended by the brief.                                                                                                                                                                                                                                      |
| Package manager  | **npm workspaces**                          | npm 10 is installed; pnpm is not. One lockfile.                                                                                                                                                                                                                   |

## Decision

A modular monolith in an npm-workspaces repository:

- `apps/api`: Fastify API (and, from the contacts phase, a worker entrypoint from the same codebase).
- `apps/web`: Vite + React SPA, built to static files.
- `packages/shared`: RBAC model, Zod schemas and API contracts used by both.

A monorepo is justified because the API and web share validation schemas and the permission model.
The email document model and renderer will be a third shared package, used by both the editor and
the sending worker.

TypeScript is pinned to `~6.0` because `typescript-eslint` 8.x supports `<6.1`. TypeScript 7 is
deferred until the lint toolchain supports it.

## Consequences

- Two runtime Node processes at most (API, worker) plus PostgreSQL. Redis is not introduced yet (see ADR-0002).
- The API's rate-limit store is in-memory, which is correct only for a single API instance. A shared store is required before horizontal API scaling.
- The SPA cannot render public SEO pages; those will be API-rendered HTML.
