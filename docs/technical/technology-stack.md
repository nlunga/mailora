# Technology stack

Chosen for a small team running on one modest server: one language end to end, one database for
data and queues, and few moving parts ([ADR-0001](../adr/0001-modular-monolith-and-stack.md),
[ADR-0002](../adr/0002-background-jobs-on-postgresql.md)). Versions are those installed at the time
of writing; `package-lock.json` is authoritative.

## Runtime

| Part            | Technology                                                         | Version        | Why                                                                                                              |
| --------------- | ------------------------------------------------------------------ | -------------- | ---------------------------------------------------------------------------------------------------------------- |
| Language        | TypeScript (strict), Node.js                                       | 6.0, Node 22   | One language for API, worker, web app and shared rules                                                           |
| HTTP server     | Fastify                                                            | 5.12           | Fast, small, schema-friendly; plugins for cookies, Helmet headers and rate limits                                |
| Database        | PostgreSQL                                                         | 18             | Data, sessions and job queues in one place; row-level security for tenant isolation                              |
| Data access     | Drizzle ORM, node-postgres                                         | 0.45           | Typed SQL close to the database; plain SQL where it is clearer                                                   |
| Migrations      | drizzle-kit, plus hand-written SQL                                 | 0.31           | Generated from the schema; policies, grants and functions written by hand                                        |
| Background jobs | pg-boss                                                            | 12.42 (pinned) | Queues in PostgreSQL: no Redis on a 2 GB server ([ADR-0002](../adr/0002-background-jobs-on-postgresql.md))       |
| Validation      | Zod                                                                | 4.6            | One schema per input, shared by the browser and the API                                                          |
| Passwords       | Argon2id (`@node-rs/argon2`)                                       | 2.2            | Memory-hard hashing, 19 MiB per hash                                                                             |
| Email rendering | MJML (`mjml-core`, `mjml-preset-core`), sanitize-html, htmlparser2 | 5.4            | Responsive email HTML that works across mail apps ([ADR-0006](../adr/0006-email-document-model-and-renderer.md)) |
| Email sending   | nodemailer (SMTP), AWS SDK SES v2                                  | 10.6, 3.x      | Any SMTP relay, or Amazon SES ([ADR-0010](../adr/0010-delivery-engine.md))                                       |
| CSV             | csv-parse                                                          | 7              | Streaming import parser                                                                                          |
| Logs            | pino                                                               | 10.4           | Structured JSON logs with redaction                                                                              |

## Web app

| Part         | Technology                      | Version | Why                                                                       |
| ------------ | ------------------------------- | ------- | ------------------------------------------------------------------------- |
| UI           | React                           | 19.3    | Component model for the builder, the automation canvas and the app        |
| Routing      | React Router                    | 7.18    | Lazy-loaded routes, one chunk per page                                    |
| Server state | TanStack Query                  | 5.108   | Caching, refetching and invalidation of API data                          |
| Styling      | Tailwind CSS with design tokens | 4.3     | Consistent spacing, colour and type ([Design system](./DESIGN_SYSTEM.md)) |
| Build        | Vite                            | 8.4     | Fast builds; static files served by Nginx                                 |

## Operations

| Part                   | Technology                    | Why                                                                                                               |
| ---------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Packaging              | Docker images, Docker Compose | One command to run the whole stack on one server ([ADR-0018](../adr/0018-production-packaging-docker-compose.md)) |
| Reverse proxy          | Nginx 1.29                    | TLS, static files, rate limits, security headers                                                                  |
| Certificates           | Let's Encrypt with certbot    | Free, automatically renewed                                                                                       |
| Payments               | Paystack (South African rand) | Card payments and subscriptions for the target market ([ADR-0016](../adr/0016-billing-and-plan-limits.md))        |
| Continuous integration | GitHub Actions                | Lint, types, tests, builds, E2E, image and configuration checks                                                   |

## Tooling and tests

| Part                       | Technology                              | Version               |
| -------------------------- | --------------------------------------- | --------------------- |
| Unit and integration tests | Vitest (with a real PostgreSQL)         | 5.1                   |
| End-to-end tests           | Playwright (desktop and mobile Chrome)  | 1.66                  |
| Lint and format            | ESLint with typescript-eslint, Prettier | 10, 3.10              |
| Documentation site         | VitePress, Mermaid                      | 2.0 (pre-release), 13 |

## Not used, on purpose

- **Redis or a message broker:** PostgreSQL holds the queues until one database can no longer keep
  up ([ADR-0002](../adr/0002-background-jobs-on-postgresql.md)).
- **JWTs:** sessions are server-side, so signing out and permission changes take effect at once
  ([ADR-0004](../adr/0004-server-side-sessions.md)).
- **Microservices or Kubernetes:** a modular monolith runs comfortably on one server and splits
  along its module boundaries if it ever must.
