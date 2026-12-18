# System Architecture

Decisions and their rationale are recorded as ADRs in [`adr/`](adr/).

## Runtime topology (target single-VPS deployment)

```mermaid
flowchart LR
  B[Browser] -->|HTTPS| N[Nginx]
  N -->|static files| S[(web/dist)]
  N -->|/api/*| A[API process<br/>Fastify]
  A --> P[(PostgreSQL)]
  W[Worker process<br/>pg-boss, ADR-0002] --> P
  W -.->|send| E[Email provider<br/>planned]
  E -.->|webhooks| N
```

Implemented today: browser → API → PostgreSQL, and the worker (`apps/api/src/worker.ts`) consuming
pg-boss queues in PostgreSQL. Email provider integration and production Nginx/Docker configuration
are planned (see roadmap).

### Background jobs

| Queue                         | Trigger           | Handler                                                                                    | Policy                                |
| ----------------------------- | ----------------- | ------------------------------------------------------------------------------------------ | ------------------------------------- |
| `maintenance.session-cleanup` | cron `17 * * * *` | `jobs/session-cleanup.ts`: deletes expired sessions in 5,000-row batches (max 100 per run) | 3 retries with backoff, 10 min expiry |

Queues and their policies are declared once in `jobs/queue.ts` and created or updated idempotently at
worker start.

## Code structure

```mermaid
flowchart TB
  subgraph shared["packages/shared"]
    perm[permissions.ts: roles → permissions]
    schemas[schemas/: Zod input schemas]
    types[api-types.ts: response contracts]
    emaildoc[email/: document model, merge tags, lint]
  end
  subgraph emailpkg["packages/email (server only)"]
    pool[pool.ts: worker pool + cache] --> worker[render-worker.ts]
    worker --> render[render.ts: MJML compile, sanitise, plain text]
  end
  subgraph api["apps/api"]
    routes[modules/*/routes.ts] --> scope[lib/organisation-scope.ts]
    routes --> svc[modules/*/service.ts]
    scope --> tenant[db/tenant.ts: withTenant / setTenantContext]
    svc --> tenant
    tenant --> drizzle[Drizzle + pg Pool]
  end
  subgraph web["apps/web"]
    router[router.tsx: lazy routes] --> features[features/*]
    features --> ui[components/ui: design system]
    features --> client[lib/api.ts]
  end
  api --> shared
  api --> emailpkg
  emailpkg --> shared
  web --> shared
```

Email rendering is CPU-bound, so the API never renders on its event loop. A single worker thread is
started on first use, renders one email at a time, and exits after 5 minutes idle (ADR-0006).

The email builder (`apps/web/src/features/designs/builder`, ADR-0007) is a full-screen lazy route
outside the app shell. A pure model (`model.ts`, `drop.ts`) edits the shared document; React
components render the canvas, library and inspector; `use-autosave.ts` saves to
`PUT /api/designs/:id` with a revision check; the preview asks `POST /api/email/preview` for the
real rendering and shows it in a sandboxed iframe.

Templates, version history, saved sections and brand kits (ADR-0008) build on the same pieces.
Templates are designs of kind `template` edited by the same builder; built-in templates live in
`apps/api/src/modules/templates/library.ts`. Thumbnails reuse the canvas, read-only and scaled.
Saved sections (`modules/sections`) are copied into designs with a version link. Snapshots
(`designs/versions.ts`) are taken while saving, and brand kits (`modules/brand`) are applied by
the shared pure `applyBrandKit` and checked by `brandIssues`.

### Request lifecycle (organisation-scoped endpoint)

1. `onRequest` origin check rejects cross-origin state-changing requests (`lib/csrf.ts`).
2. The route calls `requireAuth`, which hashes the cookie token and loads session + user (`modules/auth/sessions.ts`).
3. `inActiveOrganisation(db, auth, permission, fn)` opens a transaction, sets the RLS context, re-reads the caller's membership and organisation status, checks the permission, then runs `fn` in that same transaction.
4. Errors become `{ error: { code, message, fieldErrors? } }`. Unexpected errors are logged and returned as a generic 500.

### Module conventions (API)

- `modules/<name>/routes.ts`: HTTP only (parse input, call service, shape output).
- `modules/<name>/service.ts`: business logic taking a `Transaction`; no Fastify types.
- All tenant-table access goes through `withTenant`, `setTenantContext` or `inActiveOrganisation`.
- Every state change that matters is audited in the same transaction (`lib/audit.ts`).

### Frontend conventions

- Each page is a lazily loaded route module (`router.tsx`).
- Server state lives in TanStack Query. Organisation-scoped query keys start with `['organisation', id, …]`, and all non-session queries are discarded when the user or active organisation changes.
- Components use design tokens only (`styles/index.css`, `components/ui/*`).
- Permission checks in the UI (`useCan`) only hide controls; the API enforces.

## Scaling path

| Trigger                                    | Step                                                                                              |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| Queue backlog or sending throughput limits | Add worker processes (same codebase); later evaluate Redis/BullMQ (ADR-0002).                     |
| DB CPU/IO contention with app              | Move PostgreSQL to its own host; add PgBouncer when connections exceed ~80% of `max_connections`. |
| >1 API instance                            | Move the rate-limit store to PostgreSQL/Redis; sessions already live in PostgreSQL.               |
| Large media                                | Images to S3-compatible object storage (planned with the image library).                          |
