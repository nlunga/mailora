# shellcheck shell=bash
# Shared by the deploy scripts (sourced, not run).
# Extra docker compose arguments (e.g. for the local check) go in
# MAILORA_COMPOSE_ARGS; it holds several arguments, so it is split on purpose.
# shellcheck disable=SC2086
compose() { docker compose ${MAILORA_COMPOSE_ARGS:-} "$@"; }

# Container id of a running service, or nothing.
container_of() { compose ps -q "$1" 2>/dev/null | head -n 1; }

# The image name a running service was started from (e.g. mailora-app:latest,
# or a pinned MAILORA_APP_IMAGE), or the default when it is not running.
image_ref() {
  local service="$1" fallback="$2" id
  id="$(container_of "$service")"
  if [[ -n "$id" ]]; then
    docker inspect -f '{{.Config.Image}}' "$id"
  else
    echo "$fallback"
  fi
}

# The repository part of an image name: mailora-app:2026-12-26 -> mailora-app.
repo_of() {
  local ref="$1"
  if [[ "${ref##*/}" == *:* ]]; then echo "${ref%:*}"; else echo "$ref"; fi
}

health_of() {
  local id
  id="$(container_of "$1")"
  [[ -n "$id" ]] || { echo none; return; }
  docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}running{{end}}' "$id" 2>/dev/null || echo none
}
