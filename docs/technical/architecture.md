# Architecture

Mailora is a **modular monolith**: one TypeScript codebase that runs as two processes, an API and
a worker, over one PostgreSQL database ([ADR-0001](../adr/0001-modular-monolith-and-stack.md)). It
is built to run on a single 2 vCPU / 2 GB server and to grow by moving parts to their own hosts,
without Redis, a message broker or Kubernetes until much later.

## Processes

```mermaid
flowchart LR
  B[Browser<br/>React app] -->|HTTPS| N[Nginx<br/>TLS, static files,<br/>rate limits]
  V[Visitor on a customer's<br/>website] -->|form embed, posts<br/>no cookies| N
  R[Recipient's mail app] -->|opens, clicks,<br/>unsubscribe| N
  I[Integration] -->|Bearer API key| N
  N -->|/api/*, /f/*| A[API<br/>Fastify]
  A --> P[(PostgreSQL<br/>data + job queues)]
  W[Worker<br/>pg-boss handlers] --> P
  W -->|SMTP or SES API| E[Email provider]
  W -->|signed HTTPS| H[Customer webhook<br/>endpoints]
  E -->|bounces, complaints<br/>via SNS| N
  Y[Paystack] -->|payment webhooks| N
  A -.->|render thread| A
  W -.->|render thread| W
```

| Process    | Entry point              | Does                                                                                                                 |
| ---------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| Nginx      | `deploy/nginx/`          | TLS, HTTP/2, the built web app, security headers, per-session and per-address rate limits, proxies `/api/` and `/f/` |
| API        | `apps/api/src/server.ts` | Every HTTP request: the web app, the super-admin portal, the public API, forms, tracking and provider webhooks       |
| Worker     | `apps/api/src/worker.ts` | All background work: imports, sending, automations, webhooks, analytics roll-ups, billing, monitoring                |
| PostgreSQL | `deploy/postgres/`       | All data, sessions, rate-limit counters for forms, and the job queues (pg-boss, schema `pgboss`)                     |

The API never sends a campaign or calls a customer's URL itself: it records the intent in the same
transaction as the change (a job, an outbox row), and the worker acts on it. A rolled-back change
therefore never sends anything, and a committed one is never lost.

Email rendering is CPU-bound, so neither process renders on its event loop: each starts one
render thread on first use ([Rendering pipeline](./rendering.md)).

## A request through the API

```mermaid
sequenceDiagram
  participant B as Browser
  participant N as Nginx
  participant A as API (Fastify)
  participant P as PostgreSQL
  B->>N: PATCH /api/campaigns/:id (cookie, Origin)
  N->>A: proxied, X-Forwarded-For set
  A->>A: origin check (CSRF), rate limit
  A->>P: session by SHA-256 of the cookie token
  A->>P: BEGIN, then set app.org_id and app.user_id (transaction-local)
  A->>P: re-read membership, role and organisation status
  A->>A: permission check (campaigns:write)
  A->>P: the change, with row-level security applied
  A->>P: audit row, and jobs or outbox rows if any
  A->>P: COMMIT
  A-->>B: 200 JSON
```

1. **Origin check** (`lib/csrf.ts`): a state-changing request must come from `APP_ORIGIN`, except
   on paths that never read the session cookie (public forms, unsubscribe links, tracking,
   provider webhooks, the public API).
2. **Session** (`modules/auth/sessions.ts`): the cookie token is hashed and looked up; see
   [Authentication](./authentication.md).
3. **Organisation scope** (`lib/organisation-scope.ts`): `inActiveOrganisation(db, auth,
permission, fn)` opens one transaction, sets the tenant context, re-reads the membership and
   the organisation's status, checks the permission and runs the handler in that same transaction
   ([Multi-tenancy](./multi-tenancy.md), [Authorisation](./authorisation.md)).
4. **Errors** become `{ "error": { "code", "message", "fieldErrors"? } }`; unexpected ones are
   logged, recorded for the admin portal and returned as a generic 500
   ([API](./api.md), [Logging and monitoring](./logging-and-monitoring.md)).

## Code dependencies

```mermaid
flowchart TB
  subgraph shared["packages/shared (API + browser)"]
    perm[permissions: roles and permissions]
    schemas[Zod input schemas and API types]
    doc[email document model, merge tags, lint]
  end
  subgraph email["packages/email (server only)"]
    pool[render pool and cache] --> rworker[render thread]
    rworker --> render[MJML, sanitiser, plain text]
  end
  subgraph api["apps/api"]
    routes[modules/*/routes.ts] --> scope[lib/organisation-scope.ts]
    routes --> service[modules/*/service.ts]
    scope --> tenant[db/tenant.ts]
    service --> tenant
    jobs[jobs/*: worker handlers] --> tenant
    tenant --> drizzle[Drizzle ORM + pg pool]
  end
  subgraph web["apps/web"]
    router[router.tsx: lazy routes] --> features[features/*]
    features --> ui[components/ui]
    features --> client[lib/api.ts]
  end
  api --> shared
  api --> email
  email --> shared
  web --> shared
```

The browser and the API share one definition of every input (Zod schemas), the permission model
and the email document model, so the form that checks an address and the API that stores it apply
the same rule.

## Modules

| Area           | API module(s)                                        | Web feature                            | Decision                                                                                                                                                         |
| -------------- | ---------------------------------------------------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Accounts       | `auth`, `organisations`, `invitations`               | `auth`, `organisations`, `invitations` | [0004](../adr/0004-server-side-sessions.md)                                                                                                                      |
| Contacts       | `contacts`, `imports`, `segments`                    | `contacts`, `segments`                 | [0005](../adr/0005-segments-evaluated-at-query-time.md)                                                                                                          |
| Email design   | `designs`, `templates`, `sections`, `brand`, `email` | `designs`                              | [0006](../adr/0006-email-document-model-and-renderer.md), [0007](../adr/0007-email-designs-and-builder.md), [0008](../adr/0008-templates-sections-brand-kits.md) |
| Campaigns      | `campaigns`, `delivery`                              | `campaigns`                            | [0009](../adr/0009-campaigns.md), [0010](../adr/0010-delivery-engine.md)                                                                                         |
| Deliverability | `domains`                                            | `deliverability`                       | [0011](../adr/0011-sending-domains-and-deliverability.md)                                                                                                        |
| Analytics      | `analytics`                                          | `analytics`                            | [0012](../adr/0012-engagement-tracking-and-analytics.md)                                                                                                         |
| Automations    | `automations`                                        | `automations`                          | [0013](../adr/0013-automation-workflows.md)                                                                                                                      |
| Forms          | `forms`                                              | `forms`                                | [0014](../adr/0014-forms-and-landing-pages.md)                                                                                                                   |
| Integrations   | `api-v1`, `integrations`, `webhooks`                 | `integrations`                         | [0015](../adr/0015-public-api-and-webhooks.md)                                                                                                                   |
| Billing        | `billing`                                            | `billing`                              | [0016](../adr/0016-billing-and-plan-limits.md)                                                                                                                   |
| Administration | `admin`, `platform`, `health`                        | `admin`                                | [0017](../adr/0017-super-admin-portal-and-monitoring.md)                                                                                                         |
| Packaging      | —                                                    | —                                      | [0018](../adr/0018-production-packaging-docker-compose.md)                                                                                                       |

## Growing beyond one server

| When                                       | Step                                                                              |
| ------------------------------------------ | --------------------------------------------------------------------------------- |
| Sending or automations fall behind         | A second worker process (same image); workers share the queues through PostgreSQL |
| The database competes with the app for CPU | PostgreSQL on its own server; PgBouncer when connections near their limit         |
| More traffic than one API process serves   | More API instances; abuse limits are already shared (ADR-0023)                    |
| Large media                                | Images in S3-compatible object storage (with the image library)                   |

Measured limits and the order to grow in: [Resources and scaling](../deployment/scaling.md) and
[Load tests](../performance/LOAD_TESTS.md).
