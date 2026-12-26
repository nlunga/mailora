# Security test pass (slice 21d)

_Run 2026-12-26 on commit `81d88ae` plus the slice 21d changes, against the local stack. Mailora does
not claim legal compliance or certification; this records what was tested and how._

## Scope

The brief's security testing list (§21): tenant isolation, unauthorised access, privilege escalation,
input validation, authentication, upload restrictions and webhook security. Also the dependency and
secrets checks from §20.

Not covered: an external penetration test, a dynamic scanner (such as OWASP ZAP) against a deployed
server, and TLS and header checks on a real host. Mailora has not been deployed to a server yet
(see [release readiness](RELEASE_READINESS.md)).

## Method

1. **A route-wide matrix** (`apps/api/test/security-matrix.test.ts`, new). It reads every route the
   app registers (218, including the public API, the super-admin portal and the hosted form pages)
   and checks each one. A route added later is checked automatically; a new public route must be
   named, with its reason, in the test.
2. **The modules' own tests**, which check each rule in depth with realistic data.
3. **Mutation checks**: each new check was run against code with the protection removed, to prove it
   fails.
4. **Dependency audit** (`npm audit`) and a **secrets scan** of tracked files and the whole git
   history.

## The route-wide matrix

| Check                                                                                                                                                                                                                                                                                                                                           | Result |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Without credentials, every route that is not named public answers 401, with a valid body and with an empty one (so the session is checked before the input)                                                                                                                                                                                     | Pass   |
| Without an `Origin` header, every state-changing browser route answers 403 with the Origin check's own error (`ORIGIN_REJECTED`). Exempt: the public API (API keys), provider webhooks (signatures), forms and links                                                                                                                            | Pass   |
| An organisation owner who is not a platform administrator gets 401 or 403 from every super-admin route, and no code opens an admin session for them                                                                                                                                                                                             | Pass   |
| A read-only member gets the permission check's own 403 (`FORBIDDEN`) from every write route. Each route gets a valid body, so the permission check answers rather than validation. Self-service routes excepted                                                                                                                                 | Pass   |
| A read-only member gets the same 403 from the reads it may not make: contact export, campaign activity export, billing, the audit log, integrations and automation webhook secrets                                                                                                                                                              | Pass   |
| Another organisation's owner, with the victim's real ids in the path and a body valid for the attacker, gets 404, or a success identical to the answer for an id that exists nowhere. Measured: 95 routes, 94 answer 404; completing a checkout answers `unknown` for both, by design                                                           | Pass   |
| The attacker's own resources pointing at the victim's: the attacker's contact, campaign, form, segment, automation and test email given the victim's audience, segment, tag, design or user, and switching into the victim's organisation. Refused exactly as ids that exist nowhere (13 routes, listed in the test so the check cannot shrink) | Pass   |
| Every read of the victim's data is identical before and after all those requests                                                                                                                                                                                                                                                                | Pass   |
| Seven hostile bodies (arrays, strings, `null`, `__proto__` and `constructor.prototype`, 100 KB strings, deep nesting, wrong types), malformed JSON and hostile query strings, sent with the attacker's real ids (and an API key with every scope for the public API), so bodies reach the handlers: no server error, and no prototype pollution | Pass   |

The cross-tenant checks cover the signed-in routes. The public API's isolation is checked by
`api-v1.test.ts` ("never reaches another organisation's contacts"); the super-admin portal is
platform-wide by design, and closed to everyone else (row three). The hostile-input check skips the
super-admin portal. Of its 121 write routes, measured with one hostile body: 62 refused by
validation, 33 succeed or conflict (unknown fields are ignored), 22 not found (some resources were
already deleted or never existed for that route), 4 other (rate limits, a non-CSV upload, a missing
signature). So "no server error" is shown where bodies reach validation, not for every
combination of route and state.

Self-service write routes, which any member may use on their own account: signing out, resending the
verification email, creating an organisation, switching organisation, accepting an invitation,
leaving an organisation (the check removes the owner instead, which is refused), and ending one's own
admin session. Three reads take a body and so use POST (segment preview and count, email preview);
read-only members may use them.

**Mutation checks.** Each was caught:

- The webhook endpoint routes reverted to validating before the session check: the 401 check fails.
- Deleting an audience made to need `contacts:read` instead of `contacts:write`: the read-only check
  fails.
- The database setup script's old blanket grant (AUD-272) applied to a scratch test database: the new
  privilege test fails.

Earlier slices' tests already cover the deeper isolation layer: forced row-level security under a
role that cannot bypass it, no tenant context leaking between pooled connections, and an append-only
audit log (`test/tenancy.test.ts`).

## By area

| Area                    | Evidence                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Tenant isolation        | The matrix (paths, bodies, before and after). `tenancy.test.ts`: RLS with no context hides every row, writes into another organisation refused, pooled connections do not leak context, the app role cannot bypass RLS. Per-module "another organisation" tests (contacts, imports, API v1 and others).                                                      |
| Unauthorised access     | The matrix's 401 and CSRF checks. `auth.test.ts`: forged and expired sessions, the Origin check. `hardening.test.ts`: absolute session lifetime, the public API never takes cookies.                                                                                                                                                                         |
| Privilege escalation    | The matrix's read-only and super-admin checks. Per-module role tests (contacts, designs, imports, campaigns, automations, billing, integrations). `admin.test.ts`: the admin code is checked in the database, sessions are tied to the browser session, administrators exist only through the CLI.                                                           |
| Input validation        | The matrix's hostile-input check. Per-module validation tests (control characters, tampered cursors, segment definitions, form fields, amounts and currencies).                                                                                                                                                                                              |
| Authentication          | `auth.test.ts`: Argon2id hashes, hashed session tokens, rotation on sign-in, the same answer for a wrong password and an unknown account. `hardening.test.ts`: the per-account throttle across addresses, IP forging behind the proxy. `account.test.ts`: password reset and verification tokens.                                                            |
| Upload restrictions     | `imports.test.ts`: row, size, column and content-type limits, over-long cells, NUL bytes. The matrix confirms a read-only member cannot upload.                                                                                                                                                                                                              |
| Webhook security        | Incoming: SES messages must be SNS-signed from an allowed topic, certificates come only from SNS (`delivery.test.ts`); Paystack events need a valid signature and are re-checked with the provider (`billing.test.ts`). Outgoing: signed, HTTPS only, public addresses only, checked again at send time (`webhooks.test.ts`, `automations/webhook.test.ts`). |
| Signed links and tokens | Unsubscribe, click-tracking and form-confirmation tokens refuse tampering, other secrets and junk (`tracking.test.ts`, `delivery.test.ts`, `forms.test.ts`).                                                                                                                                                                                                 |
| Database privileges     | New test in `tenancy.test.ts`: the application role's privileges on 12 sensitive tables, key columns and the invoice-number sequence. CI re-runs the setup script after the suite, then the whole file again.                                                                                                                                                |

## Findings

| Id      | Severity | Finding                                                                                                                                                                                                                                                                                                                         | Status                                                                                                                       |
| ------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| AUD-272 | P2       | Re-running `scripts/setup-local-db.sh` on a migrated database widened the application role: writes to `plans` (prices), updates and deletes on invoices, full access to `billing_events` and `form_confirmation_limits`, writes to trigger-kept counters, and the invoice-number sequence                                       | **Fixed**: the blanket grant is gone; a re-run changes nothing (privilege snapshots compared); a test and a CI step guard it |
| AUD-371 | P4       | Creating or updating a webhook endpoint validated the body, including the address check, before the session and role: a signed-out caller got validation messages instead of 401                                                                                                                                                | **Fixed**: validated after the permission check; the matrix sends an empty body to every route                               |
| AUD-372 | P4       | 38 of the 93 write routes a read-only member may not use validate the body before the role check (measured with an empty body), so a member without the permission sees validation messages (400) for an invalid body, and 403 only for a valid one. Nothing is written either way, and signed-out callers always get 401 first | Accepted: reveals only the documented input rules; the matrix proves 403 with valid bodies                                   |

The independent review (2026-12-26) found that parts of the matrix passed without testing anything,
and that this report overstated its reach. All fixed before commit (AUD-374–383): the cross-tenant
check now requires 404 (two routes had compared two equal refusals), victim ids are tried in the
bodies of the attacker's own resources, the exports are in the read-only check, the CSRF and
read-only checks require their own error codes, CI runs the whole privilege test file, hostile
bodies use real ids, and the webhook deliveries list answers 404 for another organisation's
endpoint.

No finding allowed one organisation to read or change another's data, or a member to act beyond
their role.

## Dependencies and secrets

- `npm audit`: no high or critical advisories. 31 moderate in production dependencies (35 in all),
  every one through MJML's `js-beautify`, `glob` and `minimatch`. Mailora never passes user input to
  them (AUD-091, accepted). CI fails on any high advisory in production dependencies.
- Secrets scan (cloud keys, Paystack keys, private keys, GitHub and Slack tokens) over tracked files
  and every commit: the only hits are test fixtures (`sk_test_0123456789abcdef0123` and a key
  generated during a test). The example environment files have empty secrets.

## Re-running

```bash
cd apps/api && npx vitest run test/security-matrix.test.ts test/tenancy.test.ts
npm audit --omit=dev --audit-level=high
```
