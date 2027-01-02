# Environment and secrets

Two files configure a deployment. Neither is committed (`.gitignore` lists them); keep both in a
password manager as well as on the server.

| File                 | Read by                                | Holds                                                |
| -------------------- | -------------------------------------- | ---------------------------------------------------- |
| `deploy/.env`        | Docker Compose (variable substitution) | The domain, the three database passwords, image tags |
| `deploy/mailora.env` | The `api` and `worker` containers      | Application settings and their secrets               |

`deploy/compose.yaml` builds the database URLs itself, so each container gets only what it needs:

| Secret                                                | postgres | migrate | api | worker |
| ----------------------------------------------------- | :------: | :-----: | :-: | :----: |
| `POSTGRES_SUPERUSER_PASSWORD`                         |    ✓     |         |     |        |
| `MAILORA_OWNER_PASSWORD` (schema owner, bypasses RLS) |    ✓     |    ✓    |     |        |
| `MAILORA_APP_PASSWORD` (row-level security applies)   |    ✓     |         |  ✓  |   ✓    |
| Everything in `mailora.env`                           |          |         |  ✓  |   ✓    |

The postgres container keeps the owner and app passwords in its environment for good (its first
start uses them to create the roles), so anyone who can run `docker inspect` on the server sees
them. Docker access is root-equivalent: give it to no one but the `mailora` user (AUD-314).

The API and the worker refuse to start in production if their database role can bypass
row-level security, read password hashes, or reach the admin tables (startup role check), and if
a required secret is missing or a development default.

## Secrets management

- Permissions: `chmod 600 deploy/.env deploy/mailora.env`, owned by the `mailora` user.
- Generate: database passwords `openssl rand -hex 24` (hex: safe in a URL);
  `UNSUBSCRIBE_SECRET` `openssl rand -base64 48`; `DATA_ENCRYPTION_KEY` `openssl rand -base64 32`.
- Never simply replace `DATA_ENCRYPTION_KEY` or change `UNSUBSCRIBE_SECRET` on a running site: the
  first makes every stored DKIM key and webhook secret unreadable, the second breaks the
  unsubscribe links in emails already sent. To rotate the data key, follow
  [Operations](./operations.md#rotating-the-data-encryption-key): the old key moves to
  `DATA_ENCRYPTION_KEY_PREVIOUS` until the worker has sealed everything again (ADR-0034).
- Database backups do not include these files, and do include the administrators' TOTP secrets
  (AUD-302): protect backups like the owner's credentials, and keep the env files with them.
- Changing a database password later: `ALTER ROLE … PASSWORD` in `psql`, then the same value in
  `deploy/.env`, then `docker compose up -d`. The `POSTGRES_*` values in `.env` are used only when
  the data volume is first created.
- Logs never contain secret values: invalid settings are reported by name only.

## `deploy/.env`

| Variable                                                           | Required | Meaning                                                                                 |
| ------------------------------------------------------------------ | :------: | --------------------------------------------------------------------------------------- |
| `MAILORA_SERVER_NAME`                                              |   yes    | The app's domain (Nginx server name and certificate)                                    |
| `POSTGRES_SUPERUSER_PASSWORD`                                      |   yes    | The `postgres` superuser (maintenance only)                                             |
| `MAILORA_OWNER_PASSWORD`                                           |   yes    | `mailora_owner`: migrations, the admin CLI, backups                                     |
| `MAILORA_APP_PASSWORD`                                             |   yes    | `mailora_app`: the API and worker                                                       |
| `MAILORA_APP_IMAGE`, `MAILORA_WEB_IMAGE`, `MAILORA_POSTGRES_IMAGE` |    no    | Image names (defaults `mailora-app:latest`, `mailora-web:latest`, `postgres:18-alpine`) |
| `MAILORA_HTTP_PORT`, `MAILORA_HTTPS_PORT`                          |    no    | Published ports (default 80 and 443)                                                    |
| `MAILORA_ENV_FILE`                                                 |    no    | Path of the app settings file (default `mailora.env`)                                   |

## `deploy/mailora.env`

A = API, W = worker. Defaults apply when a variable is unset.

### Core

| Variable                       | A   | W   | Default                       | Meaning                                                                                                                                                  |
| ------------------------------ | --- | --- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                     | ✓   | ✓   | `development`                 | Must be `production` (turns on every production check)                                                                                                   |
| `LOG_LEVEL`                    | ✓   | ✓   | `info`                        | `fatal` … `trace`, `silent`                                                                                                                              |
| `APP_ORIGIN`                   | ✓   | ✓   | —                             | `https://` origin of the site; links in emails and the CSRF check use it. The API and the worker must have the same value: the data key's ids include it |
| `UNSUBSCRIBE_SECRET`           | ✓   | ✓   | dev value (refused)           | Signs unsubscribe links, at least 32 characters                                                                                                          |
| `DATA_ENCRYPTION_KEY`          | ✓   | ✓   | dev value (refused)           | 32 bytes, base64: seals DKIM keys, webhook secrets, card authorizations                                                                                  |
| `DATA_ENCRYPTION_KEY_PREVIOUS` | ✓   | ✓   | empty                         | During a rotation only: retired keys, comma-separated (at most 3), that only open (ADR-0034)                                                             |
| `DB_STATEMENT_TIMEOUT_MS`      | ✓   | ✓   | 15 000 (API), 60 000 (worker) | Longest SQL statement                                                                                                                                    |
| `MONITOR_DISK_PATH`            | ✓   | ✓   | `/`                           | Filesystem the admin monitor reports                                                                                                                     |

Set by `compose.yaml`, not here: `DATABASE_URL`, `HOST`, `PORT`, `TRUST_PROXY=1` (one Nginx hop),
`NODE_OPTIONS`.

### API

| Variable                                        | Default                            | Meaning                                                                                    |
| ----------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------ |
| `DB_POOL_MAX`                                   | 10                                 | Database connections of the API                                                            |
| `SESSION_TTL_DAYS`, `SESSION_ABSOLUTE_TTL_DAYS` | 14, 30                             | Sign-in idle and absolute lifetime                                                         |
| `AUTH_RATE_LIMIT_PER_MINUTE`                    | 10                                 | Sign-in and registration attempts per address per minute                                   |
| `LOGIN_FAILURES_PER_ACCOUNT`                    | 10                                 | Failed sign-ins per account per 15 minutes                                                 |
| `IMPORT_MAX_BYTES`, `IMPORT_MAX_ROWS`           | 20 MB, 100 000                     | CSV import limits (Nginx allows 21 MB; raise `client_max_body_size` with it)               |
| `EMAIL_RENDER_TIMEOUT_MS`                       | 10 000                             | Longest email render                                                                       |
| `EMAIL_RENDER_MAX_HEAP_MB`                      | 256 (compose: API 128, worker 160) | Heap ceiling of the email render thread; with `NODE_OPTIONS`, must fit the container limit |
| `SES_SNS_TOPIC_ARNS`                            | empty (endpoint off)               | SNS topics allowed to post SES events                                                      |
| `GEOIP_COUNTRY_DB`                              | empty (no countries)               | DB-IP Lite country CSV (`.csv.gz`) for countries in reports (ADR-0033); see below          |

### Platform email (worker)

Verification, password reset, invitations and admin alerts.

| Variable                     | Default | Meaning                                                                                  |
| ---------------------------- | ------- | ---------------------------------------------------------------------------------------- |
| `MAIL_TRANSPORT`             | `smtp`  | `smtp`, `ses` (the SES API with `SES_REGION`, ADR-0036) or `log` (refused in production) |
| `MAIL_SES_CONFIGURATION_SET` | —       | `ses` only: a configuration set for platform email alone; never the campaigns'           |
| `MAIL_FROM`                  | —       | Sender, e.g. `"Mailora <no-reply@mail.example.com>"`                                     |
| `SMTP_HOST`, `SMTP_PORT`     | —, 1025 | `smtp` only: provider's SMTP endpoint (587 STARTTLS or 465); required in production      |
| `SMTP_SECURE`                | `false` | `true` for implicit TLS on 465; otherwise STARTTLS is required in production             |
| `SMTP_USER`, `SMTP_PASSWORD` | —       | Provider credentials                                                                     |

### Real email from a staging server (API and worker, ADR-0038)

Never on the live site. These alone send nothing: an administrator turns real email on in the
portal, for 24 hours at most.

| Variable                              | Default | Meaning                                                                                |
| ------------------------------------- | ------- | -------------------------------------------------------------------------------------- |
| `STAGING_LIVE_EMAIL`                  | `false` | `true` marks a staging server and shows the control; refused with a live Paystack key  |
| `STAGING_LIVE_SMTP_HOST`, `_PORT`     | —, 587  | The provider's SMTP server for real copies; without it the control cannot be turned on |
| `STAGING_LIVE_SMTP_SECURE`            | `false` | `true` for implicit TLS on 465; otherwise STARTTLS is required                         |
| `STAGING_LIVE_SMTP_USER`, `_PASSWORD` | —       | Provider credentials                                                                   |
| `STAGING_LIVE_MAIL_FROM`              | —       | Sender of real sign-up and password emails; required with a host                       |

### Campaign delivery (worker; the API reads the provider and rate)

| Variable                                                       | Default   | Meaning                                                                                                                            |
| -------------------------------------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `DELIVERY_PROVIDER`                                            | `smtp`    | `smtp` or `ses`                                                                                                                    |
| `DELIVERY_SMTP_HOST`, `_PORT`, `_SECURE`, `_USER`, `_PASSWORD` | —         | The relay for campaigns (may be the same as platform email)                                                                        |
| `DELIVERY_BOUNCE_ADDRESS`                                      | —         | Bounce mailbox for the relay (ADR-0031): envelope senders become `local+token@domain`. With `DELIVERY_BOUNCE_IMAP_URL` only        |
| `DELIVERY_BOUNCE_IMAP_URL`                                     | —         | `imaps://user:password@host/mailbox` of that mailbox, read every 5 minutes (`imap://` refused in production)                       |
| `SES_REGION`, `SES_CONFIGURATION_SET`                          | —         | For `DELIVERY_PROVIDER=ses` or `MAIL_TRANSPORT=ses` (the region); credentials from `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` |
| `DELIVERY_RATE_PER_SECOND`                                     | 10        | Messages per second across all campaigns: stay within the provider's rate                                                          |
| `DELIVERY_CONCURRENCY`, `DELIVERY_BATCH_SIZE`                  | 4, 50     | Parallel sends and recipients claimed per batch                                                                                    |
| `SENDING_DOMAIN_POLICY`                                        | `require` | Only `require` is allowed in production (verified, DKIM-signed domains)                                                            |
| `SENDING_SPF_INCLUDE`                                          | —         | The provider's SPF include, checked on domain pages                                                                                |
| `EMAIL_SOCIAL_ICON_BASE_URL`                                   | —         | Another place for the social icons, `https://…/`; Mailora serves its own by default (AUD-092)                                      |

### Worker tuning

| Variable                                            | Default | Meaning                                            |
| --------------------------------------------------- | ------- | -------------------------------------------------- |
| `WORKER_DB_POOL_MAX`, `WORKER_QUEUE_POOL_MAX`       | 3, 2    | Database connections for jobs and for the queue    |
| `WORKER_POLL_INTERVAL_SECONDS`                      | 2       | How often queues are polled                        |
| `WORKER_SHUTDOWN_TIMEOUT_SECONDS`                   | 30      | Time running jobs get on stop (Compose waits 40 s) |
| `AUTOMATION_CONCURRENCY`, `AUTOMATION_POLL_SECONDS` | 2, 10   | Automation steps in parallel, and polling          |

### Billing (API and worker)

| Variable                                                   | Default                        | Meaning                                                           |
| ---------------------------------------------------------- | ------------------------------ | ----------------------------------------------------------------- |
| `BILLING_PROVIDER`                                         | `fake` (refused in production) | `paystack`                                                        |
| `PAYSTACK_SECRET_KEY`                                      | —                              | `sk_live_…`; also verifies Paystack webhooks                      |
| `PAYSTACK_ALLOW_TEST_KEY`                                  | `false`                        | `true` only on a staging site with `sk_test_…`                    |
| `BILLING_VAT_RATE`                                         | 0                              | VAT included in prices (0.15 once VAT-registered in South Africa) |
| `BILLING_SELLER_NAME`, `_ADDRESS`, `_VAT_NUMBER`, `_EMAIL` | `Mailora`, —                   | Seller details on invoices                                        |

**Countries in reports (ADR-0033).** Download DB-IP's free "IP to Country Lite" CSV into
`deploy/geoip/` (mounted read-only in the API at `/var/lib/mailora/geoip`) and set
`GEOIP_COUNTRY_DB=/var/lib/mailora/geoip/dbip-country-lite.csv.gz`:

```bash
cd /opt/mailora/deploy
# Downloaded beside the live file, checked, then moved over it in one step.
curl -fsSL -o geoip/dbip-country-lite.csv.gz.new \
  "https://download.db-ip.com/free/dbip-country-lite-$(date -u +%Y-%m).csv.gz"
gzip -t geoip/dbip-country-lite.csv.gz.new && mv geoip/dbip-country-lite.csv.gz.new geoip/dbip-country-lite.csv.gz
docker compose up -d api        # the first time, after setting GEOIP_COUNTRY_DB
docker compose restart api      # each later update (the container's settings did not change)
```

`deploy/geoip/` is in the repository (empty), owned by the `mailora` user. DB-IP publishes a new
file each month; repeat the download and restart the API to use it. The API refuses to start if
the file is set but cannot be read, and refuses a file that is not the country file (a line with
other than three columns, such as the city file's). The data is licensed CC BY 4.0: Mailora
shows "IP geolocation by DB-IP" wherever countries appear. Only the country is kept, never the
address.

### Background exports (API and worker, ADR-0025)

| Variable             | Default                                    | Meaning                                                                                       |
| -------------------- | ------------------------------------------ | --------------------------------------------------------------------------------------------- |
| `EXPORT_STORAGE`     | `disk`                                     | `disk` (the `exports` volume, never served by Nginx) or `s3`                                  |
| `EXPORT_STORAGE_DIR` | `.data/exports` (compose: the volume path) | Where `disk` keeps files; builds write their work files here (in `.work`) with either storage |
| `EXPORT_S3_BUCKET`   | —                                          | Required for `s3`: a **private** bucket, not the image bucket                                 |

With `s3`, the bucket uses the image library's region, endpoint and credentials (`IMAGE_S3_*`
below); the key also needs `s3:GetObject` and `s3:ListBucket` on it. Mailora sets no ACL and
downloads go through the API, so keep the bucket private. The configuration refuses the image
bucket, which is public. Files are kept 7 days. Turn versioning off on the bucket (or add a
lifecycle rule that expires non-current versions within a day), or deleted exports stay in it.

Builds stop when the exports volume has less than 1 GB free, and each file is at most 512 MB; each
member keeps at most 10 exports. In Compose the volume is on the host's disk, beside the database.

### Image library (API and worker, ADR-0022)

| Variable                                               | Default                                   | Meaning                                                                                             |
| ------------------------------------------------------ | ----------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `IMAGE_STORAGE`                                        | `disk`                                    | `disk` (the `images` volume, served by Nginx at `/i/`) or `s3`                                      |
| `IMAGE_STORAGE_DIR`                                    | `.data/images` (compose: the volume path) | Where `disk` keeps files                                                                            |
| `IMAGE_PUBLIC_BASE_URL`                                | `APP_ORIGIN` + `/i`                       | Address images are linked at, without a trailing slash; required for `s3` (the bucket's or a CDN's) |
| `IMAGE_S3_BUCKET`                                      | —                                         | Required for `s3`                                                                                   |
| `IMAGE_S3_REGION`                                      | `us-east-1`                               | The bucket's region (`auto` for Cloudflare R2)                                                      |
| `IMAGE_S3_ENDPOINT`                                    | AWS                                       | Another provider's S3 endpoint, e.g. `https://<account>.r2.cloudflarestorage.com`                   |
| `IMAGE_S3_FORCE_PATH_STYLE`                            | `false`                                   | `true` for MinIO and others without bucket subdomains                                               |
| `IMAGE_S3_ACCESS_KEY_ID`, `IMAGE_S3_SECRET_ACCESS_KEY` | — (the SDK's own credentials chain)       | Both or neither; the key needs `s3:PutObject` and `s3:DeleteObject` on the bucket only              |

With `s3`, the bucket must serve its objects publicly (a public-read bucket policy on `GetObject`,
or a CDN in front of it); Mailora sets no ACL. Switching from `disk` to `s3` later does not move
files: copy the volume into the bucket with the same keys first (`aws s3 sync
/var/lib/mailora/images s3://<bucket>/`, or `rclone`), because the library links every image at the
new address. Emails already sent keep linking `APP_ORIGIN/i/…`, so keep the volume mounted in Nginx
as well.

## Changing a setting

Edit `deploy/mailora.env`, then recreate the two containers (a restart does not reread an env file):

```bash
cd /opt/mailora/deploy && docker compose up -d api worker
```
