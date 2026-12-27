# Webhooks

Two directions:

- **Outbound:** Mailora tells a customer's system that something happened (a contact subscribed, an
  email bounced), and automation webhook steps call a customer's URL
  ([ADR-0015](../adr/0015-public-api-and-webhooks.md), [ADR-0013](../adr/0013-automation-workflows.md)).
- **Inbound:** providers tell Mailora about bounces, complaints and payments.

## Outbound webhooks

Administrators add up to 10 endpoints under **Integrations**, each an `https://` URL with
the events it wants.

| Event                                                   | When                                                    |
| ------------------------------------------------------- | ------------------------------------------------------- |
| `contact.created`, `contact.updated`, `contact.deleted` | A contact is added, changed (fields or tags) or deleted |
| `contact.subscribed`, `contact.unsubscribed`            | Per audience                                            |
| `email.bounced`, `email.complained`                     | From provider events                                    |
| `form.submitted`                                        | A form was submitted                                    |
| `campaign.sent`                                         | A campaign finished sending                             |
| `order.placed`, `cart.abandoned`                        | From the events API                                     |
| `ping`                                                  | The **Send test** button                                |

### Outbox and delivery

```mermaid
sequenceDiagram
  participant A as API (any change)
  participant P as PostgreSQL
  participant W as Worker (webhooks.tick)
  participant R as Receiver
  A->>P: in one transaction: the change, and one<br/>webhook_deliveries row per subscribed endpoint
  W->>P: app_due_webhook_deliveries: a few per organisation
  W->>W: check the address again (guard)
  W->>R: POST JSON, Mailora-Signature, Idempotency-Key
  alt 2xx
    W->>P: delivered
  else failure
    W->>P: retry later (1m, 5m, 30m, 2h, 6h, 24h)
  end
```

- Written in the **same transaction** as the change: a rolled-back change sends nothing, a committed
  one is never lost.
- **Payload:** `{ id, type, createdAt, organisationId, data }`; `data` is the object's public shape.
- **Fair:** a few deliveries per organisation per round, so one backlog cannot hold up others.
- **At least once:** receivers should drop repeats by the `Idempotency-Key`, which is the event's
  `id` and stays the same on every retry and resend.
- **Failing endpoints:** after 50 consecutive failures with no success, the endpoint is disabled with
  a reason and its pending deliveries fail; an admin can enable it again.
- **Log:** each endpoint lists recent deliveries (event, status, attempts, response code) and can
  resend one. Delivery rows, with their payloads, are kept 30 days. Deleting a contact erases
  its data from earlier deliveries, resent copies included: `data.contact` becomes
  `{ "id": "…" }` and `data.erased` is `true`; the rest of `data` (an order's id, total and items,
  the form, which fields changed) is kept. Deliveries still waiting are sent in that form, unless
  one was already being sent. `contact.deleted` carries the address until it has been delivered
  (or given up on), then it is erased too; a resend sends the erased form.

### Verifying a signature

```text
Mailora-Signature: t=1767225600,v1=5f8e…
```

`v1` is the hex HMAC-SHA256 of `"<t>.<raw body>"` under the endpoint's secret (shown once, rotatable,
sealed at rest). Recompute it over the raw body, compare in constant time, and reject a `t` more than
five minutes old:

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

function verify(rawBody, header, secret) {
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=')));
  const expected = createHmac('sha256', secret).update(`${parts.t}.${rawBody}`).digest('hex');
  const fresh = Math.abs(Date.now() / 1000 - Number(parts.t)) < 300;
  return (
    fresh &&
    expected.length === parts.v1.length &&
    timingSafeEqual(Buffer.from(expected), Buffer.from(parts.v1))
  );
}
```

### The request guard

Sending requests to addresses a tenant chose, from inside the server's network, is server-side
request forgery unless guarded. Every outbound webhook (endpoints and automation steps) uses one
sender with these rules:

- HTTPS on port 443 only; no user name or password in the URL; `localhost`, `*.local`,
  `*.internal` refused.
- The host is resolved once and **every** answer must be public: private, loopback, link-local
  (including cloud metadata at 169.254.169.254), shared, documentation, multicast and reserved
  ranges are refused for IPv4 and IPv6, including IPv4-mapped and NAT64 forms.
- The connection is **pinned** to the checked address, so a second DNS answer cannot redirect it;
  TLS still verifies the certificate for the host name.
- No redirects; 5 seconds for the whole exchange; at most 64 KB of the reply is read, then discarded.

The worker therefore needs outbound HTTPS to the internet; do not give it routes to internal
services it does not need.

## Inbound webhooks

| Path                          | From                   | Authenticated by                                                                                                     |
| ----------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `POST /api/webhooks/ses`      | Amazon SES through SNS | SNS signature (v1 and v2), certificate only from `sns.<region>.amazonaws.com`; topic must be in `SES_SNS_TOPIC_ARNS` |
| `POST /api/webhooks/paystack` | Paystack               | HMAC-SHA512 of the body under the Paystack secret key (`x-paystack-signature`)                                       |

Both are exempt from the origin check (they never read a session cookie), store the event and answer
quickly; the work happens in the same transaction (SES) or in the `billing.event` job (Paystack),
and repeated deliveries change nothing.
