#!/usr/bin/env bash
# Certificates for customers' tracking domains (ADR-0037). Run hourly from cron.
#
# Asks Let's Encrypt for a certificate for each tracking domain whose DNS record
# the worker has found, then has Nginx serve it. Hosts that already have one are
# left alone (certbot renew keeps them valid), and a host is never removed here:
# links in emails already sent still point at it.
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck source=deploy/scripts/lib.sh
source scripts/lib.sh

# Let's Encrypt limits new orders and failures: a few per run, in random order
# so hosts that keep failing cannot hold up the others.
MAX_PER_RUN="${MAX_PER_RUN:-10}"

hosts="$(compose exec -T postgres psql -v ON_ERROR_STOP=1 -X -q -At -U postgres -d mailora -c \
  "select tracking_host from sending_domains
   where dkim_status = 'verified' and tracking_status in ('awaiting_certificate', 'live')
   group by tracking_host order by random()" < /dev/null)"

tried=0 added=0 failed=0
for host in $hosts; do
  [[ "$host" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] || continue
  if compose exec -T nginx test -f "/etc/letsencrypt/live/track-$host/fullchain.pem" < /dev/null; then
    continue
  fi
  [[ "$tried" -lt "$MAX_PER_RUN" ]] || break
  tried=$((tried + 1))
  if compose run --rm -T certbot certonly --webroot -w /var/www/certbot --non-interactive \
    --cert-name "track-$host" -d "$host" --quiet < /dev/null; then
    added=$((added + 1))
    echo "tracking-certs: certificate for $host"
  else
    failed=$((failed + 1))
    echo "tracking-certs: no certificate for $host yet; tried again at the next run" >&2
  fi
done

if [[ "$added" -gt 0 ]]; then
  compose exec -T nginx /docker-entrypoint.d/40-mailora-site.sh < /dev/null
  compose exec -T nginx nginx -t -q < /dev/null
  compose exec -T nginx nginx -s reload < /dev/null
fi
[[ "$failed" -eq 0 ]]
