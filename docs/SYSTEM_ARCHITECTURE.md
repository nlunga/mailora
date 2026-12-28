# System Architecture

Decisions and their rationale are recorded as ADRs in [`adr/`](adr/).

## Runtime topology (target single-VPS deployment)

```mermaid
flowchart LR
  B[Browser] -->|HTTPS| N[Nginx]
  N -->|static files| S[(web/dist)]
  N -->|/api/*, /f/*| A[API process<br/>Fastify]
  V[Visitor on a customer's website] -->|embed script, form posts<br/>CORS, no cookies| N
  A --> P[(PostgreSQL)]
  W[Worker process<br/>pg-boss, ADR-0002] --> P
  W -.->|send| E[Email provider<br/>SMTP relay or SES]
  E -.->|webhooks| N
```

Implemented today: browser → API → PostgreSQL, and the worker (`apps/api/src/worker.ts`) consuming
pg-boss queues in PostgreSQL and sending campaign email through one delivery provider (SMTP relay
or Amazon SES, ADR-0010). SES reports bounces, complaints and deliveries to the API through SNS
(`POST /api/webhooks/ses`). Production runs under Docker Compose behind Nginx (`deploy/`,
[deployment guide](deployment/README.md)); the full picture is in
[Technical: Architecture](technical/architecture.md).

### Background jobs

| Queue                         | Trigger                                                                                                                                                               | Handler                                                                                                                                                                                             | Policy                                                                                      |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `maintenance.session-cleanup` | cron `17 * * * *`                                                                                                                                                     | `jobs/session-cleanup.ts`: deletes expired sessions in 5,000-row batches (max 100 per run)                                                                                                          | 3 retries with backoff, 10 min expiry                                                       |
| `maintenance.audience-counts` | cron `* * * * *`                                                                                                                                                      | `jobs/audience-counts.ts`: folds `audience_count_changes` into `audience_counts` in batches of 100,000 (max 20 per run; ADR-0021)                                                                   | no retry (the next minute folds), singleton, 10 min expiry                                  |
| `maintenance.storage-cleanup` | cron `* * * * *`                                                                                                                                                      | `jobs/storage-cleanup.ts`: deletes the files of deleted images queued in `storage_deletions` (leased batches of 200, up to 10 per run; failures back off up to a day, then stop after 20; ADR-0022) | no retry (the queue table retries), singleton, 10 min expiry                                |
| `maintenance.storage-sweep`   | cron `41 3 * * *`                                                                                                                                                     | `jobs/storage-cleanup.ts`: lists stored files over a day old and queues those no image row has (`app_storage_orphans_queue`); removes stale temporary files (ADR-0022)                              | no retry, singleton, 30 min expiry                                                          |
| `campaigns.dispatch`          | `startAfter` at the scheduled time, enqueued in the scheduling transaction                                                                                            | `jobs/campaigns.ts`: re-checks the campaign, freezes recipients, marks it queued or failed (ADR-0009)                                                                                               | concurrency 1                                                                               |
| `campaigns.test-email`        | test send request                                                                                                                                                     | `jobs/campaigns.ts`: personalises and sends stored test renders to members, then clears them                                                                                                        | concurrency 1                                                                               |
| `campaigns.deliver`           | enqueued with the campaign's queueing (and on resume); re-enqueued by itself after each ~30 s slice, and by the hourly sweep for any campaign still queued or sending | `jobs/delivery.ts`: renders once, claims batches (`SKIP LOCKED`), re-checks consent, sends at `DELIVERY_RATE_PER_SECOND`, records outcomes, pauses on provider trouble, completes (ADR-0010)        | `stately` (one waiting + one running per campaign), concurrency 1, 5 retries, 15 min expiry |

| `domains.check` | adding a domain, "Check now", and the hourly sweep (`app_sending_domains_due`) | `jobs/domains.ts`: DKIM/SPF/DMARC lookups (5 s timeout), then the provider registration once DKIM is verified (SES identity with the domain's own key); a failed lookup keeps the last status (ADR-0011) | `stately` (one per domain), concurrency 2, 2 retries, 5 min expiry |
| `domains.remove` | deleting a domain | removes the SES identity, only if Mailora created it with that selector | concurrency 1, 5 retries with backoff |
| `analytics.rollup` | cron `*/5 * * * *` | `jobs/analytics.ts`: recomputes `campaign_stats` for dirty and active campaigns, then each affected organisation's `org_daily_stats` from 7 days back; each organisation's marks are taken inside the refreshing transaction, so a failure keeps them (ADR-0012) | `singleton`, concurrency 1, 1 retry, 10 min expiry |
| `automations.tick` | cron every minute, plus a nudge every `AUTOMATION_POLL_SECONDS` (10 s) | `jobs/automations.ts`: due runs of active automations (`app_due_automation_runs`, 200 at a time, at most 25 per organisation, organisations interleaved), claimed with `SKIP LOCKED`, `AUTOMATION_CONCURRENCY` (2) at once; each step commits on its own; webhooks run outside the transaction under a 60 s lease; stops after 45 s (ADR-0013) | `stately` with one singleton key (never two ticks), concurrency 1 |
| `automations.sweep` | cron every minute | each automation in its own transaction, a failure logged and skipped; date triggers (once a day per automation, UTC, 5,000 at a time) and campaign-activity triggers (from a watermark up to one minute ago) | `singleton`, concurrency 1 |
| `webhooks.tick` | cron every minute, plus a nudge every `AUTOMATION_POLL_SECONDS` (10 s) | `jobs/webhooks.ts`: due deliveries (`app_due_webhook_deliveries`), each claimed with a 60 s lease and its attempt counted, signed and sent outside the transaction by the automation webhook sender (SSRF guard, pinned address, no redirects, 5 s), then recorded: success, a retry after 1 m, 5 m, 30 m, 2 h, 6 h or 24 h, or failure (7 attempts, or at once when the address can never work); 50 failures in a row turn the endpoint off; stops after 45 s (ADR-0015) | `stately` with one singleton key, concurrency 1 |
| `billing.event` | queued in the transaction that stores a Paystack webhook | `jobs/billing.ts`: re-reads the subscription or transaction from Paystack and applies it (renewal and invoice, failed payment with a 7-day grace, cancellation); an event matching no organisation yet is deferred for the tick; the last failed retry is logged as an error (ADR-0016) | retry limit 10 |
| `billing.tick` | cron every 5 minutes | `jobs/billing.ts`: retries deferred provider events (gives up after a day, loudly), syncs subscriptions past their period end (48 h renewal leeway) or grace or without a provider code yet (oldest-synced first), swaps scheduled downgrades, expires checkouts unpaid for 48 h, resumes campaigns paused for the monthly email limit when there is room, emails usage warnings (`app_take_usage_notices`) and purges webhook events older than 90 days | `stately`, concurrency 1 |
| `platform.monitor` | cron `*/5 * * * *` | `jobs/platform.ts`: collects a resource snapshot, purges old platform rows, and emails administrators about warnings not sent in the last 6 hours (`email.platform`, kind `platform-alert`) | singleton |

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

Campaigns (`modules/campaigns`, ADR-0009) own a design of kind `campaign`, edited by the same
builder while the campaign is a draft. `check.ts` runs the pre-send checks, `recipients.ts` builds
the recipient query (segment SQL plus suppression and exclusions) used for counts and for the
one-time freeze, and scheduling enqueues the dispatch job inside its transaction
(`jobs/tx-executor.ts`). The worker then delivers the queued campaign (`jobs/delivery.ts`, see
[Delivery infrastructure](technical/delivery.md)).

Forms (`modules/forms`, ADR-0014) have two route plugins. `routes.ts` is the team's API under
`/api/forms`. `public-routes.ts` serves visitors with no session: the definition and submit
endpoints under `/api/f/` (CORS for any origin, without credentials) for the embed script
(`apps/api/public/form-embed.js`), and API-rendered HTML under `/f/` (`pages.ts`: hosted page,
thank-you and double opt-in confirmation pages, no JavaScript, a CSP per page). A public id is
resolved to its organisation by a `SECURITY DEFINER` function, then `submit.ts` runs in that
tenant's transaction: contact, tags, subscription, consent history, stats, and the confirmation
email job (`email.platform`, kind `form-confirmation`) enqueued in the same transaction.

Billing (`modules/billing`, ADR-0016) has three layers. `entitlements.ts` is the only place a
limit is read: it resolves the organisation's effective plan (active until period end plus 48 h,
non-renewing until period end, past due through a 7-day grace, otherwise Free), counts usage with a
bounded count, and refuses with 402 `PLAN_LIMIT` under a per-organisation advisory lock; contacts,
imports, forms, invitations, audiences, automations, integrations, campaign checks, dispatch and
delivery all call it. `service.ts` holds the payment flows and calls the provider (`provider.ts`:
Paystack, or a fake in development and tests) outside database transactions. Webhooks are stored
once and processed by the `billing.event` job, which re-reads the provider rather than trusting
the body.

The super-admin portal (ADR-0017) is `/admin` in the same web app and `/api/admin/*` in the same
API. `modules/admin/session.ts` checks the admin cookie through `app_admin_session_touch` and that
it belongs to the request's own ordinary session; every route then calls one `app_admin_*`
definer function with the token, so the database, not the route, decides what an administrator
may do. `runAdminSql` wraps each call in a transaction that sets `mailora.admin_session`,
`mailora.client_ip` and `mailora.admin_activity`, which the session check and the audit rows
read. Codes are checked in the database (`app_admin_session_open`); the API never sees a
TOTP secret. `modules/billing` serves the public
`GET /api/plans` for the home page. Nginx serves the help pages at `/docs/`, static files built from the
customer-facing part of `docs/`. `modules/platform` serves `GET /api/platform/status` and the maintenance gate, reading
`platform_settings` through a 10-second cache. `modules/admin/monitoring.ts` builds the resource
snapshot for the monitoring page and the `platform.monitor` job; the worker writes a heartbeat
every 30 seconds, and `GET /api/health/worker` reports it to external uptime monitors.

The public API (`modules/api-v1`, ADR-0015) is one encapsulated plugin under `/api/v1`. Its
`onRequest` hook takes a Bearer key (sessions are refused there and the origin check does not
apply), counts bad keys per IP, resolves the key's hash through `app_api_key_by_hash`, and applies
the per-key limit with `RateLimit-*` headers. `inApiScope` checks the route's scope and opens the
tenant transaction; contact routes share `modules/contacts/operations.ts` with the web app, so
consent, the resubscribe refusal, suppression and history (source `api`) are the same rules.
`onSend` writes the request log (route pattern, status, error code, duration). The OpenAPI
document at `/api/v1/openapi.json` is generated from `openapi.ts`, and a test checks it names every
registered route. Keys are managed under `/api/integrations/api-keys` (session, `integrations:*`).

Outbound webhooks (`modules/webhooks`) are an outbox: `emit.ts` inserts one delivery per
subscribed endpoint in the transaction that made the change (contacts through
`recordContactEvents`, forms, campaigns, commerce events); imports emit nothing. The worker's
`webhooks.tick` sends them; the API never calls customer URLs itself, so "Send test" queues a
`ping`.

### Request lifecycle (organisation-scoped endpoint)

1. `onRequest` origin check rejects cross-origin state-changing requests (`lib/csrf.ts`), except on paths that never read the session cookie: unsubscribe links, provider webhooks, and public forms (`/api/f/`, `/f/`).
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
| Large media                                | Images already support any S3-compatible bucket (`IMAGE_STORAGE=s3`, ADR-0022).                   |
