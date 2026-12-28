# Deployment Strategy

> **Status:** the production stack is built (ADR-0018: `Dockerfile`, `deploy/`) and verified on a
> workstation; the step-by-step guides are in [`docs/deployment/`](deployment/README.md), which
> supersede the planned procedures below. Not yet run on a real VPS. The per-slice notes below stay
> as the reasons behind the configuration.

## Target: single VPS

- Ubuntu LTS, 2 vCPU / 2–4 GB RAM / 40+ GB SSD, firewall allowing 22/80/443 only.
- Nginx: TLS termination, serves `apps/web/dist` as static files, proxies `/api/` to the API on `127.0.0.1:3000`.
  Contact imports upload the CSV as the request body, so `client_max_body_size` must be at least
  `IMPORT_MAX_BYTES` (default 20 MB; Nginx's own default of 1 MB would refuse most files). Keep
  `proxy_request_buffering off` for `/api/imports` so the API streams the upload instead of Nginx
  spooling it to disk first (unverified until the Nginx config exists).
- PostgreSQL on the same host initially; movable later (see `SYSTEM_ARCHITECTURE.md`).
- API (`node apps/api/dist/server.js`) and worker (`node apps/api/dist/worker.js`) as two processes under systemd or Docker Compose with memory limits. The worker needs only `DATABASE_URL` (app role); its tuning variables are in `apps/api/src/jobs/config.ts`. The packaging decision will be recorded as an ADR in the deployment phase.

## Database roles in production

Run once as a PostgreSQL superuser, with strong generated passwords stored in a secrets manager or
root-only env file:

```sql
CREATE ROLE mailora_owner LOGIN BYPASSRLS PASSWORD '<generated>';
CREATE ROLE mailora_app LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD '<generated>';
CREATE DATABASE mailora OWNER mailora_owner;
\c mailora
REVOKE ALL ON SCHEMA public FROM PUBLIC;
ALTER SCHEMA public OWNER TO mailora_owner;
GRANT USAGE ON SCHEMA public TO mailora_app;
ALTER DEFAULT PRIVILEGES FOR ROLE mailora_owner IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO mailora_app;
ALTER DEFAULT PRIVILEGES FOR ROLE mailora_owner IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO mailora_app;
ALTER DEFAULT PRIVILEGES FOR ROLE mailora_owner IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO mailora_app;
```

Migrations `0003_job_queue` and `0005_invitations_rls_and_credential_access` set up the app role's
`pgboss` access, its column-level `SELECT` on `users` (no `password_hash`) and `EXECUTE` on the
credential and invitation lookups. They do this automatically when the role is named
`mailora_app`; for a differently named role, run the same statements by hand. **Never** run
`GRANT SELECT ON ALL TABLES …` afterwards without re-applying the `users` column grant (see
`scripts/setup-local-db.sh`). The API and worker refuse to start in production if the app role can
read `password_hash`.

**Worker email settings.** In production, set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`,
`SMTP_PASSWORD` and `MAIL_FROM` to a provider's SMTP endpoint, or `MAIL_TRANSPORT=ses` with
`SES_REGION` and `MAIL_FROM` to use the SES API (ADR-0036). Use `SMTP_SECURE=true` for port 465;
otherwise STARTTLS is required. `APP_ORIGIN` must be https. `MAIL_TRANSPORT=log` is refused.

The API process receives only `DATABASE_URL` (app role). `DATABASE_MIGRATION_URL` (owner role) is
used only by the migration step and backups. The API exits at startup in production if its role
can bypass RLS.

## Release procedure (planned)

1. Back up: `pg_dump -Fc` as `mailora_owner`.
2. `npm ci && npm run build`.
3. `npm run db:migrate` (owner role). Migrations must be backward compatible with the running version.
4. Restart the API (graceful: SIGTERM drains in-flight requests, 10 s hard limit) and the worker (SIGTERM lets running jobs finish within `WORKER_SHUTDOWN_TIMEOUT_SECONDS`, default 30 s).
5. Check `GET /api/health/ready`.
6. Roll back by redeploying the previous build. Schema rollback only via the expand/contract discipline, never down-migrations against live data.

## Environment variables

See `.env.example`. Production additionally requires:

- `NODE_ENV=production` and an HTTPS `APP_ORIGIN`.
- `TRUST_PROXY=1` when exactly one Nginx sits in front of the API (or the proxy's address).
  Never trust every hop: clients could then forge their IP and evade rate limits (AUD-013).
  Nginx must use `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;` so the real
  client address is the rightmost entry.
- `UV_THREADPOOL_SIZE=2` on 2 GB hosts (bounds concurrent Argon2 memory).
- `UNSUBSCRIBE_SECRET` (at least 32 random characters, the same value for API and worker; both
  refuse to start in production without it). Changing it breaks unsubscribe links already sent.
- Campaign delivery (worker, ADR-0010): `DELIVERY_PROVIDER=smtp` with `DELIVERY_SMTP_HOST`
  (TLS is required: STARTTLS on 587, or 465 with `DELIVERY_SMTP_SECURE=true`), or
  `DELIVERY_PROVIDER=ses` with `SES_REGION` and AWS credentials from the environment or an
  instance role. Set `DELIVERY_RATE_PER_SECOND` at or below the provider's sending rate (SES
  accounts in the sandbox allow 1 per second and only verified recipients). Run one worker
  process: the rate applies per process.
- `DATA_ENCRYPTION_KEY` (32 random bytes, base64: `openssl rand -base64 32`; the same value
  for API and worker; both refuse to start in production without it or with the development
  key). It encrypts DKIM private keys. Back it up with the database credentials: without it every
  sending domain needs a new key and new DNS records.
- `SENDING_DOMAIN_POLICY` must be `require` (the default) in production. Optionally set
  `SENDING_SPF_INCLUDE` to the provider's SPF include so domain pages ask for it.
- With SES, the worker's AWS identity needs `ses:GetEmailIdentity`, `ses:CreateEmailIdentity`,
  `ses:DeleteEmailIdentity`, `ses:PutEmailIdentityDkimSigningAttributes` and
  `ses:PutEmailIdentityMailFromAttributes` (plus `ses:SendEmail`/`ses:SendRawEmail`). It registers
  each verified sending domain as an identity using that domain's own DKIM key (ADR-0011), and sets
  its MAIL FROM domain to `bounce.<domain>` (ADR-0032).

### Amazon SES events (bounces and complaints)

1. Customers verify their sending domains in Mailora (Deliverability); the worker registers
   each with SES. Leave the account's sandbox before real sending.
2. Create an SNS topic and a configuration set whose event destination publishes Bounce,
   Complaint, Delivery and Reject events to it; set `SES_CONFIGURATION_SET`.
3. Set `SES_SNS_TOPIC_ARNS` on the API to that topic's ARN, then subscribe
   `https://<app origin>/api/webhooks/ses` to the topic (HTTPS). The API verifies the signature
   and confirms the subscription itself; check the API log for `SNS subscription confirmed`.
4. Nginx must pass `/api/webhooks/` and `/api/unsubscribe/` to the API like any other `/api`
   path (no authentication in front of them: they are authorised by signatures and tokens).

### Engagement tracking (slice 15, ADR-0012)

- Nginx must pass `/api/t/` (open images and click redirects) to the API with no
  authentication and no caching. The API sends `Cache-Control: no-store` itself.
- Tracking URLs use `APP_ORIGIN`, so changing the origin breaks tracking in emails already sent.
  `UNSUBSCRIBE_SECRET` also signs tracking tokens, and changing it does the same.
- Set `DELIVERY_PROVIDER` on the API to the worker's value. Reports show "delivered" only for
  `ses`, which reports deliveries.
- The worker schedules `analytics.rollup` every five minutes. Dashboard figures are at most that
  old.

### Automations (slice 16, ADR-0013)

- The worker runs automations: `AUTOMATION_CONCURRENCY` (default 2, at most 16) runs move forward at once. It looks for due steps every `AUTOMATION_POLL_SECONDS` (default 10) and at least once a minute. Keep the defaults on 2 GB hosts.
- Webhook steps make the **worker** send HTTPS requests (port 443 only) to public addresses that customers choose. Allow outbound 443 from the worker. Mailora refuses private, loopback, link-local (including cloud metadata) and reserved addresses itself, after resolving the name. A firewall rule that blocks the worker from internal networks adds a second layer.
- Webhook names are resolved by the worker with c-ares from the name servers in `/etc/resolv.conf`; `/etc/hosts` is not read, so a webhook host cannot be pointed somewhere through the hosts file. The worker needs outbound DNS (UDP and TCP 53) to those servers.
- Webhook signing secrets are sealed with `DATA_ENCRYPTION_KEY`. Losing the key means every automation needs a new secret (Rotate in the webhook step), and receivers need the new one.
- Automation history (`automation_run_steps`) grows by 4 to 6 rows per contact per series. Retention arrives with slice 21; until then, watch its size with the other large tables.

### Forms and landing pages (slice 17, ADR-0014)

- Nginx must pass `/f/` (hosted form pages, thank-you and confirmation pages) to the API, as well as `/api/`. Do not add `X-Frame-Options` or a site-wide CSP to these responses: the API sets each page's own CSP, including `frame-ancestors`, so forms can be framed where the organisation allows.
- The embed script is the file `apps/api/public/form-embed.js`, read once when the API starts and served at `/api/f/embed.js`; the release must ship it with the API's built code (`apps/api/public` next to `apps/api/dist`).
- `/api/f/*` answers any origin (CORS without credentials); keep `TRUST_PROXY` right, because the per-IP submission limits (5 a minute, 30 an hour) key on the client address.
- Confirmation emails go through the platform mailer (`SMTP_*`/SES settings for platform email) from the platform address, with links to `APP_ORIGIN/f/confirm/…`; `APP_ORIGIN` must be the public origin that serves `/f/`.
- Rate limits and the per-form hourly ceiling are counted in PostgreSQL (`rate_limit_windows`, ADR-0023), so a second API instance shares them.

### Public API and webhooks (slice 18, ADR-0015)

- Nginx passes `/api/v1/` to the API like the rest of `/api/`; it must keep the `Authorization` header and must not cache `/api/v1` responses (the API sends `cache-control: no-store`, except the OpenAPI document, 5 minutes).
- The worker sends webhooks (`webhooks.tick`), so outbound HTTPS from the worker host must be allowed; the API never calls customer URLs. Do not route the worker through a proxy that resolves names itself: the SSRF guard checks the addresses it resolves and connects to them directly.
- Webhook secrets are sealed under `DATA_ENCRYPTION_KEY`, like DKIM keys: losing or changing the key makes every endpoint's secret unreadable (rotate each endpoint's secret afterwards).
- `TRUST_PROXY` must be right: bad-key limits key on the client address.
- API key limits are counted in PostgreSQL and shared by every API process (ADR-0023).
- Request logs and finished deliveries are purged after 30 days by the hourly cleanup.

### Billing (slice 19, ADR-0016)

- Set `BILLING_PROVIDER=paystack` and `PAYSTACK_SECRET_KEY` (production refuses the fake provider, a missing key and an `sk_test_` key; a staging site running with `NODE_ENV=production` sets `PAYSTACK_ALLOW_TEST_KEY=true`), `BILLING_VAT_RATE` (0.15 once VAT-registered, 0 before) and the `BILLING_SELLER_*` details shown on invoices.
- In the Paystack dashboard, set the webhook URL to `https://<app>/api/webhooks/paystack` and the callback to the app origin. Nginx must pass the raw body unchanged.
- Run `npm run billing:sync-plans -w @mailora/api` with `DATABASE_MIGRATION_URL` set, check its list, then run it with `-- --apply` to create the paid plans in Paystack and store their codes. Do this for the test account first, then the live one. To change a price later, create a new Paystack plan: existing subscribers stay on the old amount.
- The API and the worker both call Paystack, so both need outbound HTTPS to `api.paystack.co`.
- Before launch, confirm the items marked † in ADR-0016 with test keys: the webhook signature, event names and response fields (AUD-250).
- Organisations created before billing have no subscription and are on Free; give existing customers a `manual` subscription before going live if they should keep their limits.

### Super-admin portal and monitoring (slice 20, ADR-0017)

- Make the first administrator on the server: the person registers and verifies their email, then `npm run admin -w @mailora/api -- grant EMAIL --note "why"` runs with `DATABASE_MIGRATION_URL` only. It prints the TOTP secret and `otpauth://` URI once: add it to an authenticator app straight away. `list`, `reset-totp EMAIL` and `revoke EMAIL` do the rest. The secrets live in the database (owner-only), so database backups hold them: protect backups like the owner's credentials.
- Migration 0027 creates the `pgcrypto` extension: the migration role needs `CREATE` on the database (or create the extension beforehand as a superuser).
- `MONITOR_DISK_PATH` (default `/`) on the API and the worker: the filesystem whose free space the monitor reports, normally the one holding PostgreSQL's data.
- **Required:** point an external uptime monitor at `GET /api/health/worker` (200 with a fresh worker heartbeat, 503 otherwise; 60 requests a minute per address) as well as `/api/health`. The in-app alerts are emailed by the worker, so they cannot report a dead worker or a dead host (AUD-303).
- Alert emails go to every active, verified, unlocked administrator through the platform email path; check that the platform sender works before relying on them.
- Maintenance mode is a setting in the portal, not a deploy step: it pauses customer changes for planned work while sign-in, webhooks, unsubscribes, public forms and sending carry on.
- After a rerun of `scripts/setup-local-db.sh` on any database, check the API's startup log: the role check names grants that drifted (AUD-272).
