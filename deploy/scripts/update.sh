#!/usr/bin/env bash
# Updates Mailora to the checked-out code (ADR-0018):
#   1. backs up the database,
#   2. keeps the running images as :previous (for rollback.sh), but only while
#      the running release is healthy, so a failed update run again never
#      replaces a good :previous with a broken one,
#   3. pulls the base images at their pinned digests (Node, Nginx, PostgreSQL),
#      builds new images, applies migrations, restarts, and waits for health.
#
#   git pull && deploy/scripts/update.sh
#
# Migrations must stay compatible with the previous release (expand, then
# contract in a later release), so that rollback.sh needs no database restore.
# A newer PostgreSQL image restarts the database for a few seconds.
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck source=deploy/scripts/lib.sh
source scripts/lib.sh

./scripts/backup.sh

api_health="$(health_of api)"
web_health="$(health_of nginx)"
if [[ "$api_health" == healthy && "$web_health" == healthy ]]; then
  for service in api nginx; do
    id="$(container_of "$service")"
    ref="$(docker inspect -f '{{.Config.Image}}' "$id")"
    image_id="$(docker inspect -f '{{.Image}}' "$id")"
    docker tag "$image_id" "$(repo_of "$ref"):previous"
  done
  echo "update: running release kept as :previous"
elif [[ "$api_health" == none && "$web_health" == none ]]; then
  echo "update: nothing running yet; no :previous kept (first install)"
else
  echo "update: the running release is not healthy (api: $api_health, nginx: $web_health);" >&2
  echo "update: keeping the existing :previous images rather than replacing them." >&2
fi

compose pull --quiet postgres
compose build --pull
compose up -d --remove-orphans
./scripts/wait-healthy.sh
echo "update: done ($(git -C .. rev-parse --short HEAD 2>/dev/null || echo 'unknown commit'))"
