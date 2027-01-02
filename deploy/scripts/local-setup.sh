#!/usr/bin/env bash
# Creates deploy/local/ for checking the production stack on a workstation
# (compose.local.yaml): a throwaway CA, certificates for localhost and Mailpit,
# random passwords and secrets. Never use these files on a public server.
# setup.sh sets the MAILORA_LOCAL_* values for a private staging server.
set -euo pipefail
cd "$(dirname "$0")/.."
dir=local
host="${MAILORA_LOCAL_HOST:-localhost}"
http_port="${MAILORA_LOCAL_HTTP_PORT:-8081}"
https_port="${MAILORA_LOCAL_HTTPS_PORT:-8443}"
days="${MAILORA_LOCAL_CERT_DAYS:-30}"
origin="https://$host"
[[ "$https_port" == 443 ]] || origin="$origin:$https_port"
mkdir -p "$dir/letsencrypt/live/$host" "$dir/www" "$dir/mailpit"
umask 077

# A new CA only when there is none, or it expires within a day.
if ! openssl x509 -checkend 86400 -noout -in "$dir/ca.pem" > /dev/null 2>&1; then
  openssl req -x509 -newkey rsa:2048 -nodes -days "$days" -subj "/CN=Mailora local CA" \
    -keyout "$dir/ca-key.pem" -out "$dir/ca.pem" 2>/dev/null
fi
sign() { # name, subjectAltName, key out, cert out
  openssl req -newkey rsa:2048 -nodes -subj "/CN=$1" -keyout "$3" -out "$dir/$1.csr" 2>/dev/null
  printf 'subjectAltName=%s\nextendedKeyUsage=serverAuth\n' "$2" > "$dir/$1.ext"
  openssl x509 -req -in "$dir/$1.csr" -CA "$dir/ca.pem" -CAkey "$dir/ca-key.pem" -CAcreateserial \
    -days "$days" -extfile "$dir/$1.ext" -out "$4" 2>/dev/null
  rm -f "$dir/$1.csr" "$dir/$1.ext"
}
sign "$host" "DNS:$host,DNS:localhost,IP:127.0.0.1" \
  "$dir/letsencrypt/live/$host/privkey.pem" "$dir/letsencrypt/live/$host/fullchain.pem"
sign mailpit "DNS:mailpit" "$dir/mailpit/mailpit-key.pem" "$dir/mailpit/mailpit.pem"
# Containers run as other users: the certificates must be readable, the CA key need not be.
chmod 644 "$dir/ca.pem" "$dir/mailpit/"*.pem "$dir/letsencrypt/live/$host/"*.pem
chmod 755 "$dir" "$dir/mailpit" "$dir/letsencrypt" "$dir/letsencrypt/live" "$dir/letsencrypt/live/$host" "$dir/www"

hex() { openssl rand -hex 24; }
if [[ ! -f "$dir/compose.env" ]]; then
  cat > "$dir/compose.env" <<ENV
MAILORA_SERVER_NAME=$host
MAILORA_ENV_FILE=local/mailora.env
MAILORA_HTTP_PORT=$http_port
MAILORA_HTTPS_PORT=$https_port
POSTGRES_SUPERUSER_PASSWORD=$(hex)
MAILORA_OWNER_PASSWORD=$(hex)
MAILORA_APP_PASSWORD=$(hex)
ENV
fi
if [[ ! -f "$dir/mailora.env" ]]; then
  cat > "$dir/mailora.env" <<ENV
NODE_ENV=production
LOG_LEVEL=info
APP_ORIGIN=$origin
UNSUBSCRIBE_SECRET=$(openssl rand -base64 48 | tr -d '\n')
DATA_ENCRYPTION_KEY=$(openssl rand -base64 32)
SENDING_DOMAIN_POLICY=require
MAIL_TRANSPORT=smtp
MAIL_FROM="Mailora <no-reply@localhost>"
SMTP_HOST=mailpit
SMTP_PORT=1025
SMTP_SECURE=false
DELIVERY_PROVIDER=smtp
DELIVERY_SMTP_HOST=mailpit
DELIVERY_SMTP_PORT=1025
DELIVERY_SMTP_SECURE=false
BILLING_PROVIDER=paystack
PAYSTACK_SECRET_KEY=sk_test_$(openssl rand -hex 12)
PAYSTACK_ALLOW_TEST_KEY=true
MONITOR_DISK_PATH=/
STAGING_LIVE_EMAIL=true
ENV
fi
echo "deploy/local is ready. From deploy/:"
echo "  docker compose --env-file local/compose.env -f compose.yaml -f compose.local.yaml up -d --build"
