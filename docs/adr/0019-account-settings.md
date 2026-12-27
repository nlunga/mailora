# ADR-0019: Account settings and organisation rename

- **Status:** Accepted, implemented in slice 22a
- **Date:** 2026-12-26
- **Brief:** §6 (user profiles, secure sessions, permission management, audit logging); AUD-362.

## Context

Until slice 22a a signed-in user could not change their name, email address or password (only
reset a forgotten one by email), and an organisation could not be renamed. The owner chose
(2026-12-26) to split AUD-362: slice 22a for these settings, slice 22b for two-factor sign-in, and
for an email change to take effect only once the new address confirms it.

## Decision

### Name

`PATCH /api/account/profile` changes `users.name` (the same rules as at registration: no line breaks
or control characters, because names appear in email headers and bodies). Audited.

### Password

`POST /api/account/password` needs the current password and a new one that differs from it.

- The current password is checked through `app_credentials_for_email`, as at sign-in (the app role
  cannot read password hashes, AUD-022). A wrong one counts towards the same per-account limit as
  sign-in, so a session left open cannot be used to guess it; while the limit lasts, sign-in and
  these checks are refused for the account.
- On success: every other session of the user is deleted and the current one stays; unused
  password-reset links are deleted (one sent earlier would undo the change); the user is emailed a
  notice. Audited (`auth.password_changed`; failures `auth.password_confirm_failed`).

### Email address

The address changes only when a link sent to the new address is opened and confirmed.

1. `POST /api/account/email` needs the current password. It cancels any earlier request, stores
   the new address in `users.pending_email` with `pending_email_expires_at` 24 hours ahead
   (migrations 0030 and 0031), audits both addresses, and queues two jobs. The answer is the same
   (`202 sent`) whether or not the address is free.
2. **To the current address, at once:** "someone asked to move your account to x; if it wasn't you,
   reset your password", with a reset link. A password reset cancels the change, so the owner can
   stop a takeover while the link is still unopened (AUD-389).
3. **To the new address:** if another account uses it, a notice that nothing changed (naming no
   one) and no link; otherwise a 24-hour single-use link `/confirm-email?token=…`. The token stores
   the address it confirms (`user_tokens.address`) and only its hash. Either way the request stays
   pending until it expires, so neither the answer nor the session shows which addresses have
   accounts (AUD-392). A retry of the job replaces the link.
4. `/confirm-email` shows a **Confirm new address** button; nothing happens on opening, so a mail
   scanner that runs the page changes nothing (AUD-394). Confirming (`POST
/api/auth/email-change/confirm`, no session needed: the link may be opened on another device)
   in one transaction consumes the token and refuses unless the account is unlocked, the request
   has not expired and the token names the address still pending (AUD-393). Then the pending
   address becomes `users.email`, `email_verified_at` is set (opening the link proves the
   address), unused reset and verification links (sent to the old address) are deleted, and both
   addresses are audited. If another account registered the address meanwhile, the unique index
   refuses it: 409 `EMAIL_TAKEN`, nothing changes.
5. The previous address is then emailed a notice naming the new one. That job carries the previous
   address, the one job that holds an address: after the change the database no longer has it
   (AUD-386).

A pending change is cancelled, and its link voided, by **Cancel change** (`DELETE
/api/account/email`, audited), by a password reset or change, and by an administrator locking the
account (the lock function, migration 0031). An expired request is no longer shown.

Sessions are not ended by an email change: the person confirming may be signed in elsewhere, and
the change already needed the password.

### Organisation name

`PATCH /api/organisation` renames the active organisation, with the existing `organisation:update`
permission (owners and administrators). The body names the organisation meant, and a rename is
refused (409) if it is not the active one, so a page left open after switching organisation in
another tab cannot rename the wrong one (AUD-396). The slug does not change, so links and forms already shared
keep working. The body is checked after the permission (AUD-372's rule for new routes). Audited
with the old and new names. Issued invoices keep the buyer name they were issued with; everything
else uses the current name, including what contacts see: hosted forms and their confirmation
emails, the unsubscribe page and the organisation-name merge field (AUD-395).

## Consequences

- The brief's "user profiles" item is met; "multi-factor authentication support" waits for 22b.
- An attacker who has both a session and the password can ask to move the account. The owner is
  warned at the current address at once, and a password reset (or an administrator's lock) stops
  it. Once confirmed, the previous address is told, with a link (7 days, one use) that restores it,
  replaces the password with an unknown one (whoever made the change knew it), ends every session,
  voids pending links and the undo links of later changes, turns off two-factor sign-in turned on
  around or after the change, and sends a password reset (AUD-387, AUD-453).
  Two-factor sign-in (22b) narrows this further.
- Neither the email-change form nor the session reveals which addresses have accounts;
  registration still does (AUD-004, kept by the owner).
- The security matrix lists the account routes as self-service (any role) and the confirmation as
  public by token.
