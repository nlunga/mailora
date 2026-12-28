# ADR-0037: Custom tracking domains

- **Status:** Accepted, implemented 2026-12-28
- **Date:** 2026-12-28
- **Brief:** engagement tracking. Deferred from ADR-0012 to slice 21, and not built there.

## Context

Tracked links and the open image point at Mailora's own address. A link on a domain the reader does
not know looks less trustworthy than one on the sender's, and every customer shares the reputation
of one address. Customers expect to use a name of their own, such as `click.acme.example`.

HTTPS on a customer's name needs a certificate, which Mailora can only get once the name points at
it. Links must never move to a name that does not answer: they cannot be changed after sending.

## Decision

- **One name per sending domain**, `<label>.<domain>` (`click` by default), set by an owner or admin
  on a domain whose DKIM record is verified, so Mailora only asks for certificates for names under a
  domain the organisation controls. The customer publishes a CNAME to the host in `APP_ORIGIN`.
- **Checked by the worker** with the domain's other records: hourly for a week until it works, then
  twice a day. The statuses are `not_found`, `mismatch`, `awaiting_certificate` and `live`. `live`
  needs the CNAME and a request to `https://<host>/api/t/ready` answered by Mailora with a valid
  certificate. The request goes through the guarded fetcher (public addresses only, connected to the
  address checked, five seconds, 64 bytes).
- **Links use the name only while it is live.** Otherwise a message uses Mailora's own address, so a
  problem never delays or breaks a send. Links already sent do not change.
- **Certificates come from an operator script**, `deploy/scripts/tracking-certs.sh`, run hourly from
  cron: it lists the names waiting, asks Let's Encrypt through the existing webroot, and has Nginx
  load a site for each. Neither the API nor the worker can run certbot or change Nginx.
- **Nginx serves only `/api/t/` on these names.** Sign-in, the app and the rest of the API answer
  404 there. Nginx answers certificate challenges for any host name; other requests for unknown
  names are still dropped.
- **Unsubscribe links stay on Mailora's address**: they must work whatever a customer does with
  their DNS.

## Consequences

- A name taken off a domain is still served, and its certificate renewed while the CNAME stands, so
  links in emails already sent keep working. If the customer removes the CNAME, those links break;
  the page says so.
- For up to 12 hours after a live name breaks, new emails may still carry it.
- A renewal that fails for one customer's name makes `certbot renew` exit with an error, so the
  documented cron job reloads Nginx whatever its exit code.
- A record proxied by the DNS host (for example Cloudflare's orange cloud) hides the CNAME and is
  reported as not found.
- An operator who does not run the script loses nothing: names stay at `awaiting_certificate` and
  links use Mailora's address.

## Alternatives considered

- **Certificates on demand** (Caddy, or a certificate loader in the API): fewer steps, but replaces
  Nginx or gives a public service the certificate keys.
- **HTTP links on the customer's name:** no certificate needed, but browsers warn and clicks could be
  read or changed on the way.
