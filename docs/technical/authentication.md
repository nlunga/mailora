# Authentication

People sign in with an email address and password; Mailora keeps the session on the server
([ADR-0004](../adr/0004-server-side-sessions.md)). Integrations use API keys instead
([API](./api.md#public-api-v1)), and the super-admin portal adds a second factor
([ADR-0017](../adr/0017-super-admin-portal-and-monitoring.md)).

Code: `apps/api/src/modules/auth/` (routes, sessions, tokens, password), `lib/http.ts` (cookies),
`lib/login-throttle.ts`; web: `apps/web/src/features/auth/`.

## Accounts

| Rule               | Value                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------ |
| Email address      | Up to 254 characters, compared case-insensitively                                                |
| Password           | 12 to 128 characters                                                                             |
| Password hash      | Argon2id, 19 MiB memory, 2 iterations, 1 lane; only readable through `app_credentials_for_email` |
| Registration       | Creates the user and their first organisation (as owner) in one transaction, then signs in       |
| Email verification | A link valid for 48 hours; the app shows a banner until verified; resend at most 5 an hour       |
| Password reset     | A link valid for 1 hour; using it signs the account out everywhere and sends a notice            |
| Invitations        | A link valid for 7 days, accepted signed in or by creating an account                            |

Tokens in emailed links are 32 random bytes; only their SHA-256 is stored, each is single-use, and
issuing a new one deletes the older ones for the same purpose.

Changing your name, email address or password while signed in is not available yet; a password is
changed with the reset link ([user manual](../user-manual/settings.md)).

## Sessions

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as API
  participant P as PostgreSQL
  B->>A: POST /api/auth/login (email, password)
  A->>A: per-IP limit and per-account failure throttle
  A->>P: app_credentials_for_email(email)
  A->>A: verify Argon2id
  A->>P: delete the old session, insert SHA-256(new token)
  A-->>B: Set-Cookie: __Host-mailora_session=<token>#59; HttpOnly#59; Secure#59; SameSite=Lax
  B->>A: later requests with the cookie
  A->>P: session by SHA-256(token), user, idle and absolute expiry
```

- **Token:** 32 random bytes, sent as an `HttpOnly`, `SameSite=Lax` cookie; in production it is
  `Secure` and named `__Host-mailora_session`, so the browser refuses it from any other host or
  path.
- **Stored:** only the SHA-256 of the token (`sessions.id`). A copy of the database gives no
  usable cookies.
- **Expiry:** 14 days idle (`SESSION_TTL_DAYS`) and 30 days at most (`SESSION_ABSOLUTE_TTL_DAYS`).
  The idle clock is moved at most once an hour, so a busy user does not write on every request.
- **Rotation:** signing in or registering replaces any session the browser had.
- **Sign-out** deletes the session row. Expired sessions are purged hourly by the worker.
- **Every organisation request** re-reads the membership and role in its own transaction, so
  removing someone or changing their role takes effect on their next request.

## Abuse controls

| Control                       | Limit                                                                     |
| ----------------------------- | ------------------------------------------------------------------------- |
| Sign-in and registration      | `AUTH_RATE_LIMIT_PER_MINUTE` (10) per IP address                          |
| Failed sign-ins per account   | `LOGIN_FAILURES_PER_ACCOUNT` (10) in 15 minutes, then refused for a while |
| Password-reset emails         | 3 an hour per address and IP, 10 an hour per address                      |
| Verification email resend     | 5 an hour per user                                                        |
| Nginx, in front of everything | 30 requests a second per IP address, burst 60                             |

Registration reveals whether an address already has an account (AUD-004, accepted by the owner);
password reset and invitations do not.

## Requests that do not use the session

Public form endpoints (`/api/f/`, `/f/`), unsubscribe links, tracking URLs and provider webhooks
never read the session cookie. They authenticate by what they carry instead: a signed token in
the URL, a form's public id, or the provider's signature ([Security](./security.md)).
