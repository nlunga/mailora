# ADR-0023: Rate limits shared by every process, and outbound limits per host

- **Status:** Accepted, implemented 2026-12-27
- **Date:** 2026-12-27
- **Brief:** §3 (security), §2 (modest hardware); AUD-203, AUD-228, AUD-235, AUD-339.

## Context

The public form limits and the public API's key limits were kept in each API process's memory
(ADR-0001), so a second API instance would double them (AUD-228, AUD-235). The worker could POST
to any public HTTPS address as fast as its concurrency allowed, for webhooks and automation steps
alike (AUD-203). Nginx limited 30 requests a second per address, which refused most requests from
150 people behind one office address in the load tests (AUD-339).

There is no Redis (ADR-0002): PostgreSQL already holds the job queue and sessions.

## Decision

### A shared store in PostgreSQL

- An **unlogged** table `rate_limit_windows (scope, key_hash, window_start, count)` (migration
  0039). Unlogged: counters are worth losing in a crash and cost no WAL. It is not in the Drizzle
  schema, which cannot express `UNLOGGED`; the migration creates it.
- The application role has **no privileges** on the table. It counts through three
  SECURITY DEFINER functions: `app_rate_take(scope, key_hash, max, window_seconds)` counts one hit
  in a fixed window aligned to the clock and returns `allowed`, `remaining` and `reset_ms`;
  `app_rate_is_over` only reads; `app_purge_rate_limit_windows` (hourly cleanup) deletes windows
  older than 2 hours. A refused hit is not counted (`ON CONFLICT ... DO UPDATE ... WHERE count < max`),
  so a flood cannot push a window ever further.
- Keys are SHA-256 hashes made in the process (`lib/rate-store.ts`): no address or key id is stored.
- Scopes: `form_ip`, `form` (public forms), `api_key`, `api_bad_key_ip` (public API),
  `outbound_org_host`, `outbound_host` (worker).
- Each check is one short statement. At the rates Mailora targets (tens of requests a second) this
  is far below what PostgreSQL handles; the login throttle, per-route request limits and the image
  upload limit stay in memory, per process, because they are per-user protections where a second
  instance at most doubles a small allowance.

### Outbound limits per host (AUD-203)

Before the worker calls a webhook endpoint or an automation webhook step, it asks the store: at
most **60 calls a minute per organisation and host**, and **6,000 a minute per host** across
organisations (`OUTBOUND_LIMITS`). Host names are compared lower-cased. The shared ceiling is read
first, so a call it holds back does not spend the organisation's own allowance. The ceiling stands
against many accounts aimed at one address and sits far above what the worker sends (concurrency
2), so shared receivers such as automation services and chat webhooks are not starved by ordinary
use (it was 600 before the independent review, AUD-454). A call over a limit is held for 30
seconds: a webhook delivery keeps its attempt count, does not count as a failure of the endpoint
and shows "Waiting: …" in the delivery log; an automation run keeps its attempts and wakes 30
seconds later.

### Nginx keys signed-in traffic by session (AUD-339)

Nginx limits signed-in requests per session cookie (30 a second, bursts of 60), others per
address as before, and adds a ceiling of **150 a second per address** (bursts of 300) for
everything. An office of 150 people behind one address is then limited per person.

The cookie value is chosen by the client. Paths that never read the session (sign-in,
registration, password reset, email-change links, invitations, the public API, forms and
unsubscribe) therefore keep the plain per-address limit of 30 a second whatever cookie is sent
(`mailora_open`, AUD-455). On the signed-in app's paths, someone who sends a new made-up cookie with
each request meets only the per-address ceiling, but every such request is refused by the API's
session check (one indexed lookup) before any work; that is the trade for not refusing real
offices.

## Consequences

- Held outbound calls never fail by themselves: a receiver above the limits builds a backlog that
  shows as "Waiting" deliveries.

- A second API process or worker shares every limit that matters for abuse of other parties
  (forms, keys, outbound calls).
- Every form submission, API request and outbound call costs one more database statement.
- Counters reset if PostgreSQL crashes (unlogged table); that is accepted.
- The 150-a-second ceiling was not load-tested again; re-run the slice 21b load tests on the
  server.

## Alternatives considered

- **Redis:** one more service to run, back up and secure on a single small server (ADR-0002).
- **Sticky sessions to one API process:** does not help the worker, and fails over badly.
- **Keying Nginx on the signed session value:** Nginx cannot check the signature; the API does.
