#!/usr/bin/env bash
# Waits (up to 2 minutes) until the API, the worker and Nginx report healthy and
# a request through Nginx reaches the API's readiness check.
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck source=deploy/scripts/lib.sh
source scripts/lib.sh

through="no"
for _ in $(seq 1 60); do
  api="$(health_of api)"
  worker="$(health_of worker)"
  web="$(health_of nginx)"
  through="no"
  if compose exec -T nginx wget -q -O /dev/null http://127.0.0.1/nginx-health/api 2> /dev/null; then
    through="yes"
  fi
  if [[ "$api" == healthy && "$worker" == healthy && "$web" == healthy && "$through" == yes ]]; then
    echo "healthy: api, worker, nginx, and the API through Nginx"
    exit 0
  fi
  sleep 2
done
echo "not healthy after 2 minutes (api: $api, worker: $worker, nginx: $web, API through Nginx: $through)" >&2
echo "see: docker compose logs --tail 50 api worker nginx" >&2
exit 1
