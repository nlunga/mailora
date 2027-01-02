# Set up a server with one script

`deploy/scripts/setup.sh` turns a bare Debian or Ubuntu server into a running Mailora. It installs Docker,
makes the passwords and keys, builds and starts everything, and checks the site over HTTPS. Run it again
to update.

|             | Staging                                                | Production                                          |
| ----------- | ------------------------------------------------------ | --------------------------------------------------- |
| For         | Trying a deployment or a new version                   | The real site                                       |
| Where       | A private machine, such as a Proxmox VM                | A server the internet can reach on ports 80 and 443 |
| Address     | `https://mailora.test`, or a name you choose           | Your domain                                         |
| Certificate | From its own authority, so browsers warn once          | Let's Encrypt, renewed automatically                |
| Email       | Caught in an inbox; **nothing reaches a real address** | Sent through your provider                          |
| Payments    | A made-up Paystack key                                 | Your live Paystack key                              |
| Backups     | None                                                   | Daily                                               |

Both run the same images, database, Nginx configuration and safety checks. Use a separate machine for each:
the script refuses to set up one where the other is.

## The machine

Debian 12 or 13, or Ubuntu 24.04, with 2 processor cores, 4 GB of memory (2 GB is the minimum) and 40 GB of
disk. Git is the only thing it needs first.

In Proxmox, create a **VM**. Do not use the Proxmox host itself: Docker changes the firewall and network
there, and the script refuses to. An LXC container can work if you allow Docker in it first, on the Proxmox
host:

```bash
pct set 101 --features nesting=1,keyctl=1 && pct reboot 101
```

## Staging

```bash
git clone https://github.com/nlunga/mailora.git
cd mailora
sudo deploy/scripts/setup.sh staging
```

As root, leave out `sudo`. The first run takes several minutes. It ends with these steps, filled in with
your machine's address:

1. Add a line such as `192.168.1.50  mailora.test` to the hosts file of the computer you browse from
   (`/etc/hosts`, or `C:\Windows\System32\drivers\etc\hosts`).
2. Open `https://mailora.test` and accept the certificate warning. To avoid the warning, copy
   `deploy/local/ca.pem` to that computer and trust it.
3. Create an account. Its emails arrive in the inbox on port 8025; the script prints the user name and
   password.

| Option                                        | For                                                                                                                                                                                                                                                                         |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--host NAME`                                 | Another name, from your own DNS. For a phone, a name such as `192-168-1-50.sslip.io` works without any set-up: it is a public service that answers with the address in the name. A bare IP address does not work, because Nginx refuses HTTPS connections that name no host |
| `--http-port`, `--https-port`, `--inbox-port` | Other ports, when another program uses 80, 443 or 8025. With another HTTPS port, open the full `https://` address the script prints                                                                                                                                         |

What staging cannot show:

- **Campaigns** go out only from a verified sending domain, as in production. Add a domain you own and
  publish its DKIM record; the emails still end up in the inbox.
- **Payments:** put your own `sk_test_…` key in `deploy/local/mailora.env` and run the script again to try
  them. Paystack cannot reach a private machine with its webhooks.
- **Let's Encrypt**, delivery to real inboxes and customers' tracking domains need a public server.

### Real email from staging

To see an email in a real inbox, a platform administrator can turn on **Real email** in the admin
portal for up to 24 hours. Every email then goes to the test inbox **and** to its real recipient. Add
your provider's details to `deploy/local/mailora.env` first, then run the script again:

```bash
STAGING_LIVE_EMAIL=true
STAGING_LIVE_SMTP_HOST=smtp.example.com
STAGING_LIVE_SMTP_PORT=587
STAGING_LIVE_SMTP_USER=...
STAGING_LIVE_SMTP_PASSWORD=...
STAGING_LIVE_MAIL_FROM="Mailora staging <no-reply@example.com>"
```

These lines send nothing by themselves
([Platform administration](../user-manual/platform-administration.md#real-email-from-a-staging-server)).

## Production

Have ready:

- a domain or subdomain whose DNS record points at the server's public address;
- ports 80 and 443 open. For a VM at home, forward both from the router to it;
- your email provider's SMTP details, or Amazon SES ([Email and DNS](email-and-dns.md));
- your Paystack live key (`sk_live_…`).

```bash
git clone https://github.com/nlunga/mailora.git
cd mailora
sudo deploy/scripts/setup.sh production --host mail.example.com --email you@example.com
```

The first run makes `deploy/.env` and `deploy/mailora.env`, with new passwords and keys, and lists what only
you can fill in. Edit `deploy/mailora.env`, then run the script again. It then starts Mailora, gets the
certificate, and schedules its renewal and a daily backup in `/etc/cron.d/mailora`.

Afterwards:

1. **Copy `deploy/.env` and `deploy/mailora.env` to your password manager.** Without the keys in them, a
   backup cannot be fully restored.
2. Create your account and confirm its email, then make it a platform administrator (below).
3. Send the backups off the server: set `MAILORA_BACKUP_COPY_CMD` in `/etc/cron.d/mailora`
   ([Operations](operations.md#backups)).
4. Create the plans in Paystack and set its webhook
   ([Single VPS](single-vps.md#_9-first-administrator-and-billing-plans)).
5. Protect the server itself: automatic updates, SSH keys and swap are in
   [Single VPS](single-vps.md#_2-prepare-the-operating-system). The script leaves these to you.

## Everyday commands

The same on both servers, from the repository's folder:

| To                                      | Run                                                                 |
| --------------------------------------- | ------------------------------------------------------------------- |
| Open the platform admin pages           | `sudo deploy/scripts/setup.sh admin you@example.com`, then `/admin` |
| See what is running                     | `sudo deploy/scripts/setup.sh compose ps`                           |
| Read the logs                           | `sudo deploy/scripts/setup.sh compose logs --tail 50`               |
| Update staging                          | `git pull && sudo deploy/scripts/setup.sh staging`                  |
| Update production, after a backup       | `git pull && sudo deploy/scripts/setup.sh production`               |
| Stop it, keeping the data               | `sudo deploy/scripts/setup.sh compose down`                         |
| Remove staging **with all of its data** | `sudo deploy/scripts/setup.sh compose down --volumes`               |

Try a new version on staging before you update production.
