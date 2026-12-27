# ADR-0031: Bounces read from a mailbox, for SMTP relays

- **Status:** Accepted, implemented 2026-12-27
- **Date:** 2026-12-27
- **Brief:** deliverability ("bounces from plain SMTP providers"). The owner chose to poll a
  mailbox over IMAP.

## Context

With Amazon SES, bounces arrive as signed SNS events (ADR-0010). An SMTP relay sends nothing back:
the bounce report (a delivery status notification, RFC 3464) goes to the message's envelope sender,
which was the organisation's own From address. Mailora never saw it, so bad addresses were mailed
again and again, and the soft-bounce limit (ADR-0030) could not work.

## Decision

- **A bounce address.** `DELIVERY_BOUNCE_ADDRESS` (worker) names a mailbox kept for bounce reports.
  With it, each message's envelope sender (Return-Path) is
  `<local>+<recipient id>.<signature>@<domain>`. The signature is an HMAC-SHA256 of the recipient
  row and the address mailed, keyed with the unsubscribe secret and a purpose label of its own,
  cut to 80 bits and written in lower-case hex (some systems lower-case envelope addresses). The
  local part may have at most 27 characters, leaving room for the token. The From header is
  unchanged. SPF is now checked for the bounce domain, which must allow the relay, and never
  aligns with an organisation's From domain: DMARC rests on the DKIM signature alone, so the relay
  must not change the message (no click tracking, footers or re-encoding).
- **Reading it.** `DELIVERY_BOUNCE_IMAP_URL` (`imaps://user:password@host/mailbox`; plain `imap://`
  outside production only) is read by the worker every 5 minutes (`delivery.bounce-mailbox`,
  singleton, `2-59/5`). Each poll takes at most 200 unread messages, oldest first, and stops taking
  them after 4 minutes. The IMAP server parses the MIME structure: only the `message/delivery-status`
  part of a `multipart/report` is downloaded (at most 64 KB), from messages of at most 1 MB. Both
  settings are required together, and only with `DELIVERY_PROVIDER=smtp`.
- **What is believed.** A report is used only if it reaches a bounce address with a token (To,
  Delivered-To, X-Original-To, Envelope-To), and the token's signature matches the recipient row
  it names and an address the report says failed: its Original-Recipient (the address mailed) or
  its Final-Recipient (after forwarding). The recipient row is found by id
  (`app_find_campaign_recipient_by_id`, SECURITY DEFINER, sent recipients only, ids returned).
  Anyone who saw the Return-Path (in practice, the recipient) could forge a report, but only about
  their own address, which they can already unsubscribe.
- **What it means.** Enhanced status codes map to the bounce kinds SES uses, so the same handling
  applies (`applyProviderEvent`). Only codes about the address are hard: x.1.x (except x.1.7 and
  x.1.8), x.2.x except mailbox full, and x.0.x. Everything else is soft:
  - counted towards the soft-bounce limit: 4.x.x, mailbox full (x.2.2), system trouble (x.3.x)
    and network or routing trouble (x.4.x, such as a domain down past the relay's retry time);
  - not counted, because they say nothing about the address: refusals of the message (x.3.4 too
    large, x.6.x, x.7.x content and policy), of the sender (x.1.7, x.1.8: the bounce domain) and
    protocol trouble (x.5.x).

  The time is the report's Last-Attempt-Date, or when it was read. Reports of delays and
  successes only apply nothing.

- **Soft bounces "in a row" without delivery events.** A relay never says a message was
  delivered, which would have made the count of ADR-0030 a count of soft bounces ever. A message
  sent to the contact after its last counted soft bounce, and before this one, that drew no bounce
  within 3 days is taken as delivered: the count starts again at this one
  (`contacts.soft_bounce_sent_at`). This applies with SES too, where it rarely matters.
- **What happens to the mail.** Reports are deleted once applied or already known, as are reports
  of delays and successes only. Anything else is kept and marked with the IMAP keyword
  `$MailoraSkipped`, never looked at again: an auto-reply, a person's message, a report that is not
  understood or fails verification, one about a recipient Mailora has not sent to, a message over
  1 MB. People may read the mailbox without changing anything. A message whose handling fails is
  marked `$MailoraRetry` and the poll stops; failing again, it is kept as skipped, so one bad
  message cannot hold up the rest. On a server that refuses keywords of the client's own, `\Seen`
  marks skipped messages and a failing message is skipped at once. Deletion expunges: without the
  UIDPLUS extension, that removes every message marked deleted in the mailbox, another reason to
  keep it for bounce reports. Connection and sign-in failures (including the client's own error
  events, which would otherwise end the worker) are logged without the address or password, and
  config errors never repeat the IMAP address. The poll stops when the worker shuts down.

## Consequences

- Hard and soft bounces through an SMTP relay now count, as with SES. "Delivered" stays unknown
  (DSNs report failures).
- The relay must pass the envelope sender through. Relays that replace it with their own bounce
  domain (many hosted services do) send their reports elsewhere; use their webhooks or SES.
- The mailbox must accept plus addresses and be kept for bounce reports, because handled
  reports are deleted.
- Complaints (feedback-loop reports) are not read from the mailbox.
- Changing `UNSUBSCRIBE_SECRET` makes later reports about earlier sends fail verification (they
  are kept, as skipped), as it breaks earlier unsubscribe links.
- Tests use a fake mailbox. The IMAP adapter was checked by hand against a local GreenMail
  server (reading, keywords, deletion), not in the automated suite.
