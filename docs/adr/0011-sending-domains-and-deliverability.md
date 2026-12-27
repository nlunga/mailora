# ADR-0011: Sending domains — Mailora-generated DKIM keys, DNS checks in the worker, send only from verified domains

- **Status:** Accepted, implemented (slice 14)
- **Date:** 2026-12-19

## Context

Brief §12.1 asks for sending domains with SPF, DKIM and DMARC checks; §12.2 for a
deliverability dashboard with bounce and complaint rates, suppression, provider restrictions and
warnings. Until slice 14 a campaign could send from any address with a non-free-mail domain,
unsigned. Gmail and Yahoo require bulk senders to authenticate with SPF or DKIM aligned to the
From domain, publish DMARC, keep spam complaints under 0.3% and offer one-click unsubscribe
(done in slice 13). Mailora cannot see where mail lands, so the dashboard reports only what it
sent and what providers reported back. It never promises inbox placement.

Constraints: two providers (an SMTP relay and Amazon SES, ADR-0010), many organisations
sharing one platform, and 2 vCPU / 2 GB.

## Decisions

### 1. Mailora generates one DKIM key per domain; the customer publishes one TXT record

Adding a domain generates a 2048-bit RSA key pair. The selector is `mailora-<8 hex>`, unique to
that row, so a key can later be rotated by adding a second selector. The customer publishes
`<selector>._domainkey.<domain> TXT "v=DKIM1; k=rsa; p=<public key>"`. That record is both the
DKIM key and the proof of control. Only someone who controls the domain's DNS can publish it,
and its value is unique to this row.

The alternatives were worse. SES Easy DKIM issues three CNAMEs, but only for SES, leaving the
SMTP relay without a story. A TXT verification token plus a separate DKIM step means two records
to explain instead of one.

### 2. Private keys are sealed at rest

The private key (PKCS#8 PEM) is encrypted with AES-256-GCM under `DATA_ENCRYPTION_KEY` (32
bytes, base64), stored as `v1.<iv>.<tag>.<ciphertext>`. The additional authenticated data is
`sending_domain:<organisation id>:<domain id>`, so a ciphertext copied to another row or
organisation does not open. The key never appears in responses, logs, audit metadata or job
payloads. It is opened in the worker only, once per delivery run or provider sync.

Production refuses to start without `DATA_ENCRYPTION_KEY` or with the development key. Losing the
key means every domain needs a new key and new DNS records, so it is backed up with the database
credentials (docs/DEPLOYMENT_STRATEGY.md).

### 3. Ready means: DKIM verified, and the provider agrees

A domain is ready when its DKIM record matches and the provider status is `verified` (SES) or
`not_applicable` (SMTP relay).

- **SMTP relay:** Mailora signs every message itself (nodemailer's `dkim` option) with the
  domain's key.
- **Amazon SES:** SES sends only from verified identities. Once DKIM proves control, the worker
  creates the SES identity with "bring your own DKIM" (the same selector and key), so the record
  the customer already published verifies it and SES signs. Mailora does not add its own
  signature on top. The worker never changes an existing identity that it did not create with
  this selector (`domain_in_use`), and removing a domain deletes the SES identity only when the
  selector still matches.

Adding a domain that another organisation already has ready is refused
(`app_sending_domain_taken`, a SECURITY DEFINER function that returns a boolean only). With SES,
one identity per domain serves the whole platform. A domain that is merely added elsewhere is not
blocked, so nobody can squat on a domain they do not control.

### 4. `SENDING_DOMAIN_POLICY`: require (production) or warn (development)

- `require` (default, the only value production accepts): the campaign check reports
  `SENDER_DOMAIN_UNVERIFIED` as an error unless the sender's domain, or a parent of it, is a ready
  domain of the organisation (`news@mail.example.com` is covered by `example.com`). Scheduling
  and the dispatch job refuse. Each delivery run looks the domain up again. If it is no longer
  ready (its DKIM record disappeared), the campaign pauses with a reason instead of sending
  unsigned mail.
- `warn`: the same issue is a warning and mail goes unsigned. This is for local development and
  E2E, which have no real DNS.

### 5. Checks run in the worker

The `domains.check` queue (`stately`, `singletonKey` = domain id) runs a check:

- on creation;
- on "Check now", which sets `check_requested_at`, and the page polls while it is pending;
- in the hourly maintenance sweep, through `app_sending_domains_due`: unchecked domains, any
  domain not checked for 12 hours, and unverified domains under a week old every hour.

The worker uses the system resolver with a 5-second timeout and 2 tries.

- **DKIM:** the record at the selector must contain our public key (`mismatch` otherwise).
- **SPF** is informational. The check follows and counts DNS-querying mechanisms recursively
  until the limit of 10 lookups (macros not followed; a `redirect=` beside an `all` is ignored,
  AUD-177) and flags multiple records, syntax errors and `+all`. When
  `SENDING_SPF_INCLUDE` is configured it must be present. With SES, SPF alignment comes from a
  custom MAIL FROM domain, which is out of scope here. DKIM alignment alone satisfies DMARC.
- **DMARC:** looked up at `_dmarc.<domain>`, then at parent domains; a record found at a parent
  applies its `sp=` when valid. A starting policy `v=DMARC1; p=none; adkim=r; aspf=r` is
  suggested. A record with `adkim=s` (strict alignment) is reported, and such a domain signs only
  mail from its own exact domain, never from a subdomain (AUD-178).

A lookup that fails (timeout, server failure) keeps the previous status rather than taking a
working domain out of service. So does a provider outage (AUD-168). The SES registration runs
under a share lock on a fresh read of the row: deleting the domain locks it for update, so the
removal job always runs after any registration and never leaves an identity with no owner
(AUD-169). If SES has marked the identity's DKIM as failed (it stops looking after 72 hours) and
our check finds the record again, the key is submitted again. Becoming ready or losing readiness is audited
(`sending_domain.verified` / `verification_lost`).

### 6. The dashboard reads Mailora's own records

`GET /api/deliverability` (any member with `deliverability:read`) returns:

- 30 whole UTC days of sends, grouped by send day; bounces and complaints by the day they were
  reported. Partial indexes on `campaign_recipients` keep each query to the rows that matter.
- Hard-bounce and complaint rates, shown only from 100 sends. Warnings start at 2% / 0.1% and
  are critical at 5% / 0.3%.
- Failures by code for campaigns started in the period, suppression counts, and automatic pauses
  (from the audit log).
- The platform sending rate, plus a spike warning when the last 24 hours exceed 5× the daily
  average.

Measured over 100,002 sends in one organisation: 197 ms (docs/PERFORMANCE_STRATEGY.md).

## Consequences

- Customers must publish a DNS record before their first campaign. The domain page lists the
  records with copy buttons and explains each issue in plain language.
- Rotating `DATA_ENCRYPTION_KEY`: built in ADR-0034 (key ids in sealed values, previous keys, a
  worker job that seals everything again).
- Key rotation per domain: built in ADR-0035 (a second selector, switched to once found).
- Out of scope, recorded on the roadmap: custom MAIL FROM / SPF
  alignment for SES, custom tracking domains (slice 15), DMARC aggregate reports, sending quotas
  (billing slice), and seed-list or inbox placement tests.
