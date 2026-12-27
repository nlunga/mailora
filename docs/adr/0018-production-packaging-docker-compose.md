# ADR-0018: Production packaging with Docker Compose on one server

- **Status:** Accepted, implemented in slice 21a; verified on a workstation, not yet on a VPS
- **Date:** 2026-12-26
- **Brief:** §2.7 (simple infrastructure, Docker Compose where it helps, resource limits), §2.8
  (start small, grow), §22.3 (deployment documentation, single low-resource VPS), §26 (deployment
  reproducible, backup and restore verified, monitoring works).

## Context

Mailora is a modular monolith (ADR-0001): one API process, one worker process, PostgreSQL for data
and for jobs (ADR-0002), and a static web app. It must run on one 2 vCPU / 2 GB server and be
deployable, updatable, recoverable and rollback-able by one operator. The owner chose Docker
Compose over systemd services (2026-12-26), and local verification until a server exists.

## Decision

### Images

One `Dockerfile` with two targets:

- **`app`** (`node:22-bookworm-slim`): the compiled API, worker, migrations, the admin CLI and the
  Paystack plan sync, with production dependencies of `@mailora/api`, `@mailora/shared` and
  `@mailora/email` only. Runs as the unprivileged `node` user. The same image runs as `api`
  (`node dist/server.js`), `worker` (`node dist/worker.js`) and `migrate` (`node
dist/db/migrate.js`). The CLIs moved from `apps/api/scripts/` to `apps/api/src/cli/` so they are
  compiled into `dist/` and need no TypeScript tooling at run time.
- **`web`** (`nginx:1.29-alpine`): the built web app and Mailora's Nginx configuration.

Debian slim rather than Alpine for Node: the native argon2 binding and the email renderer's
dependencies are built and tested against glibc.

### Containers (`deploy/compose.yaml`)

| Service                               | Role                                                                                                                                            | Limits                                                                                         |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `postgres` (`postgres:18-alpine`)     | Data in the `pgdata` volume; roles created on first start by `deploy/postgres/10-mailora-roles.sh`; tuning in `deploy/postgres/postgresql.conf` | 512 MB, no CPU cap, double CPU weight (slice 21b)                                              |
| `migrate`                             | One-shot; `api` and `worker` start only after it exits 0                                                                                        | 256 MB                                                                                         |
| `api`                                 | Fastify behind Nginx, `TRUST_PROXY=1`; 15 s stop grace for its 10 s drain                                                                       | 576 MB, 1 CPU, heap 192 MB + render thread 128 MB + image optimisation (448 MB until ADR-0022) |
| `worker`                              | All background jobs; 40 s stop grace for its 30 s job drain; healthy while the API sees its heartbeat                                           | 512 MB, 1 CPU, heap 224 MB + render thread 160 MB                                              |
| `nginx`                               | TLS, static files, proxy for `/api/` and `/f/`                                                                                                  | 64 MB, 0.5 CPU                                                                                 |
| `certbot` (`certbot/certbot:v5.12.1`) | On demand only (profile), webroot certificates                                                                                                  | —                                                                                              |

No Redis, no separate cache, no log stack: the brief's restrictions hold.

Hardening: `api`, `worker` and `migrate` have read-only root filesystems (a 64 MB `/tmp`), drop
every Linux capability and set `no-new-privileges`. Nginx is read-only too (small tmpfs mounts for
its cache, pid file and generated site file) and keeps only the four capabilities its master needs
(bind 80/443, switch workers to the `nginx` user). Every service has a process limit. Two networks:
`frontend` (Nginx, API) and `backend` (API, worker, PostgreSQL), so Nginx cannot reach the
database. Only Nginx publishes ports. Logs go to Docker's `local` driver, rotated at 10 MB × 5 per
container.

Memory: in `api` and `worker` the process heap (`NODE_OPTIONS`) and the email render thread's own
heap (`EMAIL_RENDER_MAX_HEAP_MB`) together stay under the container limit, so a heavy email ends its
render rather than getting the whole process killed (independent review).

### Least privilege for secrets

`deploy/.env` (read by Compose) holds the domain and three database passwords; `deploy/mailora.env`
(read by `api` and `worker`) holds the application settings. Compose builds each database URL
itself, so the superuser password reaches only `postgres`, the owner password only `postgres` (kept
in its environment; used on first start) and `migrate`, and the app role's password only `postgres`,
`api` and `worker`. The owner role is
used by the admin CLI and backups through `docker compose run migrate` and `exec postgres`.

### Nginx

- Picks its site configuration at start (`/docker-entrypoint.d/40-mailora-site.sh`): HTTPS with
  HTTP→HTTPS redirect once `/etc/letsencrypt/live/<domain>/fullchain.pem` exists, HTTP only before
  (so certbot's webroot challenge can run). TLS 1.2 and 1.3 only; TLS 1.2 limited to Mozilla's
  "intermediate" ciphers (forward secrecy, AEAD).
- Only the configured host name is served: other names get no TLS handshake
  (`ssl_reject_handshake`) and plain HTTP requests are dropped (444); the HTTPS redirect uses the
  configured name, never the request's `Host`.
- The API's address is looked up through Docker's DNS every 10 s (`resolver`, `server … resolve`),
  so a recreated API container is found without restarting Nginx (independent review: the address
  was fixed at start, and recreating the API alone could send traffic to another container).
- `/api/` and `/f/` go to the API; request bodies are limited to 1 MB except `POST /api/imports`,
  which streams the CSV (no request buffering, 21 MB for `IMPORT_MAX_BYTES` 20 MB); every other path is the single-page app (`index.html` never
  cached, hashed `/assets/` cached for a year but not their 404s, gzip; source maps are removed
  from the image).
- Access log lines carry no query strings, and tokens in unsubscribe, form-confirmation and
  tracking paths are replaced with `[token]`; the API's request log drops query strings too.
- `X-Forwarded-For` is replaced with the client's address, matching `TRUST_PROXY=1`.
- One HSTS header on every HTTPS response (the API's own is hidden and replaced), set through a
  `$scheme` map because Nginx drops server-level `add_header` in locations that set their own.
- The web app's files get a CSP (`script-src 'self'`; inline styles and `https:` images allowed
  because the email preview is a sandboxed `srcdoc` frame that inherits the page's policy),
  `X-Frame-Options: DENY`, `nosniff`, a referrer policy and a permissions policy. API responses keep
  the API's own headers (hosted forms set their own `frame-ancestors`).
- A per-address request limit (30 a second, bursts of 60) in front of the API's own limits.
- `/nginx-health` answers on plain HTTP for the container health check (found in verification: a
  check on `/` followed the HTTPS redirect and failed on the certificate name), and
  `/nginx-health/api` passes through to the API's readiness check for `wait-healthy.sh`.

### Backups, restore, updates and rollbacks (`deploy/scripts/`)

- `backup.sh`: `pg_dump -Fc` as `mailora_owner` through the container's local socket, checked with
  `pg_restore --list` before it replaces anything, 14 days kept, an optional copy command for
  off-server storage. Env files are not in it and must be kept separately.
- `restore.sh <file> --yes`: restores into a separate database while the site runs (a failure
  leaves the live database untouched), then swaps it in and keeps the old one as
  `mailora_previous`; migrates, starts the site **but not the worker**, and lists campaigns
  (queued, sending, or scheduled and due), automations with runs in progress and pending webhook
  deliveries, so that work done after the backup is not repeated by accident.
- `update.sh`: backup, keep the running images as `:previous` (only while the running release is
  healthy), pull base-image updates and build with `--pull`, migrate, restart, wait for the API,
  worker and Nginx to be healthy and for a request through Nginx to reach the API. `rollback.sh`:
  put `:previous` back under the image names compose uses (pinned names included). Migrations are expand-then-contract, so a rollback
  needs no database restore. A rollback should be run from the previous commit's checkout, because
  a release can change `compose.yaml` together with the images (found in verification).

### Local verification (`deploy/compose.local.yaml`, `deploy/scripts/local-setup.sh`)

The production stack runs unchanged on a workstation with a throwaway CA: HTTPS on port 8443 with
a certificate in the Let's Encrypt layout, Mailpit requiring STARTTLS with a certificate the worker
trusts through `NODE_EXTRA_CA_CERTS`, `NODE_ENV=production` and every production check on.

## Verification (2026-12-26, workstation, Docker 29.9)

- Images build (`mailora-app` 557 MB, `mailora-web` 99 MB). Migrations ran; all services healthy;
  idle memory about 190 MB in all.
- Production checks: the API refused a malformed Paystack key at start, as designed.
- Through Nginx: HTTP→HTTPS redirect, TLS 1.1 refused, CSP and security headers on the app, one
  HSTS header everywhere, immutable caching and gzip on assets, `/api/health/ready`,
  `/api/health/worker` and `/api/f/embed.js` served.
- Registration over HTTPS set the `__Host-` session cookie; the verification email went through
  Mailpit over STARTTLS; the link verified the address; the admin CLI ran in the image; a computed
  TOTP code opened the admin portal (`__Host-mailora_admin`); monitoring reported the container.
- Chromium loaded 14 pages (app, builder with its email preview, admin) with no CSP violations; the
  preview's inline email styles applied.
- Containers run as `node`; the root filesystem is read-only; a crashed worker restarted after a
  graceful shutdown.
- Backup, then the volume destroyed and recreated, then restore: every table's row count matched,
  the app role's restrictions and forced RLS held, the old password and the old TOTP secret worked.
- `update.sh` and `rollback.sh` each completed healthy; an update run while Nginx was down kept the
  existing `:previous`.
- After the independent review: weak TLS 1.2 ciphers refused; other host names dropped; 2 MB
  bodies refused except on the import route; no source maps served; a missing asset not cached;
  tokens absent from Nginx and API logs; with the API's old address taken by another container,
  Nginx followed the API to its new address; Nginx read-only and unable to reach PostgreSQL; a
  backup 10 bytes short failed in staging with the live database and site untouched; a good restore
  swapped in with matching row counts and listed an overdue scheduled campaign.

Not verified: Let's Encrypt issuance and renewal, a real VPS's memory and CPU under load (slice
21b), delivery through a real provider.

## Consequences

- The base images are pinned by digest since the open-findings pass (AUD-311); moving a pin is a deliberate monthly step (`docs/deployment/operations.md`, "Updating base images").
- Deployment is reproducible from the repository and two env files; recovery needs the latest
  backup and those env files.
- The recovery point is the last daily backup. Unsubscribes and suppressions made since are lost
  on restore; the restore guide says to re-apply them before sending. Point-in-time recovery
  (WAL archiving or managed PostgreSQL) is the documented next step.
- Builds happen on the server, while the old containers keep running. Measured: a clean `app`
  image build took 113 s on an 8-core workstation; the whole workspace build (after `npm ci`)
  completed inside a container limited to 1 GB of memory, no swap, and 2 CPUs, in 31 s. The build
  cache is about 1.3 GB (`docker builder prune` frees it). Building elsewhere and pulling from a
  registry is a later option; the image names are already configurable.
- The `app` image carries TypeScript (24 MB) as a run-time dependency of the email renderer's
  `htmlnano` → `cosmiconfig` chain; accepted.

## Alternatives considered

- **systemd services on the host:** leaner on 2 GB, but Node, PostgreSQL and Nginx versions drift
  with the OS, and the setup cannot be checked on a workstation. Rejected by the owner's choice.
- **Caddy instead of Nginx + certbot:** automatic certificates, but the strategy, the import
  streaming and the documentation were Nginx-based; certbot's webroot flow is small.
- **Separate images for API and worker:** smaller worker image, but two builds for the same code.
- **Migrations in the API's start-up:** fewer containers, but a second API instance would race and
  the API would need the owner role's password.
