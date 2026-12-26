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
