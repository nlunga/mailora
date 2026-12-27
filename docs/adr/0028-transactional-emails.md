# ADR-0028: Transactional emails sent through the API

- **Status:** Accepted, implemented 2026-12-27
- **Date:** 2026-12-27
- **Brief:** §11, campaign types ("transactional").

## Context

Organisations send emails that are not marketing: a receipt, a password-reset link, a shipping
notice. Their own app decides when, and to whom. They want to design those emails in Mailora, send
them from their verified domain, and see what happened, like their campaigns. The delivery engine
(ADR-0010) already sends any campaign's recipient rows; automation emails (ADR-0013) showed that a
campaign can stay `sending` and take new recipients over time. API v1 (ADR-0015) gives keys with
scopes, rate limits and a request log.

## Decision

### A kind of campaign

`campaigns.kind` gains `transactional`. People make one from **New campaign** by choosing
"Transactional email". It is listed with the campaigns, marked "Transactional". Like a campaign it
has a sender, a subject, its own copy of an email edited in the builder, tracking settings, the
checks and test sends. It has **no audience, segment, exclusions or A/B test**: the API refuses
those settings for it (400), and refuses data fields for a regular campaign.

**Data fields** (`campaigns.data_fields`, up to 20 keys, lower-case letters, digits and
underscores) are the values each request may fill in. The subject and the email use them as
merge tags `{{data.<key>}}`, with a fallback as for any tag (`{{data.total|unknown}}`). The checks
and the builder (its lint and its preview, which is told the design's id) know these tags, so an
unknown one is still an error.

### Checks

The same checks as a campaign's, except: no recipients are counted, and **no unsubscribe link is
needed** (the rule that blocks a campaign without one does not apply, and no notice says it is
missing). A receipt is not a list email. The email may still include an unsubscribe link.

### Lifecycle

- **Draft → sending.** `POST /api/campaigns/:id/start` (`campaigns:send`) runs the checks, stores
  the email that will be sent (`sent_document`) and sets `sending`. It is never scheduled; a
  regular campaign is never started.
- **Sending.** Each API request adds a message and wakes delivery: it queues a run, and brings a
  run that waits for another message's retry forward to now (`jobs/wake.ts`, shared with resume),
  so a new message never waits behind a retry. Delivery goes idle (like an automation email) when
  nothing is left, instead of completing. Messages are counted from their rows; the campaign's
  `recipient_count` is not used.
- **Paused.** Requests are accepted and kept (no delivery job is queued). When a person paused it,
  or Mailora paused it for a problem that needs a person (its sending domain, its content), the
  email and its settings **can be changed** (`isCampaignChangeable`); resume checks it again,
  refuses with the problems if it no longer passes, stores the new version and drops the stored
  render, so the next message uses the new version. When Mailora paused it for the month's emails
  or a suspension, it resumes by itself, so it **cannot be changed** until a person resumes it.
- **Changing safely.** Storing a render happens under the campaign's row lock and only if the
  email rendered is still the one to send; a render another run stored first is used instead.
  Each run remembers which stored render it sends and stops before its next batch if a newer one
  replaced it. Link numbers (`campaign_links`, used by click tracking) are kept per URL across
  versions: a URL keeps its number and new URLs are numbered after the highest, so links in emails
  already sent still lead where they did. Past 500 URLs in all, new links are not tracked.
- **Not preparable.** If the email cannot be rendered, it is **paused** (cause `content`, with a
  reason), never failed: earlier messages and the app's requests are kept, and the email can be
  changed and resumed.
- **Cancelled** ("Stop for good"). Requests are refused (409 `TRANSACTIONAL_NOT_LIVE`); the data
  of messages never sent is deleted.

### The API

`POST /api/v1/transactional/:id/send` with scope `transactional:send` (a new key scope):

```json
{
  "to": "person@example.com",
  "firstName": "Nia",
  "data": { "order_id": "A-100" },
  "idempotencyKey": "order-A-100"
}
```

1. The email must be this organisation's and transactional (else 404). Requests share a lock on
   its row, so they run side by side, while a pause, cancel or resume waits for them.
2. **Idempotency.** A key already used for this email returns the first message (200,
   `duplicate: true`) and sends nothing, even if the email has been stopped since. The same key for
   another address is refused (409 `IDEMPOTENCY_KEY_REUSED`): a key names one email to one person.
   The data is not compared (it is deleted once sent). Requests with one key take turns (an
   advisory lock), and a unique index on `(campaign_id, idempotency_key)` backs it.
3. The email must be sending or paused (else 409 `TRANSACTIONAL_NOT_LIVE`).
4. Every `data` key must be one of its data fields (400 naming each unknown key). Values are text
   (up to 2,000 characters, no control characters except line breaks and tabs), numbers, booleans
   or null, at most 32 KB in all (400); the row's check bounds the stored data at 64 KB. Line
   breaks and tabs become spaces in the email, as in any merge tag.
5. The plan's **monthly emails** (ADR-0016) must have room for this message on top of the
   organisation's transactional messages still waiting (402 `PLAN_LIMIT`), so a burst is refused
   rather than kept, data and all, until next month. Delivery counts each message when it is sent.
6. **The address as a contact.** An existing contact is used as it is. A new address becomes a
   contact with the given names, in no audience, with no subscription (the plan's contact limit
   applies; requests for one new address take turns). Its suppression list entry, if any, is
   honoured as for any new contact.
7. A `campaign_recipients` row with `transactional = true`, the request's `data` and key. The
   unique `(campaign_id, contact_id)` index excludes these rows, so one person can get many
   receipts. Answer 202 with the message.

`GET /api/v1/transactional/messages/:messageId` (same scope) returns a message's status, failure
and times (sent, delivered, bounced, complained, opened and clicked by a person, ADR-0012).

### Delivery

- **Subscription is not required**: a person who unsubscribed from every list still gets their
  receipt. **Bounced, complained and suppressed addresses are still skipped**, so a bad address
  does not hurt the domain's reputation.
- No `List-Unsubscribe` or `List-Unsubscribe-Post` headers (there is no list); `Feedback-ID` stays.
- `{{data.<key>}}` is filled from the row's data, as text.
- **The data is deleted when the message is settled** (sent, failed, skipped, or of unknown
  outcome); it stays only while the message may still be retried. Stopping the email deletes the
  data of messages never sent, and deleting a contact deletes the data of their waiting messages
  (a trigger clears it when the foreign key sets `contact_id` to null, migration 0046, so every
  way of deleting a contact does it). It is never in the logs.
- Tracking, bounces, complaints and the report work as for a campaign.

## Consequences

- A transactional email's own report (on its page) counts all its messages so far. The analytics
  overview and the campaign comparison cover regular campaigns only, as they already did for
  automation emails: a receipt is not campaign performance. Order attribution (ADR-0015) credits
  the last email a person clicked, of any kind, so a click in a receipt can be credited with the
  next order, as a click in an automation email already could.
- A live transactional email stays `sending` for as long as it runs, so its page refreshes its
  counts every 30 seconds (not every 4) and does not poll its delivery log. Its counts and report
  are computed from all its messages, so they grow with its use; incremental figures are left for
  later.
- Migration 0045 rebuilds a unique index on `campaign_recipients` and adds a checked constraint,
  which lock the table briefly while they run: on a large installation, run it at a quiet time.
- The API request log records the route, status and error code, never the body, so request data
  is not logged.
- Someone with `campaigns:send` decides what the API may send: an API key with
  `transactional:send` can send only started transactional emails, to any address, with only the
  declared data, and each one counts against the month's emails.
- A key with the scope can make contacts (in no audience); that is the point of a receipt, and the
  contact limit bounds it.
- Not done: attachments, per-request subjects, and sending without a designed email. Sending to
  more than one address in a request is left out; an app sends one request per person.
