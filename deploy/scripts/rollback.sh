#!/usr/bin/env bash
# Puts the images kept by update.sh (:previous) back into service, under the
# names compose.yaml uses (mailora-app:latest, or a pinned MAILORA_APP_IMAGE).
# Run it from the previous release's checkout (git checkout <commit>), because a
# release can change compose.yaml together with the images.
#
# The database is not touched: migrations are written to be compatible with the
# previous release. If a release must be undone together with its data changes,
# restore the backup update.sh took (restore.sh) after rolling back.
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck source=deploy/scripts/lib.sh
source scripts/lib.sh

app_ref="$(image_ref api mailora-app:latest)"
web_ref="$(image_ref nginx mailora-web:latest)"
for ref in "$app_ref" "$web_ref"; do
  if ! docker image inspect "$(repo_of "$ref"):previous" > /dev/null 2>&1; then
    echo "rollback: no $(repo_of "$ref"):previous image (update.sh keeps one)" >&2
    exit 1
  fi
done
for ref in "$app_ref" "$web_ref"; do
  repo="$(repo_of "$ref")"
  docker tag "$ref" "$repo:rolled-back" 2>/dev/null || true
  docker tag "$repo:previous" "$ref"
done
# --no-build: use the retagged images as they are.
compose up -d --no-build --force-recreate api worker nginx
./scripts/wait-healthy.sh
echo "rollback: previous images running as $app_ref and $web_ref (the replaced ones are tagged :rolled-back)"
