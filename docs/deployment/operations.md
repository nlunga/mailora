# Operations

Day-to-day running of a deployment. Commands run in `/opt/mailora/deploy` as the `mailora` user.
Steps marked _verified_ were run end to end against the production stack on a workstation on
2026-12-26 (`deploy/compose.local.yaml`).

## Backups

_Verified._ `deploy/scripts/backup.sh` takes a `pg_dump` custom-format file as `mailora_owner`
(it bypasses row-level security, so every organisation's rows are included), checks that it reads
back with `pg_restore --list`, writes it to `deploy/backups/` (mode 700, files 600), and deletes
backups older than `MAILORA_BACKUP_KEEP_DAYS` (default 14).

_Verified on the local production stack (slice 11b): an image uploaded through Nginx, backed up, deleted (file removed by the worker within 30 s), then restored with its file._ Image-library files (ADR-0022) are on the `images` volume, not in the database: the script
archives them right after the dump as `mailora-<time>.images.tar.gz`, checks that it lists, and
keeps and copies it like the dump. The dump is copied off the server first, so a problem with the
archive never costs you the database backup. The archive is made in a one-off container (the API
need not be running); files being written are left out, and a file deleted or changed while it is
read is a warning, not a failure. If archiving fails, the script exits non-zero after saying the dump
is good. With `IMAGE_STORAGE=s3` the archive is empty; turn on the
bucket's versioning or the provider's backups instead.

```bash
deploy/scripts/backup.sh
# backup: backups/mailora-20261226T104012Z.dump (460K)
# backup: backups/mailora-20261226T104012Z.images.tar.gz (2.1M)
```

Daily at 02:15, with a copy off the server (cron of the `mailora` user):

```cron
15 2 * * * MAILORA_BACKUP_COPY_CMD="/home/mailora/bin/copy-backup" /opt/mailora/deploy/scripts/backup.sh >> /home/mailora/backup.log 2>&1
```

`MAILORA_BACKUP_COPY_CMD` is run with each new file (the dump, then the images archive) as its
argument after a good backup. Encrypt
before the file leaves the server. An example with [age](https://age-encryption.org) (`sudo apt
install age`; keep the private key **off** the server, with the env files) and any S3-compatible
storage through the AWS CLI (`/home/mailora/bin/copy-backup`, `chmod 700`):

```bash
#!/bin/sh
set -eu
# The public key only: the server can encrypt but not decrypt.
recipient="age1..."
age -r "$recipient" -o "$1.age" "$1"
aws s3 cp "$1.age" "s3://my-mailora-backups/$(basename "$1").age" --storage-class STANDARD_IA
rm -f "$1.age"
```

To restore from such a copy: `age -d -i key.txt -o mailora-….dump mailora-….dump.age`.

What a backup does **not** contain: `deploy/.env` and `deploy/mailora.env`. Keep them (above all
`DATA_ENCRYPTION_KEY`) in a password manager. What it does contain: every tenant's data and the
administrators' TOTP secrets, so store backups encrypted and with restricted access (AUD-302).

Check the backups weekly: the newest file exists, its size is in line with earlier ones, and the
copy arrived off the server. Try a restore at least every quarter.

## Restore

_Verified:_ a backup was restored into a newly created database volume. Every table's row count
matched, the app role's restrictions and row-level security were intact, the old password signed
in, and an administrator's TOTP code from before the backup opened the portal.

**On the same server:**

```bash
deploy/scripts/restore.sh deploy/backups/mailora-20261226T104012Z.dump --yes
```

What the script does (_verified_, including a damaged file):

1. Restores the backup into a separate database, `mailora_restore`, while the site keeps running.
   If that fails (a damaged or wrong file), it stops there: the live database and the site are
   unchanged.
2. Stops Nginx, the API and the worker, and swaps the databases: the current one is kept as
   `mailora_previous`, the restored one becomes `mailora`. Needs disk for a second copy. If the
   images archive with the same name (`….images.tar.gz`) is beside the dump, its files are added
   to the images volume as the API's own user (owners and modes in the archive are not applied);
   files already there are kept. Files added after the backup stay until the daily sweep finds that
   no image row has them and queues them for deletion. If extracting fails, the script says so and
   prints the command to re-run it.
3. Runs migrations (an older backup is brought up to the running version) and starts Nginx and the
   API. **The worker stays stopped.**

It then lists the work that would run again, because it was still pending when the backup was
taken: campaigns queued, sending, or scheduled for a time that has passed (or within the hour),
automations with runs in progress, and webhook deliveries not yet made. Recipients reached after
the backup are not marked as sent in it, so those campaigns would email them again; automation
steps and webhooks would repeat the same way. In the app, stop what should not run again: a
campaign's **Pause** (or **Unschedule** when scheduled), an automation's **Pause**, a webhook's
**Turn off** (Settings → Integrations). Then start the worker:

```bash
docker compose up -d worker
```

When all is well, free the disk the old copy uses:

```bash
docker compose exec postgres psql -U postgres -c 'DROP DATABASE mailora_previous'
```

If something fails after the swap, the script prints how to go back to `mailora_previous`.

**On a new server** (disaster recovery):

1. Follow [Single VPS](single-vps.md) steps 1–6, with the **same** `deploy/.env` and
   `deploy/mailora.env` as before (same `DATA_ENCRYPTION_KEY` and `UNSUBSCRIBE_SECRET`).
2. `docker compose build && docker compose up -d postgres` (creates the roles on first start).
3. Copy the backup (the dump and its `.images.tar.gz`) to `deploy/backups/` and run `deploy/scripts/restore.sh <file> --yes`, then
   handle the listed campaigns and start the worker as above.
4. Point DNS at the new server, then get a certificate (step 8 of the guide).

After a restore, anything written since the backup is gone (up to a day with daily backups):
new contacts, unsubscribes and suppressions among them. Re-apply unsubscribes you know of (for
example from the provider's suppression list) before sending again.

## Updates

_Verified._ `deploy/scripts/update.sh`:

1. takes a backup;
2. keeps the running images as `:previous` for a rollback, but only while the running release is
   healthy, so running a failed update again never replaces a good `:previous` with a broken one;
3. pulls the base images at the digests the repository pins (`compose pull postgres`,
   `compose build --pull` for Node and Nginx), builds, runs migrations and restarts;
4. waits until the API, the worker and Nginx report healthy and a request through Nginx reaches the
   API.

Run it at least monthly even without a Mailora release, after updating the base images (below). A
newer PostgreSQL image (same major version, 18) restarts the database for a few seconds.

### Updating base images

The Node, Nginx, PostgreSQL and Certbot images are pinned by digest (AUD-311): `NODE_IMAGE` and
`NGINX_IMAGE` in the `Dockerfile`, the `postgres` default and the `certbot` image in
`deploy/compose.yaml`. Two builds of the same commit therefore use the same images, and a security
fix arrives only when someone moves a pin. Once a month, on a workstation:

```bash
for i in node:22-bookworm-slim nginx:1.29-alpine postgres:18-alpine certbot/certbot:v5.12.1; do
  printf '%s ' "$i"; docker buildx imagetools inspect "$i" | grep -m1 '^Digest:'
done
```

Replace each `@sha256:…` with the new digest (keep the tag in front, for reading), run
`npm run check` and the local Compose stack, commit, and then run the update on the server. To try
an image without changing the repository, set `MAILORA_POSTGRES_IMAGE`, or pass
`--build-arg NODE_IMAGE=…`.

```bash
cd /opt/mailora
git fetch && git log --oneline HEAD..origin/main   # read what is coming
git pull
deploy/scripts/update.sh
# healthy: api, worker, nginx, and the API through Nginx
# update: done (b78be3f)
```

Downtime is the seconds the API takes to restart (requests in flight are drained for up to 10 s;
running jobs get 30 s). Building happens before anything is stopped.

**Migrations** run in the one-shot `migrate` container before the API and worker start. They are
written expand-then-contract: a release only adds (columns, tables, functions) or changes in ways
the previous release still works with; removing what the old code used waits for a later release.
That is what makes rollback without a database restore safe.

Migration 0038 (step-history retention and webhook erasure) builds an index on
`automation_runs` and rewrites the webhook deliveries of the last 30 days to record their contact.
On a large installation that takes a while and holds up automation runs and webhook sending until
it ends, so run that update at a quiet time. The first hourly cleanups afterwards clear the backlog
of old step details, up to 100,000 runs an hour.

Migrations 0039 (shared rate limits, two-factor requirement) and 0040 (email-change undo) are
quick: they add a column with a default, an unlogged table and functions.

Migration 0051 (countries, ADR-0033) is quick too: it adds nullable columns and a check that is
not validated against existing rows (all of them have no country), so `email_events` is not
scanned. The recording function gains an optional argument, so the previous release keeps
recording opens and clicks during the update and after a rollback.

## Rotating the data encryption key

`DATA_ENCRYPTION_KEY` seals DKIM keys, webhook secrets and saved card authorizations (ADR-0034).
To replace it:

1. `openssl rand -base64 32` for the new key.
2. In `deploy/mailora.env`, move the current value to `DATA_ENCRYPTION_KEY_PREVIOUS` and put the
   new key in `DATA_ENCRYPTION_KEY`. Store both in the password manager.
3. `docker compose up -d api worker`, then check that every `api` and `worker` container was
   recreated (`docker compose ps`: their start times are after the change). A process still on
   the old settings would keep sealing under the old key.
4. The worker seals every stored secret again at start, then hourly. Watch its log:

   ```bash
   docker compose logs --since 10m worker | grep -E 'data key|no configured data key'
   ```

   Act only on a line logged after step 3. `every stored secret uses the current data key` means
   it is done. `stored secrets that no configured data key opens` lists `table:id` values that
   neither key opens (restored from an older backup, for example): find the key they were sealed
   with, or recreate those secrets (a new DKIM key for the domain, a new webhook secret); until
   then, keep the previous key.

5. Take a backup, then remove `DATA_ENCRYPTION_KEY_PREVIOUS` and `docker compose up -d api worker`.
   Keep the old key with any backup taken before this step.

Key ids include `APP_ORIGIN` (AUD-579). Upgrading to a release that scopes them, or changing
`APP_ORIGIN`, in the middle of a rotation is safe: values written under the old ids still open, and
the reseal seals them again, so its remaining count rises once before it falls.

**After a leak.** Rotating protects what is sealed from now on; it does not undo a leak. If the key
leaked together with the database or a backup, the secrets themselves are exposed: also give each
sending domain a new DKIM key, rotate every webhook secret, and ask customers to save their card
again. Keep the previous key configured for as short a time as possible: while it is, someone who
holds it and can write to the database could plant values that the worker carries over.

**A DKIM key rotation in progress** (ADR-0035) during a rollback to a release before it: the
older release's reseal job does not know the next-key column, so a data key rotation's remaining
count stays above zero until that DKIM rotation is cancelled or finishes.

**Rollbacks during a rotation** are not possible: the previous release does not know the new key
(and cannot read the new `v2.` format). Once a rotation has run, a release from before ADR-0034
can no longer be rolled back to at all, since resealed values use that format. Outside a rotation
Mailora keeps writing the older format, so an ordinary rollback is unaffected.

## Rollbacks

_Verified._ After an update, `deploy/scripts/rollback.sh` puts the `:previous` images back into
service and waits for health. The replaced images are kept as `:rolled-back`.

```bash
cd /opt/mailora
git checkout <previous commit>    # the compose and Nginx files of the release you return to
deploy/scripts/rollback.sh
```

Check out the previous commit first: a release can change `deploy/compose.yaml` together with the
images (the verification run found exactly this: a new health check path that the older image did
not serve). Return to `main` with `git checkout main` once the next release is ready.

If the release must be undone **with** its data changes, restore the backup `update.sh` took just
before it (`deploy/scripts/restore.sh`), accepting the loss of anything written since.

## Workers and scheduled jobs

The `worker` container runs every background job on PostgreSQL (pg-boss, ADR-0002). Schedules are
created by the worker itself; there is nothing to add to cron for them:

| Job                                                         | Schedule                                    | Does                                                           |
| ----------------------------------------------------------- | ------------------------------------------- | -------------------------------------------------------------- |
| `automations.tick`, `automations.sweep`                     | every minute (and nudged every few seconds) | Moves automation runs forward; date and activity triggers      |
| `webhooks.tick`                                             | every minute (and nudged)                   | Sends outbound webhooks                                        |
| `analytics.rollup`                                          | every 5 minutes                             | Dashboard figures                                              |
| `platform.monitor`                                          | every 5 minutes                             | Resource snapshot, warnings, admin alert emails                |
| `billing.tick`                                              | every 5 minutes                             | Subscription syncs, grace periods, expired checkouts           |
| `maintenance.session-cleanup`                               | hourly at :17                               | Expired sessions and tokens; old logs; sending-domain checks   |
| `maintenance.audience-counts`                               | every minute                                | Folds audience count changes into the totals (ADR-0021)        |
| `maintenance.storage-cleanup`                               | every minute                                | Deletes the files of deleted images (ADR-0022)                 |
| `maintenance.storage-sweep`                                 | daily 03:41                                 | Queues image files over a day old that no image has (ADR-0022) |
| `campaigns.dispatch`, `campaigns.deliver`                   | when a campaign is scheduled or sent        | Delivery in ~30-second slices                                  |
| `email.platform`, `contacts.import`, `campaigns.test-email` | on request                                  | Platform email, imports, test emails                           |

One worker is right for a single small server. `DELIVERY_RATE_PER_SECOND` applies per worker
process, so a second worker would double the sending rate ([Scaling](scaling.md)).

The only cron jobs on the host are the backup and the certificate renewal
([Single VPS](single-vps.md)).

## Monitoring

- **External (required):** an uptime monitor on `https://<domain>/api/health/ready` (API and
  database; 503 if the database does not answer) and `https://<domain>/api/health/worker` (503 when
  no worker has reported in two minutes). Every minute or two is enough.
- **Admin portal:** `/admin/monitoring` shows host memory, disk and load, database connections and
  size, queues, workers, sending health and server errors, refreshed every 15 s; warnings are
  emailed to administrators at most every 6 hours each (ADR-0017).
- **On the server:**

  ```bash
  docker compose ps                      # state and health
  docker stats --no-stream               # memory and CPU per container, against its limit
  df -h / && docker system df            # disk, and what Docker uses
  ```

## Logs

Containers log to Docker's `local` driver, rotated at 10 MB × 5 files per container, so logs
cannot fill the disk. The API and worker write JSON lines (pino); Nginx one line per request;
PostgreSQL slow statements (over 500 ms), lock waits and checkpoints.

```bash
docker compose logs -f --tail 100 api worker      # follow
docker compose logs --since 1h worker | grep '"level":50'   # errors in the last hour
docker compose logs postgres | grep 'duration:'   # slow statements
```

Logs carry no secrets: request logs have no bodies, no cookies and no query strings (Nginx and the
API both drop them, because password-reset and verification links carry tokens there), and Nginx
replaces the tokens in unsubscribe, form-confirmation and tracking paths with `[token]`. Client
addresses do appear, in Nginx's access log and in audit records. For longer retention, ship logs off the server with any collector that reads
Docker logs; Mailora needs nothing extra.

## Database maintenance

Autovacuum is on (`deploy/postgres/postgresql.conf`). Check the largest tables now and then:

```bash
docker compose exec postgres psql -U postgres -d mailora -c "
  select relname, pg_size_pretty(pg_total_relation_size(oid)) as size
  from pg_class where relkind = 'r' order by pg_total_relation_size(oid) desc limit 10;"
```

`campaign_recipients`, `contact_events` and `automation_run_steps` grow with sending; old request
logs, sessions, platform errors and finished webhook deliveries are purged by the hourly cleanup,
as are the step details of automation runs that finished more than 90 days ago.

### Audience counts

The audience list's counts are kept by database triggers (ADR-0021). Only a change made around them
(manual SQL on memberships, `TRUNCATE`, disabled triggers) can make them wrong; a negative figure is
shown as zero and logged as `negative audience count`. To recount, for all organisations or one:

```bash
docker compose run --rm migrate node dist/db/rebuild-counts.js [organisation-id]
```

It takes about 150 ms per 150,000 memberships and is safe while the application runs.

### Country database

Countries in reports come from DB-IP's Lite file (ADR-0033). Once a month, download the new file,
check it and move it over the old one, then `docker compose restart api` (the commands are in
[Environment](./environment.md#api); `up -d` alone does not reload it). The log line
`country database loaded` gives its number of ranges. If the API will not start after an update,
the file is not a complete country file: download it again, or unset `GEOIP_COUNTRY_DB` to start
without countries.

Countries are kept per open and click with its time, like the device and mail app: pseudonymous
data about a recipient, removed with the campaign or the contact. On a very small campaign a
country total can point to one person. Behind a CDN, set `TRUST_PROXY` so the API sees the
reader's address, or every country will be the CDN's.

### Image files

Deleted images' files are removed by the worker within a minute (ADR-0022). A file the store could
not delete is retried with growing delays, then left after 20 attempts. To see what is waiting or
stuck:

```bash
docker compose exec postgres psql -U mailora_owner -d mailora -c \
  "select storage_key, attempts, next_attempt_at, last_error from storage_deletions order by queued_at limit 20"
```

Rows with `next_attempt_at = 'infinity'` gave up: fix the cause (for S3, the key's permission to
delete), then `update storage_deletions set attempts = 0, next_attempt_at = now() where
next_attempt_at = 'infinity'`.

A file with no image row (the API stopped between storing a file and saving its row, or files added
after a backup that was then restored) is found by the daily `maintenance.storage-sweep` and queued
the same way; the worker logs how many. A queued key that has an image row again is dropped, never
deleted.

The images volume grows with the plans' storage limits; the admin monitor's disk figure includes it.
