# Deployment

How to run Mailora in production on one small server with Docker Compose (ADR-0018).

> **Status (2026-12-26):** the stack, the scripts and every command marked _verified_ were run
> end to end on a workstation with Docker (production settings, HTTPS through Nginx, mail through
> a TLS-only SMTP catcher, backup, restore, update and rollback). They have **not yet been run on a
> real VPS**, and real sending through a provider and Let's Encrypt certificate issuance are not
> yet verified. Treat the first server deployment as the verification run and record it in
> `docs/PROJECT_STATUS.md`.

| Guide                                     | For                                                                               |
| ----------------------------------------- | --------------------------------------------------------------------------------- |
| [Single VPS](single-vps.md)               | The step-by-step first deployment on a 2 GB Ubuntu server                         |
| [Set up a server](server-setup.md)        | One script for a bare server, for staging or production                           |
| [Environment and secrets](environment.md) | Every setting, which container gets it, and how secrets are kept                  |
| [Email and DNS](email-and-dns.md)         | Provider set-up (SMTP or SES), SPF, DKIM, DMARC, provider events                  |
| [Operations](operations.md)               | Backups, restore, updates, rollbacks, migrations, workers, jobs, monitoring, logs |
| [Resources and scaling](scaling.md)       | Limits per service and when and how to grow                                       |
| [Troubleshooting](troubleshooting.md)     | Symptoms, causes and fixes                                                        |

## What runs

```mermaid
flowchart LR
  user([Browser / API client]) -->|443| nginx
  provider([Email provider / Paystack / SNS]) -->|webhooks, 443| nginx
  subgraph host[One VPS, Docker Compose]
    nginx[nginx<br/>TLS, static app] -->|/api/, /f/| api[api<br/>Fastify]
    api --> pg[(postgres)]
    worker[worker<br/>jobs, delivery] --> pg
    migrate[migrate<br/>one-shot] --> pg
  end
  worker -->|SMTP / SES API| out([Email provider])
```

| Container  | Image                | Runs                                       | Memory limit |
| ---------- | -------------------- | ------------------------------------------ | ------------ |
| `postgres` | `postgres:18-alpine` | The database (data in the `pgdata` volume) | 512 MB       |
| `migrate`  | `mailora-app`        | `node dist/db/migrate.js`, then exits      | 256 MB       |
| `api`      | `mailora-app`        | `node dist/server.js`                      | 576 MB       |
| `worker`   | `mailora-app`        | `node dist/worker.js`                      | 512 MB       |
| `nginx`    | `mailora-web`        | Nginx with the built web app               | 64 MB        |

There is no Redis: background jobs run on PostgreSQL (pg-boss, ADR-0002), sessions live in
PostgreSQL, and the rate limits that guard against abuse are counted in PostgreSQL too (ADR-0023).

Files: `Dockerfile` (targets `app` and `web`), `deploy/compose.yaml`, `deploy/nginx/`,
`deploy/postgres/`, `deploy/scripts/`, and `deploy/compose.local.yaml` for checking the stack on a
workstation.
