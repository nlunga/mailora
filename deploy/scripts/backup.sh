#!/usr/bin/env bash
# Backs up the Mailora database (ADR-0018): a pg_dump custom-format file taken
# as mailora_owner (BYPASSRLS, so every tenant's rows are included), checked
# with pg_restore --list, kept for MAILORA_BACKUP_KEEP_DAYS days.
#
#   deploy/scripts/backup.sh                 # from anywhere; writes deploy/backups/
#   MAILORA_BACKUP_DIR=/srv/backups deploy/scripts/backup.sh
#
# Image-library files (ADR-0022) on the images volume go in a second file,
# mailora-<time>.images.tar.gz, taken just after the dump. With IMAGE_STORAGE=s3
# it is empty: back up the bucket with the provider's own tools.
#
# Optional: MAILORA_BACKUP_COPY_CMD runs after a good backup with each file's
# path as $1, to copy it off the server (e.g. rclone, aws s3 cp, scp).
# The dump does not contain deploy/.env or deploy/mailora.env: keep a copy of
# DATA_ENCRYPTION_KEY and UNSUBSCRIBE_SECRET somewhere safe as well, or the
# restored DKIM keys and webhook secrets cannot be opened. After a key rotation
# (ADR-0034), keep the old key too for as long as older dumps are kept: restoring
# one needs it in DATA_ENCRYPTION_KEY_PREVIOUS.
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
images="$dir/mailora-$stamp.images.tar.gz"
images_tmp="$images.partial"
trap 'rm -f "$tmp" "$images_tmp"' EXIT

umask 077
compose exec -T postgres pg_dump -U mailora_owner -d mailora --format=custom --compress=6 > "$tmp"
# pg_dump's exit status (set -e, pipefail) is the real guard; reading the table
# of contents also catches an empty file and most truncation.
compose exec -T postgres pg_restore --list < "$tmp" > /dev/null
mv "$tmp" "$file"
echo "backup: $file ($(du -h "$file" | cut -f1))"

copy_off() {
  if [[ -n "${MAILORA_BACKUP_COPY_CMD:-}" ]]; then
    # shellcheck disable=SC2086
    $MAILORA_BACKUP_COPY_CMD "$1"
    echo "backup: copied $1 off the server"
  fi
}
# The dump goes off the server before anything else can fail (AUD-424).
copy_off "$file"

find "$dir" \( -name 'mailora-*.dump' -o -name 'mailora-*.images.tar.gz' \) -type f -mtime +"$keep" -print -delete | sed 's/^/backup: removed old /'

# Files are written before their rows and deleted (by the worker) after them, so
# an archive taken after the dump has a file for every row in it, except an image
# deleted and cleaned up in the seconds between the two. The archive is made in
# a one-off container (the API need not be running); files being written (*.tmp)
# are left out, and a file deleted or changed while it is read is a warning, not
# a failure (GNU tar exit 1).
set +e
compose run --rm --no-deps -T --entrypoint tar api \
  --exclude='*.tmp' --ignore-failed-read --warning=no-file-changed --warning=no-file-removed \
  -C /var/lib/mailora/images -czf - . > "$images_tmp"
status=$?
set -e
if (( status > 1 )); then
  echo "backup: FAILED to archive the image files (tar exit $status); the database dump above is good" >&2
  exit 1
fi
tar -tzf "$images_tmp" > /dev/null
mv "$images_tmp" "$images"
trap - EXIT
echo "backup: $images ($(du -h "$images" | cut -f1))"
copy_off "$images"
