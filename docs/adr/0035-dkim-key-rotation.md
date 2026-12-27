# ADR-0035: DKIM key rotation per sending domain

- **Status:** Accepted, implemented 2026-12-28
- **Date:** 2026-12-28
- **Brief:** deliverability and security ("key rotation"). Recorded as out of scope in ADR-0011,
  whose selector unique to each domain row left room for it.

## Context

Each sending domain has one 2048-bit DKIM key (ADR-0011), published by the customer under a
selector of its own. A key may need replacing: on a schedule, after a suspected exposure (see
ADR-0034's leak guidance), or when a customer's policy asks for it. Replacing it must not stop
sending, and must not leave mail signed with a key whose record has already gone.

## Decision

- **A second key.** An owner or admin starts a rotation on a domain whose DKIM record is verified.
  Mailora generates a new key under a new selector, seals it like the current one (the same row
  context, so the switch moves the sealed value without opening it) and shows its TXT record,
  labelled **New DKIM key**, beside the current record. The current key keeps signing.
- **The switch.** Each domain check also looks up the new record. Once Mailora finds it, under the
  row's lock:
  - with Amazon SES, the identity is given the new selector and key
    (`PutEmailIdentityDkimSigningAttributes`) first;
  - with an SMTP relay, Mailora signs each message itself, so the database switch is all there is.
    The row then takes the new key as current, keeps the old selector, and the event is audited.
    A rotation cancelled or replaced while the check ran is left alone.
- **SES confirming.** AWS does not document whether a verified identity goes back to `PENDING`
  when its key changes. The new record is already published and found, so for 72 hours after a
  switch an identity that SES still marks verified for sending, with DKIM pending under the new
  selector, keeps the domain in service. After that, the usual rule applies (verified and DKIM
  `SUCCESS`).
- **Ownership.** An SES identity under any of the domain's selectors (current, next, previous) is
  Mailora's. A switch SES took but the database did not record is finished at the next check
  without sending the key again; an identity under another of the domain's selectors is given
  back the key in use. Removing a domain removes its identity under any of them. An identity under
  a selector Mailora never issued is never changed.
- **The old record** stays published for a week, since receivers may check mail signed before the
  switch (delayed, retried or forwarded). The page says so, then says it can be removed, and stops
  mentioning it after 30 days.
- **Cancelling** a rotation discards the new key, until its record is found: from then on SES
  may already hold the new key (a switch whose database write failed), and forgetting its
  selector would make the identity look like someone else's.
- **One at a time.** A new rotation starts only a week after the last switch, so the old record
  the page tells the customer to remove is never forgotten.
- **Checks.** A domain with a rotation in progress is checked hourly for the first week, as a new
  domain is; after that every 12 hours. A found record that could not be switched to is shown as
  such, and tried again at each check.
- **Locks.** Starting or cancelling waits at most 3 seconds for a check holding the row (which
  may be talking to SES), then asks the user to try again.
- **Data key rotation (ADR-0034)** covers the new sealed column: it is in `SEALED_COLUMNS` and the
  listing function (migration 0054).

## Consequences

- Customers publish one extra record per rotation and remove one a week later; campaigns keep
  sending while they do. After a suspected exposure, the old record should go as soon as the switch
  is done: the page and the manual say so.
- If SES really does stop signing while it confirms a changed key, mail sent in that window may go
  unsigned or be refused; delivery's existing handling of provider refusals pauses campaigns.
  Mailora switches only after its own lookup finds the record, which keeps the window short.
- Rotation is per domain, by hand. Automatic yearly rotation would need customers to publish a
  record each time, so it is left to them.
