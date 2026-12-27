# ADR-0030: A limit on soft bounces in a row

- **Status:** Accepted, implemented 2026-12-27
- **Date:** 2026-12-27
- **Brief:** deliverability ("soft bounce thresholds").

## Context

A hard bounce (the address does not exist) already marks a contact's address `bounced`, so nothing
more is sent to it (ADR-0010). A soft bounce (a full mailbox, a server briefly refusing) was only
recorded. An address that soft-bounces every time is effectively dead, and mailing it again and
again hurts the organisation's reputation with mailbox providers.

## Decision

- **A count per contact.** `contacts.soft_bounces` counts the soft bounces since the last email
  delivered to the address. A soft-bounce event adds one (once per message, however often the
  provider repeats it; capped at 100, and checked in the database). A delivery event to the
  address the contact still holds sets it back to 0, on the first report of that delivery only: a
  late or repeated one for an older message does not undo newer soft bounces. So does a person setting the address active again, or changing the contact's
  address: the count belonged to the old state.
- **A limit per organisation.** `organisations.soft_bounce_limit`: 2 to 10, or null (never);
  3 by default. When the count reaches the limit, an active address becomes `bounced`, with a
  contact history entry noting the count and the limit, shown as "Marked bounced after N temporary
  bounces in a row". Lowering the limit does not mark anyone
  at once: it applies at their next soft bounce.
- **Where it is set.** **Deliverability → Soft bounces**, by people who manage deliverability
  (`PATCH /api/deliverability/settings`, `deliverability:manage`, audited as
  `deliverability.settings_updated` with the old and new values). The overview returns
  `softBounceLimit`. A contact's page says when its last emails bounced temporarily.
- **Which soft bounces count.** Only those that say something about the address. SES's
  `ContentRejected`, `AttachmentRejected` and `MessageTooLarge` are refusals of the message, not
  of the address, so they do not count: a template that trips one company's content filter must
  not mark everyone there bounced. A soft bounce counts only when the mailed address is known
  (the message's only destination).
- **Which events count.** Provider events (SES through SNS today; bounces read from a mailbox
  next, slice E2) go through the same path. A soft bounce whose contact was deleted, or whose
  address changed since the send, counts for nobody. Delivery events now carry the mailed address
  (the message's only destination) so a delivery to an old address resets nothing.
- **Locks.** The contact is locked before the recipient row, as for every other event, including
  the delivery reset, which reads the recipient's contact without a lock first.

## Consequences

- Repeatedly refused addresses stop being mailed without anyone watching for them.
- A delivery event now costs a primary-key read of the recipient and one update of the contact by
  id, which changes and locks nothing unless the count is above 0.
- With an SMTP relay, the count moves only when bounces are read from a bounce mailbox
  (ADR-0031). A relay reports no deliveries, so a message that drew no bounce within 3 days counts
  as delivered (ADR-0031).
