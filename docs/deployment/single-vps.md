# Single VPS deployment

The first production deployment of Mailora on one small Ubuntu server, step by step. Commands
are run as the `mailora` user on the server unless they start with `sudo`. Replace
`mail.example.com` with your domain throughout.

> The stack and its scripts were verified on a workstation (see the [status note](README.md)).
> Steps 7 and 8 (Let's Encrypt) and real email delivery have not yet been run on a real server.

> `deploy/scripts/setup.sh production` does steps 4 to 8 and schedules the jobs:
> [Set up a server](server-setup.md). This guide explains each step and the parts it leaves to you.

## 1. Server requirements

| Resource | Minimum                                                                                                    | Comfortable                                        |
| -------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| CPU      | 2 vCPU                                                                                                     | 2–4 vCPU                                           |
| Memory   | 2 GB, plus 2 GB swap                                                                                       | 4 GB                                               |
| Disk     | 40 GB SSD                                                                                                  | 80 GB SSD (database grows with contacts and sends) |
| OS       | Ubuntu 24.04 LTS                                                                                           |                                                    |
| Network  | Public IPv4 (IPv6 optional), ports 80 and 443 reachable; outbound 443 and your SMTP port (587 or 465) open |

You also need:

- a domain or subdomain for the app (this guide uses `mail.example.com`);
- an email provider: an SMTP relay or Amazon SES ([Email and DNS](email-and-dns.md));
- a Paystack account and its secret key (`sk_live_…`) for billing (ADR-0016);
- somewhere off the server for backups (object storage, another server).

Idle, the whole stack uses about 190 MB of memory (measured 2026-12-26: api 70 MB, worker 56 MB,
postgres 59 MB, nginx 4 MB); the limits in `deploy/compose.yaml` add up to about 1.5 GB.

## 2. Prepare the operating system

```bash
# As root on a new server: a user for Mailora, with your SSH key.
sudo adduser --disabled-password --gecos "" mailora
sudo usermod -aG sudo mailora
sudo mkdir -p /home/mailora/.ssh
sudo cp ~/.ssh/authorized_keys /home/mailora/.ssh/
sudo chown -R mailora:mailora /home/mailora/.ssh && sudo chmod 700 /home/mailora/.ssh

# Updates, automatic security updates, UTC clock.
sudo apt update && sudo apt -y upgrade
sudo apt -y install unattended-upgrades ca-certificates curl git
sudo dpkg-reconfigure -f noninteractive unattended-upgrades
sudo timedatectl set-timezone UTC

# 2 GB swap: a safety margin for a 2 GB server, not working memory.
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
echo 'vm.swappiness=10' | sudo tee /etc/sysctl.d/99-mailora.conf && sudo sysctl --system

# SSH: keys only.
sudo sed -i 's/^#\?PasswordAuthentication .*/PasswordAuthentication no/' /etc/ssh/sshd_config
sudo sed -i 's/^#\?PermitRootLogin .*/PermitRootLogin prohibit-password/' /etc/ssh/sshd_config
sudo systemctl restart ssh
```

## 3. Firewall

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
sudo ufw status
```

Docker writes its own firewall rules for published ports and bypasses ufw for them. Only Nginx
publishes ports (80 and 443); PostgreSQL, the API and the worker are reachable only on Compose's
internal network. Never add a `ports:` entry to `postgres` or `api`.

## 4. Install Docker

Docker's own apt repository (not the Ubuntu `docker.io` package):

```bash
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] \
https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
  | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt update
sudo apt -y install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker mailora   # sign out and in again for this to apply
docker compose version
```

## 5. Get the code and configure

```bash
sudo mkdir -p /opt/mailora && sudo chown mailora:mailora /opt/mailora
git clone https://github.com/nlunga/mailora.git /opt/mailora
cd /opt/mailora/deploy

cp .env.example .env
cp mailora.env.example mailora.env
chmod 600 .env mailora.env
mkdir -p certbot/conf certbot/www backups
```

Fill in `deploy/.env`:

```bash
# Three passwords, hex so they are safe inside database URLs.
for v in POSTGRES_SUPERUSER_PASSWORD MAILORA_OWNER_PASSWORD MAILORA_APP_PASSWORD; do
  sed -i "s/^$v=.*/$v=$(openssl rand -hex 24)/" .env
done
sed -i 's/^MAILORA_SERVER_NAME=.*/MAILORA_SERVER_NAME=mail.example.com/' .env
```

Fill in `deploy/mailora.env` ([every setting](environment.md)):

```bash
sed -i "s|^APP_ORIGIN=.*|APP_ORIGIN=https://mail.example.com|" mailora.env
sed -i "s|^UNSUBSCRIBE_SECRET=.*|UNSUBSCRIBE_SECRET=$(openssl rand -base64 48 | tr -d '\n')|" mailora.env
sed -i "s|^DATA_ENCRYPTION_KEY=.*|DATA_ENCRYPTION_KEY=$(openssl rand -base64 32)|" mailora.env
nano mailora.env   # MAIL_FROM, SMTP_*, DELIVERY_*, PAYSTACK_SECRET_KEY, BILLING_SELLER_*
```

**Copy `deploy/.env` and `deploy/mailora.env` to your password manager now.** Without
`DATA_ENCRYPTION_KEY` the sending domains' DKIM keys and webhook secrets in a backup cannot be
opened; without `UNSUBSCRIBE_SECRET` the unsubscribe links in sent emails stop working.

## 6. DNS for the app

At your DNS provider, point the app's name at the server and wait until it resolves:

```text
mail.example.com.   A      203.0.113.10
mail.example.com.   AAAA   2001:db8::10      ; only if the server has IPv6
```

```bash
dig +short mail.example.com
```

Sending domains (SPF, DKIM, DMARC) are set up later, per organisation, in the app:
[Email and DNS](email-and-dns.md).

## 7. Build and start

```bash
cd /opt/mailora/deploy
docker compose build            # a few minutes; fits in 1 GB of memory (measured)
docker compose up -d            # postgres → migrate → api, worker → nginx
docker compose ps
```

`migrate` should show `Exited (0)`, and the others `Up … (healthy)` (the worker has no health
check; see `docker compose logs worker`). Nginx starts in HTTP-only mode because there is no
certificate yet:

```bash
docker compose logs nginx | grep mailora   # "no certificate yet … serving HTTP only"
curl -s http://mail.example.com/api/health # {"status":"ok"}
```

Do not register accounts yet: the app needs HTTPS (its cookies are `Secure` and `__Host-`).

## 8. HTTPS with Let's Encrypt

```bash
cd /opt/mailora/deploy
docker compose run --rm certbot certonly --webroot -w /var/www/certbot \
  -d mail.example.com --email you@example.com --agree-tos --no-eff-email
docker compose restart nginx
docker compose logs nginx | grep mailora   # "HTTPS for mail.example.com"
curl -sI https://mail.example.com/app | head -1
```

Renewal: certificates last 90 days. Add a daily cron job for the `mailora` user
(`crontab -e`):

```cron
# Renew certificates when due, then reload Nginx (even if one renewal failed).
30 3 * * * cd /opt/mailora/deploy && docker compose run --rm certbot renew --webroot -w /var/www/certbot --quiet; docker compose exec -T nginx nginx -s reload
```

### Customers' tracking domains

Customers can show their own domain in tracked links ([ADR-0037](../adr/0037-custom-tracking-domains.md)).
Each needs a certificate. Once your own HTTPS works, add this hourly job:

```cron
# Certificates for customers' tracking domains, once their DNS record is found.
15 * * * * cd /opt/mailora/deploy && ./scripts/tracking-certs.sh >> backups/tracking-certs.log 2>&1
```

The daily renewal above covers these certificates too. A name that fails is tried again an hour later;
until it works, that customer's links use your own address. To stop serving a name for good (links in
emails already sent will break):

```bash
docker compose run --rm certbot delete --cert-name track-click.customer.example
docker compose restart nginx
```

## 9. First administrator and billing plans

Register your own account in the browser at `https://mail.example.com/register` and verify the
email address. Then make it a platform administrator (ADR-0017); the command prints an
authenticator secret once:

```bash
cd /opt/mailora/deploy
docker compose run --rm migrate node dist/cli/admin.js grant you@example.com --note "Founder"
```

Add the secret to an authenticator app, then open `https://mail.example.com/admin`.

Create the plans in Paystack (first a dry run, then `--apply`):

```bash
# --env-from-file passes the key without putting it on a command line (visible in ps).
docker compose run --rm --env-from-file mailora.env migrate node dist/cli/sync-paystack-plans.js
docker compose run --rm --env-from-file mailora.env migrate node dist/cli/sync-paystack-plans.js --apply
```

In the Paystack dashboard, set the webhook URL to `https://mail.example.com/api/webhooks/paystack`.

## 10. Backups, monitoring and provider events

- **Backups** (verified locally): a daily backup, copied off the server, kept 14 days on it.
  Details and the restore procedure: [Operations](operations.md#backups).

  ```cron
  15 2 * * * MAILORA_BACKUP_COPY_CMD="/home/mailora/bin/copy-backup" /opt/mailora/deploy/scripts/backup.sh >> /home/mailora/backup.log 2>&1
  ```

- **Uptime monitoring (required):** point an external uptime monitor at
  `https://mail.example.com/api/health/ready` (API and database) and
  `https://mail.example.com/api/health/worker` (the worker's heartbeat). The admin portal's
  alerts are emailed by the worker, so they cannot report a dead worker or a dead server (AUD-303).
- **Provider events:** with SES, subscribe `https://mail.example.com/api/webhooks/ses` to the SNS
  topic and list the topic in `SES_SNS_TOPIC_ARNS` ([Email and DNS](email-and-dns.md#provider-events)).

## 11. Final checks

- [ ] `docker compose ps`: everything up and healthy, `migrate` exited 0.
- [ ] `https://mail.example.com` loads; `http://` redirects to `https://`.
- [ ] Registration sends a verification email that arrives (check spam placement too).
- [ ] `/admin` opens with a code; Monitoring shows no unexpected warnings.
- [ ] A sending domain verifies (DKIM TXT record), and a test email from a campaign arrives signed
      (`dkim=pass` in the received headers).
- [ ] A first backup exists, was copied off the server, and a restore was tried on a spare server
      or a local copy ([Operations](operations.md#restore)).
- [ ] The uptime monitor reports both health URLs as up.
- [ ] `deploy/.env` and `deploy/mailora.env` are stored in a password manager.
