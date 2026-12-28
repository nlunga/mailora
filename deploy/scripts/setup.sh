#!/usr/bin/env bash
# Sets up Mailora on a Debian or Ubuntu server that has nothing but git, or
# updates one it set up before (docs/deployment/server-setup.md).
#
# As root (or with sudo):
#   setup.sh staging [OPTIONS]
#   setup.sh production --host mail.example.com --email you@example.com
#   setup.sh admin EMAIL        make a registered account a platform administrator
#   setup.sh compose ARGS...    docker compose for this server (ps, logs, down ...)
#
# staging     A private machine, such as a Proxmox VM: the production images and
#             settings, a certificate from its own CA, and an inbox (Mailpit) that
#             catches every email. Nothing is sent to a real address.
#   --host NAME          the site's name (mailora.test). Not an IP address: Nginx
#                        refuses TLS connections that name no host
#   --http-port PORT     if another program uses 80
#   --https-port PORT    if another program uses 443
#   --inbox-port PORT    if another program uses 8025
#
# production  The real site: your domain, a Let's Encrypt certificate, real email
#             and payments, daily backups. The first run makes the settings files
#             and lists what only you can fill in; run it again to continue.
#   --host NAME          the site's domain, which must already point here
#   --email ADDRESS      for Let's Encrypt's notices about the certificate
#
# Options are remembered for the next run. In a clone of the repository it uses
# that clone, as it is; copied to a server by itself, it first clones Mailora
# into /opt/mailora. Run it again at any time: passwords and data stay.
set -Eeuo pipefail
trap 'echo "Stopped: a command failed at ${BASH_SOURCE[0]}:$LINENO (details above)" >&2' ERR
umask 022

REPO=https://github.com/nlunga/mailora.git
HOME_DIR=/opt/mailora

say() { printf '\n==> %s\n' "$*"; }
die() {
  printf '\nStopped: %s\n' "$1" >&2
  shift
  for line in "$@"; do printf '  %s\n' "$line" >&2; done
  exit 1
}
usage() { sed -n '5,28s/^# \{0,1\}//p' "$0"; }

original=("$@")
action="${1:-}"
case "$action" in
  staging | production | admin | compose) shift ;;
  -h | --help)
    usage
    exit 0
    ;;
  *)
    usage >&2
    die "say which server this is: $0 staging, or $0 production"
    ;;
esac
host=""
email=""
declare -A ports=([http]="" [https]="" [inbox]="")
if [[ "$action" == staging || "$action" == production ]]; then
  while (($#)); do
    case "$action $1" in
      "staging --host" | "production --host")
        host="${2:-}"
        [[ -n "$host" ]] || die "--host needs a name, such as mailora.test"
        ;;
      "production --email")
        email="${2:-}"
        [[ "$email" == ?*@?*.?* ]] || die "--email needs an email address"
        ;;
      "staging --http-port" | "staging --https-port" | "staging --inbox-port")
        [[ "${2:-}" =~ ^[1-9][0-9]{0,4}$ && "$2" -le 65535 ]] || die "$1 needs a port number"
        name="${1#--}"
        ports["${name%-port}"]="$2"
        ;;
      *)
        usage >&2
        die "unknown option for $action: $1"
        ;;
    esac
    shift 2
  done
fi

[[ $EUID -eq 0 ]] || die "run this as root, or with sudo"

# ---- this machine ------------------------------------------------------------
check_machine() {
  if command -v pveversion > /dev/null; then
    die "this is the Proxmox host itself" \
      "Docker changes a host's firewall and network, which can cut off its guests." \
      "Create a Debian or Ubuntu VM (2 cores, 4 GB memory, 40 GB disk) and run the script there."
  fi

  # shellcheck disable=SC1091
  distro="$(. /etc/os-release && echo "$ID")"
  # shellcheck disable=SC1091
  codename="$(. /etc/os-release && echo "${VERSION_CODENAME:-}")"
  case "$distro" in
    debian | ubuntu) [[ -n "$codename" ]] || die "cannot tell which $distro release this is" ;;
    *) die "this needs Debian or Ubuntu (this is ${distro:-unknown})" ;;
  esac

  local tool memory disk
  memory="$(awk '/^(MemTotal|SwapTotal):/ { kb += $2 } END { print int(kb / 1024) }' /proc/meminfo)"
  ((memory >= 1800)) ||
    die "only $memory MB of memory and swap: Mailora needs 2 GB, and 4 GB is comfortable"
  disk="$(df -Pm /var/lib | awk 'NR == 2 { print $4 }')"
  ((disk >= 10000)) || die "only $disk MB free under /var/lib: at least 10 GB is needed"

  for tool in git curl openssl ip ss; do
    if ! command -v "$tool" > /dev/null; then
      say "Installing the tools this script uses"
      apt-get update -q
      DEBIAN_FRONTEND=noninteractive apt-get install -yq git ca-certificates curl openssl iproute2
      break
    fi
  done

  address="$(ip -4 route get 192.0.2.1 2> /dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p')"
  [[ -n "$address" ]] || die "this machine has no IPv4 address yet"
  # The staging inbox shows sign-in and password links: private networks only.
  if [[ "$action" == staging && ! "$address" =~ ^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.) ]]; then
    die "$address is a public address, and staging is for a private network" \
      "For the real site, run: $0 production --host mail.example.com --email you@example.com"
  fi
}

install_docker() {
  if ! command -v docker > /dev/null; then
    say "Installing Docker from Docker's own packages"
    export DEBIAN_FRONTEND=noninteractive
    install -m 0755 -d /etc/apt/keyrings
    curl -fsSL "https://download.docker.com/linux/$distro/gpg" -o /etc/apt/keyrings/docker.asc
    chmod a+r /etc/apt/keyrings/docker.asc
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/$distro $codename stable" \
      > /etc/apt/sources.list.d/docker.list
    apt-get update -q
    apt-get install -yq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  fi
  if ! docker compose version > /dev/null 2>&1 || ! docker buildx version > /dev/null 2>&1; then
    die "Docker is installed without Compose or Buildx" \
      "Add its docker-compose-plugin and docker-buildx-plugin packages, then run this again."
  fi
  if ! docker info > /dev/null 2>&1; then
    systemctl enable --now docker > /dev/null 2>&1 || true
    docker info > /dev/null 2>&1 || die "Docker does not start (see: journalctl -u docker -n 50)" "${lxc_help[@]}"
  fi
}

lxc_help=()
if [[ "$(systemd-detect-virt --container 2> /dev/null || true)" == lxc ]]; then
  lxc_help=(
    "This is a Proxmox container. On the Proxmox host, allow Docker in it:"
    "  pct set <container id> --features nesting=1,keyctl=1 && pct reboot <container id>"
    "If it still fails, use a VM: Proxmox recommends one for Docker."
  )
fi

# ---- the code ----------------------------------------------------------------
root="$(cd "$(dirname "$0")/../.." 2> /dev/null && pwd || true)"
if [[ ! -f "$root/deploy/compose.local.yaml" ]]; then
  if [[ "$action" == staging || "$action" == production ]]; then
    check_machine
    say "Getting Mailora into $HOME_DIR"
    if [[ -d "$HOME_DIR/.git" ]]; then
      git -C "$HOME_DIR" pull --ff-only
    else
      git clone "$REPO" "$HOME_DIR"
    fi
    exec "$HOME_DIR/deploy/scripts/setup.sh" "${original[@]}"
  fi
  [[ -x "$HOME_DIR/deploy/scripts/setup.sh" ]] || die "Mailora is not installed here yet: run $0 staging, or $0 production"
  exec "$HOME_DIR/deploy/scripts/setup.sh" "${original[@]}"
fi
cd "$root/deploy"

# Which of the two this server is. deploy/local/ is staging's; deploy/.env production's.
installed=""
if [[ -f local/compose.env ]]; then installed=staging; elif [[ -f .env ]]; then installed=production; fi
case "$action" in
  staging | production)
    [[ -z "$installed" || "$installed" == "$action" ]] ||
      die "this server is already set up for $installed" "Use another machine for $action, so the two never share data."
    kind="$action"
    ;;
  *)
    [[ -n "$installed" ]] || die "Mailora is not set up here yet: run $0 staging, or $0 production"
    kind="$installed"
    ;;
esac
if [[ "$kind" == staging ]]; then
  export MAILORA_COMPOSE_ARGS="--env-file local/compose.env -f compose.yaml -f compose.local.yaml"
  settings=local/compose.env
else
  unset MAILORA_COMPOSE_ARGS
  settings=.env
fi
# shellcheck source=deploy/scripts/lib.sh
source scripts/lib.sh

# A value from a settings file, without the quotes around it.
value_of() { sed -n "s/^$2=//p" "$1" | tail -n 1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"; }
setting() { value_of "$settings" "$1"; }
# Sets NAME=value in one of the settings files, adding the line if it is missing.
set_line() {
  local file="$1" name="$2" value="$3"
  if grep -q "^$name=" "$file"; then
    sed -i "s|^$name=.*|$name=$value|" "$file"
  else
    echo "$name=$value" >> "$file"
  fi
}

if [[ "$action" == compose ]]; then
  compose "$@"
  exit
elif [[ "$action" == admin ]]; then
  [[ $# -eq 1 ]] || die "give the email address of a registered account: $0 admin you@example.com"
  compose run --rm migrate node dist/cli/admin.js grant "$1" --note "Granted on the server"
  exit
fi

# ---- both servers ------------------------------------------------------------
check_machine
install_docker
# Files the containers read, in case the repository was cloned with a strict umask.
chmod a+rX postgres postgres/* geoip

has_database() { docker volume inspect mailora_pgdata > /dev/null 2>&1; }
# Another copy of Mailora shares this one's names: starting over it would take
# its database with the wrong passwords.
if [[ -z "$installed" ]] && has_database; then
  other="$(docker ps -a --filter label=com.docker.compose.project=mailora \
    --format '{{.Label "com.docker.compose.project.working_dir"}}' | head -n 1)"
  die "a Mailora database already exists on this machine${other:+, set up from $other}" \
    "Run this script from that copy to update it, or use another machine."
fi

kept_host=""
running=""
if [[ -n "$installed" ]]; then
  kept_host="$(setting MAILORA_SERVER_NAME)"
  running="$(container_of nginx)"
fi
if [[ "$kept_host" == mail.example.com ]]; then kept_host=""; fi
check_host() {
  [[ "$host" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$ && ${#host} -le 64 ]] ||
    die "$host is not a host name (small letters, digits, hyphens and dots)"
  [[ ! "$host" =~ ^[0-9.]+$ ]] || die "use a name, not an IP address"
}
port_free() {
  local port="$1" option="$2" name="$3"
  # Our own running containers hold their ports.
  if [[ -n "$running" && "$(setting "$name")" == "$port" ]]; then return; fi
  [[ -z "$(ss -ltnH "sport = :$port")" ]] ||
    die "another program already uses port $port (see which: ss -ltnp 'sport = :$port')" "$option"
}
# Asks for each path over HTTPS, on this machine, whatever its DNS says.
check_site() {
  local path code
  say "Checking the site over HTTPS"
  for path in / /app /docs/ /api/health/ready; do
    code="$(curl -s -o /dev/null -w '%{http_code}' "$@" --resolve "$host:$https_port:127.0.0.1" "$origin$path" || true)"
    echo "  $path: $code"
    [[ "$code" == 200 ]] || die "$origin$path answered $code (see: $0 compose logs --tail 50)"
  done
}

# ---- production --------------------------------------------------------------
if [[ "$kind" == production ]]; then
  host="${host:-$kept_host}"
  [[ -n "$host" ]] || die "give the site's domain: $0 production --host mail.example.com --email you@example.com"
  check_host
  [[ "$host" == *.* && "$host" != *.test && "$host" != *.example.com ]] || die "$host is not a domain on the internet"
  [[ -z "$kept_host" || "$kept_host" == "$host" ]] ||
    die "this server is $kept_host" "Links in emails already sent use that name, so this script does not change it."
  https_port=443
  origin="https://$host"
  if [[ -z "$running" ]]; then
    for port in 80 443; do
      port_free "$port" "Stop it: visitors and Let's Encrypt use ports 80 and 443." none
    done
  fi

  made=""
  umask 077
  if [[ ! -f .env ]]; then
    cp .env.example .env
    made=yes
  fi
  if [[ ! -f mailora.env ]]; then
    cp mailora.env.example mailora.env
    set_line mailora.env APP_ORIGIN "$origin"
    set_line mailora.env MAIL_FROM "\"Mailora <no-reply@$host>\""
    made=yes
  fi
  chmod 600 .env mailora.env
  set_line .env MAILORA_SERVER_NAME "$host"
  # For the certificate; only this script reads it.
  if [[ -n "$email" ]]; then set_line .env MAILORA_CERT_EMAIL "$email"; fi
  email="$(value_of .env MAILORA_CERT_EMAIL)"
  # Only blanks are filled, and never once a database uses the passwords.
  for name in POSTGRES_SUPERUSER_PASSWORD MAILORA_OWNER_PASSWORD MAILORA_APP_PASSWORD; do
    if [[ -z "$(value_of .env "$name")" ]]; then
      ! has_database || die "$name is empty in $PWD/.env, but the database already has a password"
      set_line .env "$name" "$(openssl rand -hex 24)"
    fi
  done
  for name in UNSUBSCRIBE_SECRET DATA_ENCRYPTION_KEY; do
    if [[ -z "$(value_of mailora.env "$name")" ]]; then
      ! has_database || die "$name is empty in $PWD/mailora.env: put back the one this database was used with"
      set_line mailora.env "$name" "$(openssl rand -base64 32)"
    fi
  done
  mkdir -p certbot/conf certbot/www backups
  chmod 700 backups
  umask 022
  # Nginx and certbot answer from these as other users.
  chmod 755 certbot certbot/conf certbot/www

  # What only a person can provide. The app refuses to start without these.
  missing=()
  need() { [[ -n "$(value_of mailora.env "$1")" ]] || missing+=("$1  ($2)"); }
  if [[ "$(value_of mailora.env MAIL_TRANSPORT)" == ses || "$(value_of mailora.env DELIVERY_PROVIDER)" == ses ]]; then
    need SES_REGION "the Amazon SES region"
  fi
  if [[ "$(value_of mailora.env MAIL_TRANSPORT)" != ses ]]; then
    need SMTP_HOST "sign-up and password emails: your provider's SMTP server, with SMTP_USER and SMTP_PASSWORD"
  fi
  if [[ "$(value_of mailora.env DELIVERY_PROVIDER)" != ses ]]; then
    need DELIVERY_SMTP_HOST "campaigns: the SMTP server, with DELIVERY_SMTP_USER and DELIVERY_SMTP_PASSWORD"
  fi
  need PAYSTACK_SECRET_KEY "payments: your sk_live_ key"
  if [[ "$(value_of mailora.env PAYSTACK_SECRET_KEY)" == sk_test_* && "$(value_of mailora.env PAYSTACK_ALLOW_TEST_KEY)" != true ]]; then
    missing+=("PAYSTACK_SECRET_KEY  (this is a test key: real sites need sk_live_)")
  fi
  if ((${#missing[@]})); then
    if [[ -n "$made" ]]; then say "Made the settings files, with new passwords and keys"; fi
    printf '\nFill in these lines in %s:\n\n' "$PWD/mailora.env"
    printf '  %s\n' "${missing[@]}"
    cat << NEXT

Every setting is explained in docs/deployment/environment.md. To edit the file:

  nano $PWD/mailora.env

Then run this again:

  $0 production
NEXT
    exit 0
  fi

  certificate="certbot/conf/live/$host/fullchain.pem"
  if [[ ! -e "$certificate" ]]; then
    [[ -n "$email" ]] || die "Let's Encrypt needs an email address: $0 production --email you@example.com"
    [[ -n "$(getent ahosts "$host")" ]] ||
      die "$host does not point anywhere yet" "Add a DNS record for it with this server's public address, wait a few minutes, and run this again."
  fi

  if has_database; then
    say "Updating Mailora (after a backup)"
    compose up -d --wait postgres
    ./scripts/update.sh
  else
    say "Building the images (the first time takes several minutes)"
    compose build --pull
    say "Starting Mailora"
    compose up -d || die "a container did not start (see: $0 compose logs --tail 50)" "${lxc_help[@]}"
    ./scripts/wait-healthy.sh
  fi

  if [[ ! -e "$certificate" ]]; then
    say "Getting a certificate from Let's Encrypt"
    # MAILORA_CERTBOT_ARGS: extra arguments, such as --staging for a trial run.
    # shellcheck disable=SC2086
    compose run --rm -T certbot certonly --webroot -w /var/www/certbot --non-interactive \
      --agree-tos --no-eff-email --email "$email" -d "$host" ${MAILORA_CERTBOT_ARGS:-} < /dev/null ||
      die "no certificate yet" \
        "Let's Encrypt must reach http://$host from the internet: check the DNS record, that ports 80 and 443" \
        "are open or forwarded to this machine, and run this again. It limits repeated failures to a few an hour."
    compose restart nginx
    ./scripts/wait-healthy.sh
  fi

  # Written once, so that changes to it (such as the backup copy command) stay.
  if [[ ! -f /etc/cron.d/mailora ]]; then
    say "Scheduling certificate renewal and daily backups (/etc/cron.d/mailora)"
    command -v cron > /dev/null || DEBIAN_FRONTEND=noninteractive apt-get install -yq cron
    cat > /etc/cron.d/mailora << CRON
# Mailora (deploy/scripts/setup.sh). Times are this server's.
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
# Copies each backup off the server; see docs/deployment/operations.md.
#MAILORA_BACKUP_COPY_CMD=/root/copy-backup
15 2 * * * root cd "$PWD" && ./scripts/backup.sh >> backups/backup.log 2>&1
30 3 * * * root cd "$PWD" && docker compose run --rm -T certbot renew --webroot -w /var/www/certbot --quiet >> backups/certificates.log 2>&1; docker compose exec -T nginx nginx -s reload >> backups/certificates.log 2>&1
15 * * * * root cd "$PWD" && ./scripts/tracking-certs.sh >> backups/certificates.log 2>&1
CRON
    chmod 644 /etc/cron.d/mailora
    systemctl enable --now cron > /dev/null 2>&1 || echo "  Start the cron service yourself: these jobs need it." >&2
  fi

  check_site
  cat << DONE

Mailora is running at $origin

1. Copy $PWD/.env and $PWD/mailora.env to your password manager now. Without the keys in
   them, a backup cannot be fully restored.
2. Create your account at $origin/register and confirm the email. Then make it a
   platform administrator:
     $PWD/scripts/setup.sh admin you@example.com
3. Backups are made daily in $PWD/backups, on this server only. Send copies elsewhere:
   set MAILORA_BACKUP_COPY_CMD in /etc/cron.d/mailora (docs/deployment/operations.md).
4. Payments: create the plans in Paystack and set its webhook (docs/deployment/single-vps.md, step 9).
5. Watch $origin/api/health/ready with an uptime monitor.
DONE
  exit
fi

# ---- staging -----------------------------------------------------------------
host="${host:-${kept_host:-mailora.test}}"
check_host

# A port given now, else the one of the last run, else the default.
port_for() {
  local given="$1" name="$2" default="$3" kept=""
  if [[ -n "$installed" ]]; then kept="$(setting "$name")"; fi
  echo "${given:-${kept:-$default}}"
}
http_port="$(port_for "${ports[http]}" MAILORA_HTTP_PORT 80)"
https_port="$(port_for "${ports[https]}" MAILORA_HTTPS_PORT 443)"
inbox_port="$(port_for "${ports[inbox]}" MAILORA_MAILPIT_PORT 8025)"
port_free "$http_port" "Stop it, or choose another: $0 staging --http-port PORT" MAILORA_HTTP_PORT
port_free "$https_port" "Stop it, or choose another: $0 staging --https-port PORT" MAILORA_HTTPS_PORT
port_free "$inbox_port" "Stop it, or choose another: $0 staging --inbox-port PORT" MAILORA_MAILPIT_PORT
origin="https://$host"
[[ "$https_port" == 443 ]] || origin="$origin:$https_port"

say "Making the certificate, passwords and settings (kept in deploy/local/)"
MAILORA_LOCAL_HOST="$host" MAILORA_LOCAL_HTTP_PORT="$http_port" MAILORA_LOCAL_HTTPS_PORT="$https_port" \
  MAILORA_LOCAL_CERT_DAYS=365 ./scripts/local-setup.sh > /dev/null
set_line local/compose.env MAILORA_SERVER_NAME "$host"
set_line local/compose.env MAILORA_HTTP_PORT "$http_port"
set_line local/compose.env MAILORA_HTTPS_PORT "$https_port"
set_line local/compose.env MAILORA_MAILPIT_PORT "$inbox_port"
set_line local/compose.env MAILORA_MAILPIT_BIND 0.0.0.0
[[ -n "$(setting MAILORA_MAILPIT_AUTH)" ]] ||
  set_line local/compose.env MAILORA_MAILPIT_AUTH "mailora:$(openssl rand -hex 8)"
set_line local/mailora.env APP_ORIGIN "$origin"

say "Building the images (the first time takes several minutes)"
compose build
say "Starting Mailora"
compose up -d --remove-orphans || die "a container did not start (see: $0 compose logs --tail 50)" "${lxc_help[@]}"
# Nginx reads the certificate when it starts.
compose restart nginx > /dev/null 2>&1
./scripts/wait-healthy.sh

check_site --cacert local/ca.pem

inbox="$(setting MAILORA_MAILPIT_AUTH)"
cat <<DONE

Mailora is running.

1. On the computer you browse from, add this line to /etc/hosts
   (Windows: C:\\Windows\\System32\\drivers\\etc\\hosts), unless your DNS knows $host:

     $address  $host

2. Open $origin and accept the warning about the certificate. To avoid it, copy
   $PWD/local/ca.pem to that computer and trust it there.

3. Create an account with any email address. Emails arrive at http://$address:$inbox_port
     user: ${inbox%%:*}   password: ${inbox#*:}

4. For the platform admin pages, once that account exists:
     $PWD/scripts/setup.sh admin you@example.com
DONE
