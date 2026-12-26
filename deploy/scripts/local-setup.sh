#!/usr/bin/env bash
# Creates deploy/local/ for checking the production stack on a workstation
# (compose.local.yaml): a throwaway CA, certificates for localhost and Mailpit,
# random passwords and secrets. Never use these files on a server.
set -euo pipefail
cd "$(dirname "$0")/.."
dir=local
mkdir -p "$dir/letsencrypt/live/localhost" "$dir/www" "$dir/mailpit"
umask 077

if [[ ! -f "$dir/ca.pem" ]]; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj "/CN=Mailora local CA" \
    -keyout "$dir/ca-key.pem" -out "$dir/ca.pem" 2>/dev/null
fi
sign() { # name, subjectAltName, key out, cert out
  openssl req -newkey rsa:2048 -nodes -subj "/CN=$1" -keyout "$3" -out "$dir/$1.csr" 2>/dev/null
  printf 'subjectAltName=%s\nextendedKeyUsage=serverAuth\n' "$2" > "$dir/$1.ext"
  openssl x509 -req -in "$dir/$1.csr" -CA "$dir/ca.pem" -CAkey "$dir/ca-key.pem" -CAcreateserial \
    -days 30 -extfile "$dir/$1.ext" -out "$4" 2>/dev/null
  rm -f "$dir/$1.csr" "$dir/$1.ext"
}
sign localhost "DNS:localhost,IP:127.0.0.1" \
  "$dir/letsencrypt/live/localhost/privkey.pem" "$dir/letsencrypt/live/localhost/fullchain.pem"
sign mailpit "DNS:mailpit" "$dir/mailpit/mailpit-key.pem" "$dir/mailpit/mailpit.pem"
# Containers run as other users: the certificates must be readable, the CA key need not be.
chmod 644 "$dir/ca.pem" "$dir/mailpit/"*.pem "$dir/letsencrypt/live/localhost/"*.pem
chmod 755 "$dir" "$dir/mailpit" "$dir/letsencrypt" "$dir/letsencrypt/live" "$dir/letsencrypt/live/localhost" "$dir/www"

hex() { openssl rand -hex 24; }
if [[ ! -f "$dir/compose.env" ]]; then
  cat > "$dir/compose.env" <<ENV
MAILORA_SERVER_NAME=localhost
MAILORA_ENV_FILE=local/mailora.env
MAILORA_HTTP_PORT=8081
MAILORA_HTTPS_PORT=8443
POSTGRES_SUPERUSER_PASSWORD=$(hex)
MAILORA_OWNER_PASSWORD=$(hex)
MAILORA_APP_PASSWORD=$(hex)
ENV
fi
if [[ ! -f "$dir/mailora.env" ]]; then
  cat > "$dir/mailora.env" <<ENV
NODE_ENV=production
LOG_LEVEL=info
APP_ORIGIN=https://localhost:8443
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
ENV
fi
echo "deploy/local is ready. From deploy/:"
echo "  docker compose --env-file local/compose.env -f compose.yaml -f compose.local.yaml up -d --build"
