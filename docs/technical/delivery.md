# Delivery infrastructure

How a queued campaign becomes email in inboxes, and what comes back: bounces, complaints,
unsubscribes, opens and clicks ([ADR-0010](../adr/0010-delivery-engine.md),
[ADR-0011](../adr/0011-sending-domains-and-deliverability.md),
[ADR-0012](../adr/0012-engagement-tracking-and-analytics.md)).

Code: `apps/api/src/jobs/delivery.ts`, `apps/api/src/delivery/` (providers, DKIM, DNS checks, SNS,
tracking, unsubscribe tokens), `apps/api/src/modules/domains/`, `modules/analytics/`.

## Overview

```mermaid
flowchart LR
  Q[campaigns.deliver<br/>one job per campaign] --> R[Render once<br/>campaign_contents]
  R --> C[Claim a batch<br/>SKIP LOCKED]
  C --> K[Re-check each recipient<br/>subscribed, active, unsuppressed]
  K --> F[Fill merge fields,<br/>tracking, unsubscribe link]
  F --> P{Provider}
  P -->|SMTP relay<br/>Mailora signs DKIM| X[Recipient's<br/>mail server]
  P -->|Amazon SES<br/>SES signs DKIM| X
  X -.->|bounce, complaint,<br/>delivery via SNS| H["/api/webhooks/ses"]
  X -.->|open, click| T["/api/t/…"]
  X -.->|one-click unsubscribe| U["/api/unsubscribe/…"]
```

## Sending a campaign

- **One delivery job per campaign** (`stately`, keyed by campaign). Each run sends for about
  **30 seconds**, then queues its continuation, so campaigns from different organisations take
  turns, a pause takes effect within seconds, and a deploy loses nothing.
- Each run **claims** up to `DELIVERY_BATCH_SIZE` (50) recipients with `FOR UPDATE SKIP LOCKED`.
  Up to `DELIVERY_CONCURRENCY` (4) messages are in flight, paced by `DELIVERY_RATE_PER_SECOND`
  (10 by default; set it to your provider's limit).
- **Just before each message** one query checks the campaign is still sending and the contact still
  exists, is active, subscribed and not suppressed. Anyone who changed since is `skipped` with the
  reason.
- The email is **rendered once** per campaign; each copy is personalised from tokens
  ([Rendering pipeline](./rendering.md)).
- Each message carries `List-Unsubscribe` and `List-Unsubscribe-Post` (RFC 8058 one-click) and a
  `Message-ID` that lets provider events find the recipient.

Recipient statuses: `pending`, `held` (an A/B test's recipients waiting for its winner, ADR-0027;
claimed like `pending` once it is chosen), `sending`, `sent` (accepted by the provider), `failed`
(with a code), `skipped` (with a reason).

## At most once

A provider cannot say whether a message it never acknowledged was sent, so Mailora retries only when
it knows a message was **not** accepted (a refusal, or no connection was made). A connection that
broke mid-message, a timeout or anything unexpected becomes `failed` with `unknown_outcome` at once,
as does a recipient left in `sending` for 20 minutes. A duplicate email harms the recipient and the
sender's reputation more than one missing email.

## Provider errors

One provider per installation, `DELIVERY_PROVIDER`: `smtp` (any SMTP relay) or `ses` (Amazon SES
v2). Adapters classify every failure and keep a short code only, because provider replies can quote
addresses.

| Class       | Example                                         | What happens                                                          |
| ----------- | ----------------------------------------------- | --------------------------------------------------------------------- |
| `refused`   | SMTP 5xx on RCPT or DATA, SES `MessageRejected` | Recipient `failed` (`refused_by_provider`); never treated as a bounce |
| `temporary` | 4xx, no connection                              | Retried after 5 min, 30 min, 2 h; then `failed` (`gave_up`)           |
| `throttled` | SES throttling, SMTP 421 or 4.7.x               | Run stops, recipient put back, continue after 30 s (doubling)         |
| `unknown`   | Timeout mid-session, SES 5xx                    | `failed` (`unknown_outcome`), never retried                           |
| `systemic`  | Bad credentials, unverified sender, quota       | **Campaign pauses** with the reason; recipient untouched              |

A batch with nothing accepted and many temporary failures is treated as an outage: the run backs off
(1, 2, 4… up to 15 minutes) and pauses the campaign after six back-offs. A batch with nothing accepted
and many refusals pauses the campaign at once (almost always a sender or account problem).

There is no automatic failover between providers: switching mid-campaign could send twice.

## Sending domains

```mermaid
sequenceDiagram
  participant U as Admin
  participant A as API
  participant W as Worker
  participant D as DNS
  participant S as Amazon SES
  U->>A: add example.com
  A->>A: 2048-bit DKIM key, selector mailora-xxxxxxxx,<br/>private key sealed (AES-256-GCM)
  A-->>U: publish one TXT record
  U->>D: mailora-xxxxxxxx._domainkey TXT "v=DKIM1#59; k=rsa#59; p=…"
  W->>D: domains.check: DKIM, SPF, DMARC
  alt SES
    W->>S: create identity with the same key (BYODKIM)
    S-->>W: verified
  end
  W->>W: ready = DKIM verified and provider agrees
```

- **One TXT record** is both the DKIM key and the proof of control.
- **Private keys** are sealed with `DATA_ENCRYPTION_KEY`, bound to the organisation and domain, opened
  only in the worker. Losing that key means new keys and new DNS records for every domain.
- **SMTP relay:** Mailora signs every message with the domain's key. **SES:** SES signs with the same
  key once the identity is verified.
- **Key rotation (ADR-0035):** a second key under a new selector, published beside the current one;
  each check looks it up, and once found the domain switches (SES is given the new key first). The
  old record stays a week, for mail signed before the switch.
- **A tracking domain** ([ADR-0037](../adr/0037-custom-tracking-domains.md)) is optional: a CNAME such
  as `click.<domain>` to Mailora. Tracked links use it once the worker finds the record and Mailora
  answers on it over HTTPS; until then, and whenever it breaks, they use `APP_ORIGIN`.
- **SPF and DMARC** are checked and explained, but only DKIM is required: DKIM alignment alone
  satisfies DMARC. Suggested start: `v=DMARC1; p=none; adkim=r; aspf=r`.
- **Checks** run on creation, on "Check now", hourly for new domains and twice a day for the rest. A
  failed lookup keeps the previous status rather than taking a working domain out of service.
- **`SENDING_DOMAIN_POLICY=require`** (the only value production accepts): campaigns can only send from
  a ready domain (or a subdomain of one), and each delivery run checks again, pausing the campaign if
  the domain stopped being ready. `warn` is for development, where mail goes unsigned.
- **MAIL FROM (SES, ADR-0032):** each identity's MAIL FROM domain is set to `bounce.<domain>`, falling
  back to SES's own while its MX and SPF records are missing. SES's status covers the MX; Mailora
  looks up the SPF record itself. Both are stored on the domain (`mail_from_*`) and never gate
  sending; an SES error setting it is logged by name (`mailFromError`).

Step-by-step DNS set-up: [Campaign guide](../campaign-guide/index.md) and
[Email and DNS](../deployment/email-and-dns.md).

## Bounces and complaints

With SES, events arrive through SNS at `POST /api/webhooks/ses`, which is off unless
`SES_SNS_TOPIC_ARNS` lists the accepted topics. Every message must pass SNS signature verification,
with the certificate fetched only from an HTTPS `sns.<region>.amazonaws.com` address.

| Event       | Effect                                            |
| ----------- | ------------------------------------------------- |
| Delivery    | `delivered_at` recorded                           |
| Soft bounce | Recorded; counted on the contact (ADR-0030)       |
| Hard bounce | Recorded; the contact's address becomes `bounced` |
| Complaint   | Recorded; the address becomes `suppressed`        |
| Reject      | Recipient `failed`                                |

Soft bounces are counted in `contacts.soft_bounces`; at the organisation's `soft_bounce_limit` (2–10,
default 3, null for never) the address becomes `bounced`. A delivery to the address the contact
still holds resets the count (`countSoftBounce` and the `Delivery` case in `delivery/events.ts`).

Each change applies once, so repeated SNS deliveries add one history entry.

With an SMTP relay, bounces come back to a bounce mailbox when `DELIVERY_BOUNCE_ADDRESS` and
`DELIVERY_BOUNCE_IMAP_URL` are set (ADR-0031). Each message's envelope sender is a signed form of
the bounce address (`delivery/bounce-address.ts`), and the worker's `delivery.bounce-mailbox` job
reads the mailbox every 5 minutes (`jobs/bounce-mailbox.ts`). It parses delivery status reports
(`delivery/dsn.ts`), verifies the signature against the failed address, and applies the bounce
through `applyProviderEvent`, as for SES. A relay reports no deliveries, so for the soft-bounce
count a message that drew no bounce within 3 days counts as delivered (`countSoftBounce`). Without a bounce mailbox, the relay keeps bounces to
itself; "delivered" is unknown with any relay.

## Unsubscribes

Each message carries a token naming the organisation, campaign and contact, signed with HMAC-SHA-256
under `UNSUBSCRIBE_SECRET`. The footer link opens `/unsubscribe/<token>`, a page that asks before
unsubscribing (link scanners open links, so a GET never changes anything); mail apps use one-click
`POST /api/unsubscribe/<token>`. Unsubscribing sets the membership in the campaign's audience to
`unsubscribed`, with source `unsubscribe_link` in the contact's history.

## Tracking and analytics

- **Opens:** a 1×1 image at `/api/t/o/<token>.gif`. **Clicks:** links rewritten to
  `/api/t/c/<token>/<n>`, redirecting to the original. Tokens are HMAC-signed per recipient; a link
  number that does not exist is refused, so the redirect cannot be abused.
- **Classified on arrival:** scanners (HEAD requests, known bots, a click within 10 seconds of
  sending), Apple's privacy proxy, or a person. Headline rates count **people only** and are labelled
  "estimated".
- **No IP address or user agent is stored**, only a coarse mail client and device class. Counters are
  capped per recipient.
- **Countries (ADR-0033):** with `GEOIP_COUNTRY_DB` set, the API loads DB-IP's Lite CSV into typed
  arrays at start-up and looks up each person's address on arrival (`delivery/geoip.ts`); only the
  ISO country reaches `app_record_email_event`, which keeps it only for a person. The roll-up counts
  people per country into `campaign_stats.countries`; the report and its CSV credit DB-IP.
- **Roll-up:** every 5 minutes `analytics.rollup` updates `campaign_stats` and daily statistics for
  campaigns with new events, so dashboards never scan events.

| Rate                           | Formula                               |
| ------------------------------ | ------------------------------------- |
| Open rate                      | people who opened ÷ (sent − bounces)  |
| Click rate                     | people who clicked ÷ (sent − bounces) |
| Click-to-open rate             | clickers ÷ openers                    |
| Bounce, complaint, unsubscribe | ÷ sent                                |

## Throughput

On the 2 vCPU / 2 GB test stack one worker sent a campaign to 120,000 contacts at 181 personalised,
DKIM-signed messages a second into a local SMTP catcher, every recipient exactly once, with a peak of
173 MB of memory ([Load tests](../performance/LOAD_TESTS.md)). In
practice the provider's rate limit, set in `DELIVERY_RATE_PER_SECOND`, is the ceiling.
