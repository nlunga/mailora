#!/usr/bin/env bash
# Backs up the Mailora database (ADR-0018): a pg_dump custom-format file taken
# as mailora_owner (BYPASSRLS, so every tenant's rows are included), checked
# with pg_restore --list, kept for MAILORA_BACKUP_KEEP_DAYS days.
#
#   deploy/scripts/backup.sh                 # from anywhere; writes deploy/backups/
#   MAILORA_BACKUP_DIR=/srv/backups deploy/scripts/backup.sh
#
# Optional: MAILORA_BACKUP_COPY_CMD runs after a good backup with the file path
# as $1, to copy it off the server (e.g. rclone, aws s3 cp, scp).
# The dump does not contain deploy/.env or deploy/mailora.env: keep a copy of
# DATA_ENCRYPTION_KEY and UNSUBSCRIBE_SECRET somewhere safe as well, or the
# restored DKIM keys and webhook secrets cannot be opened.
#
# Extra docker compose arguments (e.g. for the local check) go in MAILORA_COMPOSE_ARGS.
set -euo pipefail
cd "$(dirname "$0")/.."
dir="${MAILORA_BACKUP_DIR:-backups}"
keep="${MAILORA_BACKUP_KEEP_DAYS:-14}"
# shellcheck source=deploy/scripts/lib.sh
source scripts/lib.sh

mkdir -p "$dir"
chmod 700 "$dir"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
file="$dir/mailora-$stamp.dump"
tmp="$file.partial"
trap 'rm -f "$tmp"' EXIT

umask 077
compose exec -T postgres pg_dump -U mailora_owner -d mailora --format=custom --compress=6 > "$tmp"
# pg_dump's exit status (set -e, pipefail) is the real guard; reading the table
# of contents also catches an empty file and most truncation.
compose exec -T postgres pg_restore --list < "$tmp" > /dev/null
mv "$tmp" "$file"
trap - EXIT
echo "backup: $file ($(du -h "$file" | cut -f1))"

find "$dir" -name 'mailora-*.dump' -type f -mtime +"$keep" -print -delete | sed 's/^/backup: removed old /'

if [[ -n "${MAILORA_BACKUP_COPY_CMD:-}" ]]; then
  # shellcheck disable=SC2086
  $MAILORA_BACKUP_COPY_CMD "$file"
  echo "backup: copied off the server"
fi
