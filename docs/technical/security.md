# Security

Mailora targets OWASP ASVS Level 2 and the OWASP Top 10. It provides controls that support data
protection laws (POPIA, GDPR, CAN-SPAM, CASL) but does not claim compliance. This page gathers the
controls in one place; the complete register, slice by slice, with the known gaps, is
[Security strategy](../SECURITY_STRATEGY.md), and every finding is tracked in the
[codebase audit](../audits/CODEBASE_AUDIT.md).

## Layers

```mermaid
flowchart TB
  N["Nginx: TLS 1.2/1.3, HSTS, CSP and headers,<br/>30 req/s per IP, one host name"] --> A
  A["API: origin check, rate limits, Zod validation,<br/>256 KB bodies, safe errors"] --> S
  S["Session or API key → role or scope<br/>re-checked in every transaction"] --> T
  T["Tenant context: transaction-local settings"] --> D
  D["PostgreSQL: forced row-level security,<br/>restricted role, definer functions, composite keys"]
```

## Controls

| Area                  | Control                                                                                                                                                                                                                                                                                                                                                        | More                                                                                  |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Passwords             | Argon2id (19 MiB, t=2); 12–128 characters; hash readable only through one definer function                                                                                                                                                                                                                                                                     | [Authentication](./authentication.md)                                                 |
| Sessions              | 256-bit random tokens, SHA-256 stored, `__Host-` `HttpOnly` `Secure` `SameSite=Lax` cookie, rotated at sign-in, 14-day idle and 30-day absolute expiry                                                                                                                                                                                                         | [Authentication](./authentication.md)                                                 |
| Sign-in abuse         | Per-IP limit, per-account failure throttle, identical answers and timing for unknown accounts                                                                                                                                                                                                                                                                  | [Authentication](./authentication.md)                                                 |
| Cross-site requests   | Origin must equal `APP_ORIGIN` on every state change, plus `SameSite`                                                                                                                                                                                                                                                                                          | [API](./api.md)                                                                       |
| Authorisation         | 7 roles × 24 permissions, enforced on the server in the same transaction as the work                                                                                                                                                                                                                                                                           | [Authorisation](./authorisation.md)                                                   |
| Tenant isolation      | Explicit scoping, forced RLS on 54 tables, an app role that cannot bypass it, start-up guard, composite foreign keys                                                                                                                                                                                                                                           | [Multi-tenancy](./multi-tenancy.md)                                                   |
| Input                 | One Zod schema per input shared with the browser; size limits; segments compiled from fixed SQL with bound values                                                                                                                                                                                                                                              | [API](./api.md)                                                                       |
| Email content         | Structured documents, not HTML; HTML blocks sanitised; merge values escaped per context; links limited to safe schemes                                                                                                                                                                                                                                         | [Rendering](./rendering.md)                                                           |
| Consent               | Recipients re-checked before every message; unsubscribed people cannot be re-subscribed by the team; suppression list survives deletion                                                                                                                                                                                                                        | [Delivery](./delivery.md)                                                             |
| Signed links          | Unsubscribe and tracking tokens are HMAC-signed and compared in constant time; tracking redirects only to the campaign's own links                                                                                                                                                                                                                             | [Delivery](./delivery.md)                                                             |
| Secrets at rest       | DKIM keys and webhook secrets sealed with AES-256-GCM under `DATA_ENCRYPTION_KEY`, bound to their row; API keys and tokens stored as hashes                                                                                                                                                                                                                    | [Delivery](./delivery.md#sending-domains)                                             |
| Outbound requests     | Webhooks: HTTPS on 443 only, every DNS answer public, connection pinned, no redirects, 5 s, 64 KB. Image import: the same guard, up to 3 redirects each re-checked, 15 s, 10 MiB                                                                                                                                                                               | [Webhooks](./webhooks.md#the-request-guard), [ADR-0022](../adr/0022-image-library.md) |
| Uploaded images       | Body read only after the session, permission, storage and hourly checks and a free processing place (4 per process, else 503); type from the bytes (JPEG, PNG, GIF, WebP; never SVG), pixel and height limits checked before decoding, re-encoded with metadata (EXIF, GPS, ICC, XMP) removed; served from unguessable keys with `nosniff` and a `sandbox` CSP | [ADR-0022](../adr/0022-image-library.md)                                              |
| Inbound webhooks      | SES via verified SNS signatures from AWS hosts only; Paystack via HMAC-SHA512                                                                                                                                                                                                                                                                                  | [Webhooks](./webhooks.md#inbound-webhooks)                                            |
| Public forms          | No cookies, CORS without credentials, honeypot and minimum fill time, per-IP and per-form limits, double opt-in                                                                                                                                                                                                                                                | [ADR-0014](../adr/0014-forms-and-landing-pages.md)                                    |
| Super-administrators  | Created only from the command line, TOTP required, separate short sessions, every action audited in the database                                                                                                                                                                                                                                               | [ADR-0017](../adr/0017-super-admin-portal-and-monitoring.md)                          |
| Audit trail           | Significant changes recorded in the same transaction; append-only for the app role                                                                                                                                                                                                                                                                             | [Authorisation](./authorisation.md)                                                   |
| Logs                  | Cookies, authorisation headers, query strings and SQL parameters never logged; errors to clients are codes and safe messages                                                                                                                                                                                                                                   | [Logging](./logging-and-monitoring.md)                                                |
| Transport and browser | TLS 1.2/1.3 with Mozilla intermediate ciphers, HSTS, CSP (`script-src 'self'`), `X-Frame-Options: DENY`, `nosniff`, referrer and permissions policies                                                                                                                                                                                                          | [Single VPS](../deployment/single-vps.md)                                             |
| Secrets in config     | Environment only, validated at start; production refuses development keys and missing secrets; errors name variables, never values                                                                                                                                                                                                                             | [Environment](../deployment/environment.md)                                           |
| Containers            | Non-root users, read-only file systems, all capabilities dropped, `no-new-privileges`; only Nginx publishes ports; the database is reachable only on the back-end network                                                                                                                                                                                      | [ADR-0018](../adr/0018-production-packaging-docker-compose.md)                        |

## Secrets that matter

| Secret                | Losing it means                                                                                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATA_ENCRYPTION_KEY` | Every sending domain needs a new DKIM key and DNS record; webhook secrets must be rotated                                                                           |
| `UNSUBSCRIBE_SECRET`  | Unsubscribe links in emails already sent stop working, and their open and click links stop counting (the same secret signs tracking tokens, with domain separation) |
| Database passwords    | Restorable by resetting them; rotate if exposed                                                                                                                     |

Keep them outside the server (a password manager) together with the env files; backups do not
contain them ([Backup and recovery](./backup-and-recovery.md)).

## Known gaps

The live list is in [Security strategy](../SECURITY_STRATEGY.md#known-gaps-tracked-in-the-audit-register-roadmap).
The most relevant to operators: sign-in and per-route rate limits are per process and reset on
restart (form, API key and webhook limits are shared, ADR-0023); two-factor sign-in is optional
unless an organisation requires it; public forms have no CAPTCHA; secrets have no rotation
procedure yet; an SMTP relay feeds bounces back only through a bounce mailbox (ADR-0031).

## Reporting a vulnerability

Contact the maintainers privately rather than opening a public issue, and include steps to
reproduce. Please do not test against installations you do not operate.
