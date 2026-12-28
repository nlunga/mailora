#!/bin/sh
# Picks the site config at container start (ADR-0018): HTTPS once the certificate
# for MAILORA_SERVER_NAME exists, HTTP only before that (so certbot can get one).
set -eu
: "${MAILORA_SERVER_NAME:?Set MAILORA_SERVER_NAME to the domain of the site}"
case "$MAILORA_SERVER_NAME" in
  *[!A-Za-z0-9.-]*) echo "MAILORA_SERVER_NAME must be a host name" >&2; exit 1 ;;
esac
cert="/etc/letsencrypt/live/${MAILORA_SERVER_NAME}/fullchain.pem"
if [ -f "$cert" ]; then
  template=/etc/nginx/mailora-templates/site-https.conf.template
  echo "mailora: HTTPS for ${MAILORA_SERVER_NAME}"
else
  template=/etc/nginx/mailora-templates/site-http.conf.template
  echo "mailora: no certificate yet for ${MAILORA_SERVER_NAME}; serving HTTP only"
fi
# Single quotes on purpose: envsubst takes the variable list literally.
# shellcheck disable=SC2016
envsubst '${MAILORA_SERVER_NAME}' < "$template" > /etc/nginx/conf.d/mailora.conf

# Customers' tracking domains (ADR-0037): one site per certificate named
# track-<host>, which deploy/scripts/tracking-certs.sh obtains.
sites=""
if [ -f "$cert" ]; then
  for dir in /etc/letsencrypt/live/track-*/; do
    [ -f "${dir}fullchain.pem" ] && [ -f "${dir}privkey.pem" ] || continue
    host="$(basename "$dir")"
    host="${host#track-}"
    case "$host" in
      *[!a-z0-9.-]* | "$MAILORA_SERVER_NAME") continue ;;
    esac
    # shellcheck disable=SC2016
    sites="${sites}$(TRACKING_HOST="$host" envsubst '${TRACKING_HOST}' < /etc/nginx/mailora-templates/tracking-host.conf.template)
"
  done
fi
printf '%s' "$sites" > /etc/nginx/conf.d/tracking-hosts.conf
