# ADR-0032: A custom MAIL FROM domain with Amazon SES

- **Status:** Accepted, implemented 2026-12-27
- **Date:** 2026-12-27
- **Brief:** deliverability ("custom MAIL FROM").

## Context

With SES, a message's envelope sender (Return-Path) is an `amazonses.com` address. SPF is checked
for that domain, so it never aligns with the organisation's From domain, and DMARC passes only
through DKIM. A custom MAIL FROM domain under the organisation's own domain makes SPF align as well:
a second way to pass DMARC, and a domain of their own in the Return-Path.

## Decision

- **Always set, never required.** When Mailora registers a sending domain with SES (ADR-0011), it
  also sets the identity's MAIL FROM domain to `bounce.<domain>`
  (`PutEmailIdentityMailFromAttributes`), with `BehaviorOnMxFailure: USE_DEFAULT_VALUE`. While the
  records are missing, SES uses its own MAIL FROM, so a domain never stops sending because of
  them, and readiness does not depend on them.
- **Records.** The domain page shows two recommended records for `bounce.<domain>`: an MX
  `feedback-smtp.<region>.amazonses.com` with priority 10 (shown in a row of its own, so the value
  can be pasted into DNS hosts with a priority field) and a TXT `v=spf1 include:amazonses.com ~all`.
  SES looks up only the MX: its MAIL FROM status (`pending` until found, then `verified`) marks the
  MX record. Mailora looks up the TXT record itself with each domain check (an SPF record naming
  `include:amazonses.com`); a failed lookup keeps the last answer. An info note asks for whichever
  is missing once the domain is otherwise verified, and says to leave them out if
  `bounce.<domain>` is already in use.
- **Kept up to date.** Each domain check sets the MAIL FROM domain again if SES has another (or
  none), if SES has given up looking (`FAILED`), so records published late still work, or if its
  behaviour on a missing MX is no longer `USE_DEFAULT_VALUE` (someone changed it in the console),
  which would make sending depend on it. An SES error while setting it keeps the stored state,
  never affects the domain's own status, and is logged by name only (`mailFromError`). An identity
  Mailora does not own is never changed, and its MAIL FROM records are no longer shown. A domain
  whose MAIL FROM name would exceed 253 characters gets none.
- **Stored.** `sending_domains.mail_from_domain`, `mail_from_mx`, `mail_from_status` (`pending` or
  `verified`) and `mail_from_spf_found`, written by the worker's domain check (only the worker
  knows the SES region). Null with an SMTP relay.
- **The label is fixed** (`bounce`). It is the usual choice in SES's own documentation; a domain
  that already uses `bounce.` for something else should not publish these records (sending is
  unaffected).

## Consequences

- With the records, mail through SES passes SPF alignment as well as DKIM.
- The worker's AWS identity also needs `ses:PutEmailIdentityMailFromAttributes`.
- SES's bounces still reach Mailora through SNS (ADR-0010): the MAIL FROM MX points at SES's
  feedback servers, not at a mailbox of the organisation's.
- With an SMTP relay nothing changes; its bounce address is set per installation (ADR-0031).
