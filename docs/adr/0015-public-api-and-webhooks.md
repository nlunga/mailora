# ADR-0015: Public API v1, API keys, outbound webhooks and e-commerce events

- **Status:** Accepted (implemented in slice 18, 2026-12-25; independent review findings fixed the same day)
- **Date:** 2026-12-25
- **Brief:** §17 (API key management, API authentication, webhook management, integration logs, error reporting, API rate limits, API documentation, versioned endpoints, webhook signatures), §13 ("supported e-commerce events" as automation triggers), §15 ("conversion events where supported").

## Context

Organisations need to connect their own systems: a shop that adds customers and reports orders, a CRM that keeps contacts in step, and tools such as Zapier that react to changes in Mailora. The brief names Shopify, WooCommerce, WordPress, Zapier and CRMs to consider. Native connectors for each are out of scope for now. A documented REST API with keys, plus signed outbound webhooks, is the base that all of them can use, and the base that native connectors would be built on later.

What exists already:

- Session-authenticated routes for the web app under `/api/`, with an origin check against CSRF.
- Contact rules that every writer follows: consent on subscribe, no resubscribing someone who unsubscribed (AUD-045), suppression on re-creation (AUD-046), and history events with a `source` (`api` is already a source).
- An SSRF-safe, signed webhook sender for automation steps (ADR-0013): HTTPS on 443 only, every DNS answer public, the connection pinned to the checked address, no redirects, a 5 s deadline.
- `integrations:read` (analysts, marketing managers, admins, owners) and `integrations:manage` (admins, owners) permissions, unused until now.

## Decision

### API keys

- An organisation's admins (`integrations:manage`) create keys with a name, a set of **scopes** and an optional expiry. At most 25 active keys per organisation.
- Scopes: `contacts:read`, `contacts:write`, `campaigns:read`, `events:write`. A route checks its scope; a key without it gets 403.
- Format: `mlr_` + an 8-character public prefix + `_` + 32 random base62 characters (about 190 bits). The full key is shown **once**, at creation. Only its SHA-256 hash is stored (a fast hash is right for a random secret of this length; there is nothing to brute-force). The prefix is stored in clear so people can tell keys apart in lists and logs.
- A key acts for the organisation, not for a person: history events carry source `api` and no user; audit entries have no user and name the key in their metadata. Keys survive their creator leaving the organisation.
- Revoking is immediate. `last_used_at` is updated at most once a minute per key.
- A key is resolved by a `SECURITY DEFINER` function that takes the hash and returns the organisation, key id and scopes, only for keys that are not revoked or expired, in organisations that are active. Everything after that runs inside the tenant's transaction under RLS, as for sessions.

### API v1

- Under `/api/v1/`. Authentication only by `Authorization: Bearer <key>`. These paths never read the session cookie, so they join the origin check's cookieless paths. No CORS: keys belong on servers, not in browsers.
- JSON only; the same error shape as the web API (`{ error: { code, message, fieldErrors? } }`); cursor pagination (`limit` up to 100, `cursor`).
- Resources:
  - Contacts: list (filter by email, `updatedSince`), get, create, update, delete, set or remove a subscription, add or remove tags. The same rules as the web app apply, because both call the same contact operations: subscribing needs `consentAttested: true`, someone who unsubscribed is never resubscribed through the API, and a re-created address that was suppressed stays suppressed. `POST /contacts` with `upsert: true` updates an existing contact with that email instead of answering 409 (concurrent upserts of one address take turns). Changing a contact's email keeps the old address on the suppression list if it had unsubscribed, bounced or complained. `updatedSince` returns contacts whose details, subscriptions or tags changed (database triggers on memberships and tags keep `updated_at` current, whatever made the change; deleting a whole audience or tag does not count).
  - Audiences, tags and custom fields: list.
  - Campaigns: list and get, with their totals (read-only; composing and sending stay in the app).
  - E-commerce events: `POST /api/v1/events` (below).
- Not included: creating or sending campaigns, managing team members, billing, or anything a session can do that changes the organisation itself.
- **Rate limits:** 120 requests a minute per key, with `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset` headers and 429 with `Retry-After` above it; requests with a missing or wrong key are limited to 30 a minute per IP address (IPv6 by /64). Kept in memory, like the other limits (one API process, ADR-0001). Plan-based limits arrive with billing (slice 19).
- **Request log (integration log):** one row per v1 request: key, method, route pattern (never the full URL with query values), status, error code, duration, client IP address and time. No request or response bodies. Shown to `integrations:read` in the app; kept 30 days.
- **Documentation:** an OpenAPI 3.1 document at `GET /api/v1/openapi.json` (public, describes only what is listed above), and a reference page in the app built from it.

### Outbound webhooks

- Admins add up to 10 endpoints per organisation: an `https://` URL (checked with the automation webhook rules on save and again on every send), a description and the events it wants.
- Events:
  - `contact.created`, `contact.updated` (fields or tags changed), `contact.deleted`, `contact.subscribed`, `contact.unsubscribed` (per audience);
  - `email.bounced`, `email.complained`;
  - `form.submitted`;
  - `campaign.sent` (a campaign finished sending);
  - `order.placed`, `cart.abandoned` (from the events API);
  - and `ping` from the "Send test" button.
- **Outbox:** an event is written as one delivery row per subscribed endpoint in the same transaction as the change, so a change that rolls back sends nothing and a committed change is never lost. Contacts created by an import do not produce webhook events (an import of 100,000 rows would otherwise queue 100,000 deliveries per endpoint); the import's completion is not an event yet.
- **Payload:** `{ id, type, createdAt, organisationId, data }`. `data` holds the object's current public shape: a contact's id, email, names, status and changed field names, never internal ids beyond the resource's own, and nothing the API would not return to a `contacts:read` key.
- **Signing:** an HMAC-SHA256 signature over the timestamp and the body, in the header `Mailora-Signature: t=<unix seconds>,v1=<hex>`, the same format as automation webhooks, with a secret per endpoint sealed at rest with `DATA_ENCRYPTION_KEY` and shown once when created or rotated. `Mailora-Webhook-Id` carries the delivery's event id for de-duplication. The documentation explains verification (compare in constant time, refuse timestamps older than 5 minutes).
- **Delivery:** by the worker, which claims due rows with `SKIP LOCKED` (at most a few per organisation per round, so one organisation's backlog cannot hold up others), sends with the automation webhook sender, and records the status code, a short error code and the duration. A 2xx response is success. Other responses, timeouts and network errors are retried after 1 minute, 5 minutes, 30 minutes, 2 hours, 6 hours and 24 hours (7 attempts over about 33 hours), then the delivery is failed. Delivery is at least once, and order is not guaranteed.
- **Failing endpoints:** after 50 consecutive failed attempts with no success in between, an endpoint is disabled with a reason and its pending deliveries are failed; an admin can enable it again. Disabling is audited.
- **Turning off by hand** fails the endpoint's pending deliveries too; nothing is queued (test or resend) while it is off.
- **Log:** each endpoint shows its recent deliveries (time, event, status, attempts, response code, error) and can resend one. Delivery rows, with their payloads, are kept 30 days. Each row records the contact its payload describes (`contact_id`, from `data.contact.id`; a resend copies it). Deleting a contact erases its earlier deliveries, sent or waiting: `data.contact` keeps only the id and `data.erased` is set, while the event's own details (an order's id, total and items, the form, which fields changed) stay. Waiting deliveries go out erased, except one the worker has already picked up, which goes out as it was (accepted: the window is the length of one request). The `contact.deleted` event keeps the address until it is delivered or given up on, then a trigger erases it too (AUD-234, 2026-12-27).

### E-commerce events and conversions

- `POST /api/v1/events` (scope `events:write`) accepts `order_placed` and `cart_abandoned`: the shopper's email, the shop's own id for the order or cart (`externalId`), the time, an ISO 4217 currency, a total in the currency's minor units, up to 50 line items (name, SKU, quantity, unit price) and, for carts, an `https://` link back to the cart.
- An event is stored only if the email matches a contact in the organisation; otherwise the answer is `{ matched: false }` and nothing is kept. Mailora does not create contacts from orders: a shopper who never signed up stays out of the marketing database.
- `externalId` is unique per organisation and type, so a shop that retries does not count an order twice (the second request answers with the first result).
- Only events from the last 24 hours start automations, so importing order history emails nobody; older events count for revenue and webhooks. The answer's `attributedCampaignId` is given only to keys that may also read contacts; `matched` is given to every `events:write` key, because a shop needs to know whether the event was kept.
- **Attribution:** an order is attributed to the campaign (or automation email) whose email the contact most recently clicked, if a person (not a scanner) clicked it within the 5 days before the order. The click time used is the first human click per email, already kept on each recipient. Unattributed orders still count towards the organisation's revenue.
- **Reports:** orders and revenue per campaign (campaign report and list), and orders, revenue and attributed revenue on the dashboard for the chosen dates, per currency (shops that sell in several currencies see one line each; no exchange rates). Read from indexed queries over the events table; no rollup is needed at this size.
- **Automation triggers:** **places an order** and **abandons a cart**, each with its own entry rules like the other triggers (only subscribed, emailable contacts in the automation's audience). An abandoned-cart email cannot show the cart's contents yet (merge fields for event data are a follow-up); it can link to the shop.

### Native connectors

Shopify, WooCommerce, WordPress and Zapier are reached through this API and webhooks for now: a shop's own webhook or a plugin calls `POST /api/v1/events` and `/api/v1/contacts`, and Zapier-style tools use the API with a key and subscribe to webhooks. Native, one-click connectors (OAuth apps, marketplace listings) are separate later work.

## Consequences

- API keys are long-lived bearer secrets: anyone who has one acts as the organisation within its scopes. Hashing at rest, scopes, expiry, one-click revocation, the request log and `last_used_at` limit the damage of a leak; there is no IP allow-list yet.
- Webhooks make the **worker** call customer-chosen addresses, as automation webhooks already do; the same firewall advice applies (ADR-0013).
- Payloads in the delivery log hold personal data (emails and names) for up to 30 days, until the contact is deleted (then erased, AUD-234).
- Rate limits were per API process at first; since ADR-0023 they are shared through PostgreSQL, and webhook calls are limited per host.
- New tables: `api_keys`, `api_request_logs`, `webhook_endpoints`, `webhook_deliveries`, `commerce_events`.
