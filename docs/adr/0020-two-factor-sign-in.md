# ADR-0020: Two-factor sign-in for ordinary accounts

- **Status:** Accepted, implemented in slice 22b
- **Date:** 2026-12-27
- **Brief:** §6 (multi-factor authentication support, secure sessions, audit logging); AUD-362.

## Context

Until slice 22b only platform administrators had a second factor (ADR-0017). The owner chose
(2026-12-26) optional two-factor sign-in for every account, with an authenticator app (TOTP) and
single-use recovery codes. SMS, email codes and passkeys were not chosen.

## Decision

### Codes are checked in the database

As for administrators, the application never checks a code itself. Migration 0032 adds
`user_mfa` (the secret, the last time step accepted and a wrong-code count) and
`user_recovery_codes` (SHA-256 of each code). The application role has **no privileges** on either
table, so it cannot read a secret back once set up. `users.mfa_enabled_at` says whether it is on;
the application may read it but only the functions write it.

`mfa_code_check` (internal, not executable by the application role) takes a user and a code:

- six digits: the TOTP code of the current 30-second step or one either side (SHA-1, six digits,
  what every authenticator app uses; the same `admin_hotp` as administrators). A step is accepted
  once, so a code seen over someone's shoulder cannot be replayed;
- ten base32 characters (spaces, dashes and case ignored): an unused recovery code, then marked
  used;
- five wrong codes pause code checks for 15 minutes from the first of them; from the third pause
  within 24 hours the pause is an hour (migration 0033). The user's row is locked while a code is
  checked, so parallel guesses are counted too. Wrong codes are audited (`auth.mfa_failed`), and
  each pause (`auth.mfa_throttled`): at sign-in, and when turning it off or making new codes, the
  user is emailed that someone entered their password and several wrong codes. Answers give the
  real wait (`Retry-After`);
- while paused, a **recovery code is still accepted** (a wrong one is not counted): 50 bits cannot
  be guessed, and someone who knows the password must not be able to lock the owner out. Someone
  holding the password can try about 120 app codes a day once the pauses lengthen (each with three
  valid codes in a million), and the owner is emailed at every pause; resetting the password ends
  it.

The functions the application calls take the signed-in user's id, as the password check does:
`app_mfa_begin` (store a new secret for a setup in progress; refused while on, and a secret under
128 bits is refused), `app_mfa_enable`, `app_mfa_check`, `app_mfa_disable`,
`app_mfa_regenerate_recovery`, `app_mfa_recovery_left`, `app_mfa_retry_after`,
`app_mfa_password_reset`, and for administrators `app_admin_reset_user_mfa` (bound to an admin
session token, like the other admin functions).

Because the functions take a user id from the application, a compromised application role could
set up a factor on an account that has none, or keep someone's code checks paused; it could not read
a secret or turn the factor off without a code. That is less than the role can already do (it writes
sessions and password hashes), so it is accepted.

### Turning it on and off (Your account)

1. `POST /api/account/mfa/setup` needs the **current password** (an open session alone cannot
   attach someone else's phone). The server makes a 160-bit secret and shows it once, with its
   `otpauth://` address. The page shows the key to type into the app and a link that opens the app
   on a phone, and a QR code of the address drawn on the server as SVG (`qrcode`, AUD-399).
2. `POST /api/account/mfa/enable` with a code from the app turns it on, stores ten new recovery
   codes and returns them, shown once (`XXXXX-XXXXX`, 50 bits each). Every other session of the
   user ends: one opened before the second step existed should not outlive it. The user is emailed.
3. `POST /api/account/mfa/recovery-codes` with a code replaces all recovery codes.
   `POST /api/account/mfa/disable` needs the current password **and** a code (or a recovery code).
   Both are emailed.

Answers that carry a secret or codes are sent `Cache-Control: no-store`. Each route has a per-user
rate limit on top of the database's wrong-code limit.

### Signing in

`POST /api/auth/login` checks the password and the lock as before. If two-factor sign-in is on,
it opens **no session**: it stores a challenge (a random token, only its hash kept, ten minutes)
and sets it in an `HttpOnly`, `SameSite=Strict` cookie (`__Host-` in production), and answers
`{status: 'mfa_required'}`. `POST /api/auth/mfa` with the code then checks it, uses the challenge
once, checks the lock again (an administrator may have locked the account between the two steps)
and opens the session, audited as `auth.login` with `{mfa: 'totp' | 'recovery_code'}`. A recovery
code used to sign in is emailed to the user (before the challenge is used, so a code spent by a
request that loses a race is reported too), with the advice to reset the password and make new
codes. A password reset clears the code limit and deletes challenges; a password change and turning
it off delete challenges, so a sign-in started with the old password cannot finish. An expired or used challenge answers
`MFA_CHALLENGE_INVALID`, and the page goes back to the password.

The password's own per-account limit is reset by a right password, as before; guesses at the code
are then limited by the database (five in 15 minutes per account), whichever IP they come from.

Only sign-in can open a session for an existing account: registration and accepting an invitation
as a new person create new accounts, and a password reset does not sign anyone in. A password
reset does **not** turn two-factor sign-in off (otherwise access to the mailbox alone would
remove it).

### Lost phone and recovery codes

A platform administrator can turn it off for a user (`POST /api/admin/users/:id/mfa-reset`, with a
reason, audited as a platform action), once they have checked who is asking. The user is emailed.
As with locking, administrators (the acting one included) cannot be reset from the portal, and a
user who does not have it on is refused (409), with no audit row and no email.
How to check identity is left to whoever runs the server.

## Consequences

- The brief's "multi-factor authentication support" is met, and AUD-362 is closed.
- An attacker needs the password and the phone (or a recovery code).
- It is optional per person. Since the open-findings pass an owner or admin who uses it can require
  it of the organisation (`organisations.require_mfa`); members without it then get `403
MFA_REQUIRED` from the organisation's data and the app shows only account settings until they
  turn it on. Owners, admins and platform administrators see who has it on (AUD-400, AUD-462). API
  keys are not asked for it (AUD-463).
- Clock drift of more than 30 seconds on the server makes codes fail; production hosts should run
  time synchronisation (already expected for TLS and DKIM).
