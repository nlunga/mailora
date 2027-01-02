# ADR-0038: Real email from a staging server, for a limited time

- **Status:** Accepted, implemented 2026-12-29
- **Date:** 2026-12-29
- **Brief:** operations. Asked for by the owner: a strict control that cannot be turned on by mistake
  and that expires.

## Context

A staging server sends everything to a mail catcher (Mailpit), so nothing reaches a real address.
Sometimes a test needs a real inbox: how Gmail shows an email, or whether it lands in spam. Changing
the server's SMTP settings for that is easy to forget, and would then send staging email for ever.

## Decision

- The catcher stays the server's provider. Its answer alone decides what a campaign, an automation
  or a job records. While an administrator has **real email** on, each message the catcher accepted
  also goes through a second relay (`STAGING_LIVE_SMTP_*`) to its real recipient.
- Only a server with `STAGING_LIVE_EMAIL=true` has the control. The API and the worker refuse to
  start with it and a live Paystack key, or with Amazon SES as the usual provider.
- Turning it on needs an admin session and, checked on the server: one of four durations (15
  minutes, 1, 4 or 24 hours; none chosen in advance), a reason, the phrase `SEND REAL EMAIL`, and a
  **new** authenticator code. The database checks the code by the same rules as the portal's sign-in
  and counts wrong ones together with it.
- It always ends. The table refuses a period over 24 hours, an open period cannot be extended, and
  the worker asks the database before every message, so expiry needs no job to run. If the database
  cannot answer, no real copy goes out.
- Turning it off is one click on a banner shown on every page of the portal, with no questions.
- Both are in the audit log, with the reason, the end and the number sent.

## Consequences

- It covers the whole server: every organisation, and sign-up and password emails.
- What counts is when a message is sent, not when it was written: a campaign still sending when the
  time is up reaches only part of its list, and the rest is in the catcher alone.
- A real copy that fails is counted in the portal (a short code, never an address) and not retried:
  Mailora's reports show the catcher's result. A slow relay may hold a message up for 20 seconds.
  One that times out may still arrive, so the portal says "not sent, or not confirmed". Until the
  relay answers it, no other copy is handed over (`relay_busy`), so none pile up and go out after
  real email is turned off; copies already handed over at that moment still can.
- The worker refuses to start when the usual SMTP server is the live relay itself. It cannot tell
  whether another server is really a catcher: that is for whoever sets up the server.
- Bounces of real copies are not tracked. The two copies have different Message-IDs.
- Campaigns are sent from the customer's own verified domain, which the relay must also accept.
