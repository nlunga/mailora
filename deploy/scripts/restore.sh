#!/usr/bin/env bash
# Restores a backup made by backup.sh into this stack's database (ADR-0018).
#
#   deploy/scripts/restore.sh deploy/backups/mailora-20261226T020000Z.dump --yes
#
# 1. The backup is restored into a separate database, mailora_restore, while
#    the site keeps running. If that fails, the live database is untouched.
# 2. Only then are Nginx, the API and the worker stopped, and the databases
#    swapped: the current one is kept as mailora_previous (an instant undo;
#    the script prints how), the restored one becomes mailora.
# 3. Migrations bring an older backup up to the running version, and the site
#    starts again. The worker stays stopped: the script lists the campaigns,
#    automations and webhook deliveries that would run again, and you start the
#    worker once you have dealt with them (docs/deployment/operations.md#restore).
#
# Image files (ADR-0022): when mailora-<time>.images.tar.gz sits beside the
# dump, its files are added to the images volume while the site is stopped.
# Files already there are kept (an image file is never changed in place).
#
# Disk: needs room for a second copy of the database while it runs.
# Restore into a fresh stack (new server): start postgres only
# (docker compose up -d postgres), then run this. The roles must exist: the
# postgres container creates them on its first start from deploy/.env.
set -euo pipefail
cd "$(dirname "$0")/.."
file="${1:-}"
confirm="${2:-}"
# shellcheck source=deploy/scripts/lib.sh
source scripts/lib.sh
psql_su() { compose exec -T postgres psql -v ON_ERROR_STOP=1 -X -q -U postgres "$@"; }

if [[ -z "$file" || ! -f "$file" ]]; then
  echo "usage: $0 <backup.dump> --yes" >&2
  exit 2
fi
if [[ "$confirm" != "--yes" ]]; then
  echo "This replaces the current Mailora database with $file" >&2
  echo "(the current one is kept as mailora_previous). Run again with --yes to go ahead." >&2
  exit 2
fi

# The table of contents reads (catches most damaged files; the full restore
# below is the real check).
compose exec -T postgres pg_restore --list < "$file" > /dev/null
echo "restore: backup's table of contents reads correctly"

# --- 1. Restore beside the live database --------------------------------------
images="${file%.dump}.images.tar.gz"
stage="staging"
on_exit() {
  status=$?
  [[ $status -eq 0 ]] && return
  case "$stage" in
    staging)
      echo "restore: FAILED while restoring into mailora_restore." >&2
      echo "restore: the live database and the site are unchanged." >&2
      psql_su -d postgres -c 'DROP DATABASE IF EXISTS mailora_restore WITH (FORCE);' || true
      ;;
    swapping)
      echo "restore: FAILED while swapping databases. Nginx, the API and the worker are stopped." >&2
      echo "restore: see which databases exist:  docker compose exec postgres psql -U postgres -l" >&2
      echo "restore: the old data is in mailora (not yet renamed) or mailora_previous." >&2
      ;;
    images)
      echo "restore: FAILED while adding the image files. The restored data is live in mailora;" >&2
      echo "restore: the data from before is in mailora_previous. Nginx, the API and the worker are stopped." >&2
      echo "restore: files already extracted are kept. Fix the problem and re-run only the extraction:" >&2
      echo "  docker compose run --rm --no-deps -T --entrypoint tar api -xzf - -C /var/lib/mailora/images < $images" >&2
      echo "restore: then: docker compose run --rm -T migrate && docker compose up -d nginx api" >&2
      ;;
    migrating)
      echo "restore: FAILED after the swap (migrations or start-up). The restored data is in mailora;" >&2
      echo "restore: the data from before the restore is in mailora_previous. To go back to it:" >&2
      echo "  docker compose stop nginx api worker" >&2
      echo "  docker compose exec postgres psql -U postgres -c 'DROP DATABASE mailora WITH (FORCE)' -c 'ALTER DATABASE mailora_previous RENAME TO mailora'" >&2
      echo "  docker compose up -d" >&2
      ;;
  esac
}
trap on_exit EXIT

psql_su -d postgres <<'SQL'
DROP DATABASE IF EXISTS mailora_restore WITH (FORCE);
CREATE DATABASE mailora_restore OWNER mailora_owner;
SQL
psql_su -d mailora_restore -c 'ALTER SCHEMA public OWNER TO mailora_owner; REVOKE ALL ON SCHEMA public FROM PUBLIC;'
compose exec -T postgres pg_restore -U mailora_owner -d mailora_restore --exit-on-error --no-owner --role=mailora_owner < "$file"
migrations="$(psql_su -d mailora_restore -At -c 'select count(*) from drizzle.__drizzle_migrations')"
if [[ "$migrations" -lt 1 ]]; then
  echo "restore: the restored database has no migration history; not a Mailora backup?" >&2
  exit 1
fi
echo "restore: data restored into mailora_restore ($migrations migrations recorded)"

# --- 2. Swap --------------------------------------------------------------------
stage="swapping"
compose stop nginx api worker 2>/dev/null || true
has_live="$(psql_su -d postgres -At -c "select count(*) from pg_database where datname = 'mailora'")"
psql_su -d postgres -c 'DROP DATABASE IF EXISTS mailora_previous WITH (FORCE);'
if [[ "$has_live" == "1" ]]; then
  psql_su -d postgres -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'mailora';" > /dev/null
  psql_su -d postgres -c 'ALTER DATABASE mailora RENAME TO mailora_previous;'
fi
psql_su -d postgres -c 'ALTER DATABASE mailora_restore RENAME TO mailora;'
echo "restore: restored data is now live; the data from before is kept as mailora_previous"

stage="images"
if [[ -f "$images" ]]; then
  # As the API's own (non-root) user: owners and modes in the archive are not
  # applied, and nothing is written outside the volume.
  compose run --rm --no-deps -T --entrypoint tar api \
    --no-same-owner --no-same-permissions -xzf - -C /var/lib/mailora/images < "$images"
  echo "restore: image files added from $images"
else
  echo "restore: no $images beside the dump; image files left as they are"
fi

# --- 3. Migrate and start the site, not the worker --------------------------------
stage="migrating"
compose run --rm -T migrate
compose up -d nginx api
stage="done"
echo "restore: site running; the worker is STOPPED."
echo
echo "Work that would run again when the worker starts (it was pending at backup time):"
psql_su -d mailora -At -F ' | ' <<'SQL' | sed 's/^/  /'
select 'campaign', o.name, c.name, c.status::text ||
       case when c.status = 'scheduled' then ' for ' || to_char(c.scheduled_at, 'YYYY-MM-DD HH24:MI TZ') else '' end
  from campaigns c join organisations o on o.id = c.organisation_id
 where c.status in ('queued', 'sending')
    or (c.status = 'scheduled' and c.scheduled_at <= now() + interval '1 hour')
union all
select 'automation', o.name, a.name, count(r.id) || ' runs in progress'
  from automations a join organisations o on o.id = a.organisation_id
  join automation_runs r on r.automation_id = a.id and r.status in ('active', 'waiting')
 where a.status = 'active'
 group by o.name, a.name
union all
select 'webhooks', o.name, e.url, count(d.id) || ' deliveries pending'
  from webhook_deliveries d join webhook_endpoints e on e.id = d.endpoint_id
  join organisations o on o.id = d.organisation_id
 where d.status = 'pending' and e.status = 'active'
 group by o.name, e.url
order by 1, 2, 3;
SQL
echo
echo "Campaigns, automation steps and webhooks that ran after the backup was taken will run"
echo "again. In the app, stop what should not: a campaign's Pause (or Unschedule when"
echo "scheduled), an automation's Pause, a webhook's Turn off (Settings > Integrations)."
echo "Then start the worker:"
echo "  docker compose up -d worker"
echo "When all is well, free the disk used by the old copy:"
echo "  docker compose exec postgres psql -U postgres -c 'DROP DATABASE mailora_previous'"
