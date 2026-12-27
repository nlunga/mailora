# API

Mailora has two HTTP APIs on the same server:

- the **application API** (`/api/…`), used by the web app and the super-admin portal with a session
  cookie; and
- the **public API** (`/api/v1/…`), used by integrations with an API key
  ([ADR-0015](../adr/0015-public-api-and-webhooks.md)).

Every route, and the public API in full, is listed in the [API reference](./api-reference.md),
generated from the code. This page explains the rules they share.

## Requests and responses

- JSON in and out (`Content-Type: application/json`), except CSV uploads (`text/csv`, streamed) and
  CSV exports.
- Request bodies are limited to 256 KB. Contact imports accept up to 20 MB and 100,000 rows by
  default (`IMPORT_MAX_BYTES`, `IMPORT_MAX_ROWS`); Nginx allows 21 MB on that one path.
- Every input is checked with the shared Zod schema (`packages/shared`), the same one the web app's
  forms use.

## Errors

Every error has one shape:

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "Some fields need attention.",
    "fieldErrors": { "email": ["Enter a valid email address"] }
  }
}
```

| Status | Typical codes                                           | Meaning                                                                                        |
| ------ | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 400    | `VALIDATION_FAILED`, `INVALID_CURSOR`                   | The input is wrong; `fieldErrors` names the fields                                             |
| 401    | `UNAUTHENTICATED`                                       | No valid session (or API key)                                                                  |
| 402    | `PLAN_LIMIT`                                            | The organisation's plan does not allow it ([ADR-0016](../adr/0016-billing-and-plan-limits.md)) |
| 403    | `FORBIDDEN`, `ORIGIN_REJECTED`                          | The role or key lacks the permission, or a cross-site request                                  |
| 404    | `NOT_FOUND`                                             | Does not exist, or belongs to another organisation (the same answer)                           |
| 409    | `REVISION_CONFLICT`, `CAMPAIGN_LOCKED`, `LAST_OWNER`, … | The current state does not allow it                                                            |
| 429    | `RATE_LIMITED`                                          | Too many requests; see `Retry-After`                                                           |
| 500    | `INTERNAL_ERROR`                                        | Unexpected; logged and recorded for operators, details never returned                          |

The `message` is written for people and may be shown as is; code should branch on `code`.

## Sessions and cross-site requests

The application API authenticates with the session cookie ([Authentication](./authentication.md)).
State-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`) must send an `Origin` (or `Referer`)
equal to `APP_ORIGIN`, in addition to the cookie's `SameSite=Lax` (`lib/csrf.ts`). Paths that never
read the cookie are exempt: the public API, public forms, unsubscribe links, tracking and provider
webhooks.

## Lists and pages

Lists return `{ "items": [...], "nextCursor": "…" | null }`. Pass `cursor=<nextCursor>` for the next
page and `limit` (usually up to 100) for its size. Cursors are opaque, encode the sort key and id of
the last row, and work against an index in the same order, so deep pages cost what the first does.
A tampered cursor gets `400 INVALID_CURSOR`.

## Rate limits

| Where                 | Limit                                                                                                                                                                  |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nginx, every request  | 30 a second per session (per IP address when signed out, and always on sign-in, public API, form and unsubscribe paths), burst 60; at most 150 a second per IP address |
| Sign-in, registration | 10 a minute per IP address, plus a per-account failure throttle                                                                                                        |
| Reports and analytics | 60 a minute per user                                                                                                                                                   |
| Public forms          | Per IP address and per form, plus confirmation-email limits                                                                                                            |
| Public API            | 120 a minute per key, and the plan's monthly request allowance                                                                                                         |

Form and public API limits are counted in PostgreSQL and shared by every API process (ADR-0023);
the sign-in and per-route limits are counted in memory per process
([Architecture](./architecture.md#growing-beyond-one-server)). The worker's calls to webhook
addresses are limited to 60 a minute per organisation and host and 6,000 a minute per host.

## Public API (v1)

```bash
curl https://mailora.example.com/api/v1/contacts?limit=10 \
  -H "Authorization: Bearer mlr_AbCd1234_…"
```

- **Keys** are created by an administrator under **Integrations**, shown once, and stored
  only as a hash. A key looks like `mlr_<8-character prefix>_<32 characters>`; the prefix identifies
  it in lists and logs.
- **Scopes:** `contacts:read`, `contacts:write`, `campaigns:read`, `events:write`,
  `transactional:send`. A route checks its scope and refuses with 403 otherwise.
- **Transactional emails** (ADR-0028): `POST /api/v1/transactional/:id/send` sends a started
  transactional email to one address with its `data` and an optional `idempotencyKey`;
  `GET /api/v1/transactional/messages/:messageId` reads a message's status.
- **Sessions are refused** on `/api/v1`; the origin check does not apply.

The internal campaign routes also cover RSS campaigns (ADR-0029): `POST /api/campaigns` takes
`kind: 'rss'` and an optional `timeZone`; `PATCH` takes `rss` (feed and schedule) for that kind
only; `POST /api/campaigns/:id/start` starts it; the detail adds `rss` and `rssParent`.

- **Rate limit:** 120 requests a minute per key, with `RateLimit-Limit`, `RateLimit-Remaining` and
  `RateLimit-Reset` headers and `Retry-After` on 429. Repeated bad keys from one IP address are
  slowed down.
- **Request log:** one row per request (key, method, route pattern, status, error code, duration,
  IP address); never the body or query values.
- **Same rules as the app:** contact routes share their code with the web app, so consent,
  suppression and history (source `api`) work the same way.
- **OpenAPI 3.1** document at `GET /api/v1/openapi.json`; a test checks it describes every route.

Webhooks that Mailora sends to integrations: [Webhooks](./webhooks.md).
