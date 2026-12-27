# ADR-0010: Delivery engine — time-sliced jobs, at-most-once sends, consent checked at send time

- **Status:** Accepted, implemented (slice 13)
- **Date:** 2026-12-19

## Context

Slice 12 (ADR-0009) stops at `queued`: recipients and the email are frozen, nothing is sent.
Brief §12 asks for queue-based sending with rate limits, batching, configurable concurrency,
retries, idempotency, provider adapters (Amazon SES first), webhook validation, bounce and
complaint handling, suppression, delivery logs and provider health; §12.2 asks for reliable
unsubscribe with one-click where appropriate. The non-negotiables: never email anyone who is
unsubscribed or suppressed, never send twice, and stay within 2 vCPU / 2 GB.

## Decisions

### 1. One delivery job per campaign, in time slices

`campaigns.deliver` is a pg-boss queue with the `stately` policy and `singletonKey` = campaign
id: at most one waiting and one running job per campaign. The dispatch job enqueues it in the
same transaction that queues the campaign; resuming a paused campaign does the same.

Each run sends for about 30 seconds (at least one recipient), then queues its own continuation, so
campaigns from different organisations take turns on a single worker, a pause takes effect
within seconds, and no job runs longer than its 15-minute expiry. The worker processes one run
at a time (`localConcurrency: 1`); within a run, up to `DELIVERY_CONCURRENCY` messages are in
flight, spaced by a rate limiter (`DELIVERY_RATE_PER_SECOND`, no bursts). The hourly
maintenance job gives a job to every campaign still `queued` or `sending` that has none waiting,
retrying or running (read from pg-boss's table), so a lost job cannot strand a campaign, and a
job delayed by a back-off is not replaced (which would lose the back-off). Resuming a campaign
whose job is waiting out a back-off brings that job forward.

The run checks the clock and the worker's stop signal before every message. At the end of the
slice, or when the worker shuts down, it stops taking recipients and puts back everyone claimed
but not yet tried, so a deploy costs at most the messages already being handed over.

### 2. Claim, re-check, send, record

A run claims up to `DELIVERY_BATCH_SIZE` due recipients with `FOR UPDATE SKIP LOCKED`, moving
them to `sending` with `claimed_at` and `attempts + 1`, after taking a `FOR SHARE` lock on the
campaign (the lock pause and cancel take `FOR UPDATE`).

Just before each message, one query checks again that the campaign is still `sending` (so a
pause or cancel stops the very next message) and that the contact still exists, is `active`, is
subscribed to the campaign's audience and is not on the suppression list. Anyone who
unsubscribed, bounced, complained, was suppressed or deleted since the campaign was queued is
`skipped` with the reason. Segments and exclusions are not re-evaluated: they were applied when
the recipients were frozen.

A send is recorded, with the provider's message id, as soon as the provider accepts it, so a
bounce event that arrives a second later finds it. Refusals and temporary failures are recorded
when the batch ends, once the run knows whether the batch means the provider is in trouble.
Recipient statuses: `pending`, `sending`, `sent` (accepted by the provider), `failed` (with a
code), `skipped`.

### 3. At most once

A provider cannot tell us whether a message it never acknowledged was sent, and SES has no
idempotency key. So a message is retried only when we know it was not accepted: the server
replied with a refusal, or the connection failed before a session existed. A connection that
broke or timed out mid-session, an SES timeout or 5xx, or anything unexpected becomes `failed`
with `unknown_outcome` at once. A recipient left in `sending` (the worker died between the send
and the write) gets the same after 20 minutes. A duplicate email is worse for the recipient and the sender's reputation
than one missing email, and the log shows exactly who is affected.

### 4. Provider adapters and error classes

One provider per installation (`DELIVERY_PROVIDER`): `smtp` (any provider's SMTP relay; the
local catcher in development and end-to-end tests) or `ses` (SES v2 `SendEmail` with the raw
MIME message built by nodemailer; the AWS SDK is loaded only when configured). Adapters never
throw for provider errors; they classify them and keep only a short code, because provider
replies can quote the recipient's address:

- `refused` — this message will not be sent (SMTP 5xx on RCPT/DATA, SES `MessageRejected`):
  recipient `failed`, `refused_by_provider`.
- `temporary` — a 4xx reply, or no connection: retried after 5 minutes, 30 minutes and 2 hours,
  then `failed` (`gave_up`) after 4 attempts.
- `throttled` — SES throttling, SMTP 421 or an enhanced `4.7.x` status: the run stops, puts the
  recipient back uncounted and continues after 30 seconds (doubling while nothing is accepted).
  The worker logs a warning that `DELIVERY_RATE_PER_SECOND` may be above the provider's rate.
- `unknown` — see §3.
- `systemic` — credentials, sender identity (including SES's "not verified" rejection),
  suspended or paused account, quota: the campaign pauses with the reason and the recipient is
  put back untouched.

Relay rejections are never treated as bounces (a relay's 5xx is usually its policy, not proof
the mailbox does not exist). Provider health is protected in two more ways: a batch in which
nothing was accepted and 5 messages (or all of a smaller batch, from 2) failed temporarily is an
outage — temporary failures are put back uncounted, the run backs off (1, 2, 4… up to 15
minutes) and after six back-offs pauses the campaign; a batch in which nothing was accepted and
10 were refused (or all of a smaller batch, from 3) pauses the campaign with the recipients put
back (almost always a sender or account problem, not the recipients). SES requests time out
after 5 seconds connecting and 30 seconds waiting, so a hung request cannot hold the delivery
slot.

Failover between providers is not implemented: switching provider mid-campaign cannot know what
the first provider accepted, so it could send twice (brief §12: only where safe).

### 5. Rendering once, personalising per recipient

The first run renders `sent_document` once (in the worker's render thread, released when idle)
into HTML and text with opaque merge tokens (ADR-0006), stored in `campaign_contents` and
deleted when delivery ends. Each recipient's copy is filled in with `fillMergeFields` (values
escaped or validated per context) and a personal unsubscribe link. A document that cannot render
fails the campaign before anything is sent.

### 6. Unsubscribe links and RFC 8058

Each message carries a token naming the organisation, campaign and contact, signed with
HMAC-SHA-256 (truncated to 128 bits) under `UNSUBSCRIBE_SECRET`, shared by API and worker.
Tokens hold ids only, never expire, and are compared in constant time.

- The footer link (`{{unsubscribe_url}}`) opens `/unsubscribe/<token>`, a public page that asks
  before unsubscribing: link scanners open links, so a GET never changes anything.
- `List-Unsubscribe: <https://…/api/unsubscribe/<token>>` and
  `List-Unsubscribe-Post: List-Unsubscribe=One-Click` let mail clients unsubscribe with one
  POST (form-encoded or multipart, no cookies, no Origin header). That path, and webhooks, are
  exempt from the CSRF origin check because they never read the session cookie.
- Requests are rate limited per link (10 a minute), not per address: mailbox providers send
  one-click requests for all their users from a few shared servers.
- Unsubscribing sets the membership in the campaign's audience to `unsubscribed` (source
  `unsubscribe_link`, with the IP in the contact's history), or every membership if that
  audience no longer exists, and counts it against the campaign. Repeating it changes nothing.

### 7. Provider events (SES through SNS)

`POST /api/webhooks/ses` is off unless `SES_SNS_TOPIC_ARNS` lists the topics to accept. Every
message must pass SNS signature verification (versions 1 and 2) with a certificate fetched only
from an HTTPS `sns.<region>.amazonaws.com` URL (no redirects, size-limited, cached), so a forged
message can neither be accepted nor make the server fetch an arbitrary address.
Subscription confirmations are confirmed by visiting the (verified, SNS-hosted) `SubscribeURL`.

Events find their recipient by the provider's message id (or the Message-ID header SES quotes)
through `app_find_campaign_recipient`, a `SECURITY DEFINER` function that returns one row's ids
and nothing else; the change is then made inside that organisation's RLS context.

- Delivery → `delivered_at`. Soft bounce → recorded. Hard (permanent) bounce → recorded and the
  contact's address becomes `bounced`. Complaint → recorded and the address becomes
  `suppressed`. Reject → `failed`.
- A hard bounce or complaint whose contact was deleted, or changed its address, since the send
  acts on the address that was mailed. Mailora sends each message to exactly one address, so that
  is the message's only `destination` (validated and normalised); if the event also lists
  `bouncedRecipients` / `complainedRecipients` (a DSN's Final-Recipient, which forwarding or a
  hostile mail server can set to anything), the destination must be among them, else nothing is
  done. Its SHA-256 goes on the organisation's `suppressed_addresses` (reason `bounced` or
  `suppressed`), and whichever contact holds that address now is marked (a hard bounce changes only
  an active one), with `afterSend: 'contact deleted' | 'address changed'` in its history. A contact
  that moved to another address is left alone (AUD-161, review AUD-436, AUD-437).
- Privacy: this is the same hash that deleting a bounced, suppressed or unsubscribed contact keeps.
  It is new only for a contact deleted while active (for example on an erasure request) whose late
  bounce or complaint then arrives: the organisation keeps a one-way hash of an address it may not
  mail, the minimum needed to honour the suppression.
- The linked contact and any contact holding the mailed address are locked in one statement, in
  id order, before the recipient row. A contact created at the very moment the event is applied
  can stay `active` while its address is listed; it is still never mailed, because recipient
  selection and the send-time check both look at the hash (AUD-441, accepted).
- Each change applies once (conditional updates), so repeated SNS deliveries add one history
  entry, not several. Events for mail Mailora did not send are acknowledged and ignored, except
  that one for mail sent in the last 2 minutes gets a 503 so SNS redelivers it (about 20 seconds
  later), in case it raced the send's write.
- Locks are taken contact first, then the recipient, the same order as unsubscribing and contact
  deletion, so a complaint and a one-click unsubscribe at the same moment cannot deadlock.
- Certificates are fetched only from `https://sns.<region>.amazonaws.com/SimpleNotificationService-<id>.pem`.

### 8. Pause, resume, cancel, delete

Pause (`queued`/`sending` → `paused`) and cancel (also from `paused`) need `campaigns:send`.
Recipients already handed to the provider stay sent; cancelled campaigns never send the rest,
and the campaign page counts them as "never sent". Cancelling drops the rendered copy. A
campaign that started sending can no longer be deleted (archive it instead), so its results
stay; one that failed before sending anything (the email could not be rendered) still can. Recipient rows survive contact deletion with `contact_id` cleared (AUD-145).

## Not in this slice

- Sending-domain verification (SPF/DKIM/DMARC) and the deliverability dashboard (slice 14).
- Open and click tracking, analytics (slice 15).
- Per-organisation provider settings and sending quotas (billing / super-admin slices).
- Bounce handling for plain SMTP providers (asynchronous bounce emails need an inbound mailbox).
- Soft-bounce thresholds (several soft bounces → bounced).

## Consequences

- Throughput is bounded by `DELIVERY_RATE_PER_SECOND` for the whole installation; one worker
  process is assumed. Several worker processes would each apply the rate.
- A graceful shutdown costs at most the messages being handed over. A crash also loses the
  batch's held refusals and temporary failures and the recipients claimed but not yet tried
  (all become `unknown_outcome` after 20 minutes). Never a duplicate.
- Network trouble mid-session marks the affected recipients `unknown_outcome` rather than
  retrying them: up to 5 per outage before the run backs off.
- Changing `UNSUBSCRIBE_SECRET` breaks unsubscribe links in emails already sent; rotation needs
  a second accepted key (the token has a version byte for that).
