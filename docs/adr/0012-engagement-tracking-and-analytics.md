# ADR-0012: Engagement tracking and analytics: signed per-recipient links, events classified at capture, rollups every five minutes

- **Status:** Accepted, implemented (slice 15)
- **Date:** 2026-12-19

## Context

Brief §7 asks for a dashboard with sends, opens, clicks, unsubscribes, bounces, subscriber
growth, recent activity and campaign performance, with date ranges and comparisons. §15 asks for
campaign reports (opens, unique opens, clicks, unique clicks, links, devices, clients,
timeline), audience growth, comparisons and CSV exports. §2.5 asks for low resource use.

Opens and clicks are estimates, not facts:

- Apple Mail Privacy Protection (MPP) downloads every image for the reader, whether or not they
  read the email.
- Security gateways follow links before people see them.
- Some readers block images.

Reports that ignore this overstate engagement, and the brief forbids unmeasured claims.

Constraints:

- 2 vCPU / 2 GB.
- One PostgreSQL database with row-level security.
- Campaigns of 100,000 recipients.
- No third-party analytics service.

## Decisions

### 1. Signed, per-recipient tracking URLs on Mailora's own domain

At render time Mailora rewrites each distinct `http(s)` link in the HTML to a numbered
placeholder and stores the real address in `campaign_links`. The cap is 500 links per campaign.
A link is tracked only if it parses as a URL with a host; it is stored percent-encoded (as
`new URL(…).href`), so it always fits a `Location` header. Anything else stays untracked.

These are left alone:

- Links that contain merge tokens, which are personalised (for example the unsubscribe link).
- `mailto:` and `tel:` links, and anchors.
- The plain-text part.

A `{{mlrt-open}}` placeholder before `</body>` becomes a 1×1 image.

At send time, each recipient gets a token. The token is version, organisation, campaign and
recipient id, plus an HMAC-SHA256 truncated to 16 bytes, base64url-encoded. It uses
`UNSUBSCRIBE_SECRET` with its own `mailora-tracking` domain separation.

- The URLs are `/api/t/o/<token>.gif` and `/api/t/c/<token>/<n>`.
- Tracking placeholders are filled before merge fields, so contact data cannot inject them.
- A click redirects only to the address stored for that campaign and number, and only if it
  starts with `http(s)`. Mailora is never an open redirect.
- An invalid token, an unknown number or a database failure gets a "this link is not valid"
  page, never a redirect.
- The open image is always returned, even for invalid tokens, so a broken token never shows a
  broken image.

Tracking can be turned off per campaign (`track_opens`, `track_clicks`, default on) while the
campaign is a draft.

**Rejected:**

- **Unsigned ids in the URL.** Anyone could inflate another campaign's figures or enumerate
  recipients.
- **A random token per recipient stored in the database.** It adds a row and an index lookup per
  hit, for no security gain over the HMAC.

### 2. Each event is classified when it arrives; no IP address or user agent is stored

| Request                                                              | Classified as   |
| -------------------------------------------------------------------- | --------------- |
| `HEAD`, an empty user agent, or a known scanner or library agent     | `scanner`       |
| User agent exactly `Mozilla/5.0` (MPP's image fetcher)               | `privacy_proxy` |
| A click within 10 seconds of the message being sent (decided in SQL) | `scanner`       |
| Anything else                                                        | `person`        |

- The user agent also yields a coarse mail client (Apple Mail, Gmail, Outlook, Yahoo,
  Thunderbird, browser, other) and a device class.
- Only those classifications are stored. The IP address and the raw user agent are not kept,
  which is the privacy-preserving choice and needs no consent banner.
- The token routes (and the unsubscribe routes) log at `warn` only, so no request log line pairs
  a recipient's token with an IP address and a time.
- Geography therefore isn't offered (see Deferred).
- Each recipient row keeps:
  - first-open and first-click times, for all events and for people;
  - capped counters: 50 opens and 100 clicks per recipient, so a looping scanner cannot grow
    `email_events` without bound.
- A click also counts as an open, because the reader may have blocked images.

Reports show two kinds of figures:

- **Measured:** everything recorded.
- **Estimated:** people only. These are the headline rates, labelled "(estimated)", with an
  explanation next to them.

### 3. One SECURITY DEFINER function records an event

The tracking endpoints run without a session, so `app_record_email_event` does the whole write:

1. It locks the recipient row, matching organisation, campaign and recipient.
2. It looks up the link and applies the 10-second rule and the caps.
3. It inserts the event and updates the counters.
4. It marks the campaign dirty.

The function is owned by `mailora_owner`, with `search_path` pinned. EXECUTE is revoked from
PUBLIC and granted only to `mailora_app`. It returns the address to redirect to, or NULL.

Each hit costs one round trip: 0.35 ms sequential at 100k recipients on the development machine.

### 4. Aggregates are rolled up every five minutes into two small tables

- **`campaign_stats`** holds one row per campaign: counts, a links table, devices, clients and a
  72-hour hourly timeline of first opens and clicks by people.
- **`org_daily_stats`** holds one row per organisation per UTC day: sends, deliveries, bounces,
  complaints, unsubscribes, people opening and people clicking.

The `analytics.rollup` queue runs every five minutes (singleton policy). It recomputes:

- campaigns marked dirty (by an open, click, SES event or unsubscribe), listed by
  `app_dirty_campaigns`;
- campaigns that are active or recently completed.

For each affected organisation it then recomputes the daily figures:

- from 7 days back;
- or, the first time, from the organisation's first send, at most 366 days back.

Each organisation is refreshed in one transaction that first deletes its marks. A failure, or a
worker killed part-way, rolls the delete back, so no mark is lost. An event arriving meanwhile
waits for that commit (the refresh takes about 170 ms at 100k recipients), then marks the campaign
again.

Dashboards and reports read only these tables, plus a few indexed counts for contacts and
memberships. At 100k recipients and about 47,000 events:

| Operation | Time       |
| --------- | ---------- |
| Rollup    | 167–174 ms |
| Report    | 9–16 ms    |
| Dashboard | 90–124 ms  |

A report is also computed on view in two cases:

- when it doesn't exist yet;
- when the campaign has activity since the last computation and the figures are more than
  15 seconds old.

This costs about 115 ms at 100k recipients, and the age limit bounds how often a reload can
trigger it.

**Rejected:**

- **Querying `campaign_recipients` and `email_events` live for every dashboard view.** The cost
  grows with history, and every viewer pays it.
- **Materialised views.** They refresh whole, not per organisation.
- **A separate analytics store (ClickHouse, Timescale).** It needs RAM the VPS doesn't have, and
  the volumes don't justify it.

### 5. Rates use one formula everywhere

| Rate                                    | Formula                               |
| --------------------------------------- | ------------------------------------- |
| Open rate                               | people who opened ÷ (sent − bounces)  |
| Click rate                              | people who clicked ÷ (sent − bounces) |
| Click-to-open rate                      | clickers ÷ openers                    |
| Bounce, complaint and unsubscribe rates | ÷ sent                                |

- A period's rates (dashboard) are computed from the campaigns that started in it, each with its
  engagement so far. The daily series shows activity only: opens on a day can belong to earlier
  campaigns, so dividing them by that period's sends could pass 100%.
- A rate with nothing to divide by is shown as "—", never 0%.
- "Delivered" is shown only with SES, which reports deliveries; with an SMTP relay it is unknown.
- Days are UTC days. The comparison period is the same number of days immediately before.
- A range is at most 366 days, between 2000 and 2100, and impossible dates are refused.

### 6. Exports

| Export                   | Contains                                                                       | Permission                                                 |
| ------------------------ | ------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| Campaign report CSV      | Summary and links                                                              | `analytics:read`                                           |
| Campaign performance CSV | One row per campaign in a range                                                | `analytics:read`                                           |
| Recipient activity CSV   | One row per recipient: outcome, first open and click, whether a person, counts | `contacts:export`, audited as `campaign.activity_exported` |

- The recipient activity CSV lists addresses, so it is gated and audited as shown.
- It is streamed in pages of 1,000. At 100k recipients the file is 8 MB and takes 0.7 s.
- Cells go through the same formula neutralisation as the contact export.

## Deferred (with reasons)

- **Custom tracking domains** (`click.customer.com`): each needs its own TLS certificate, which
  is deployment infrastructure. Deferred to the deployment slice (21).
- **Geography:** needs a GeoIP database and the IP address, which Mailora deliberately doesn't
  keep. Not planned unless a privacy-preserving source is chosen.
- **Conversions / revenue:** needs a site-side snippet or API events. Deferred to the public API
  slice (18).
- **Automation activity on the dashboard:** automations arrive in slice 16.

## Consequences

- Figures on dashboards are up to five minutes old, and the page says so. A campaign report
  catches up on view.
- Rewritten links show Mailora's domain on hover, and corporate filters may judge that domain.
  Custom tracking domains (slice 21) address this.
- Nginx must pass `/api/t/` to the API with no caching (see DEPLOYMENT_STRATEGY).
