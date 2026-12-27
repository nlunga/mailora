# Performance and Resource Strategy

Targets: 2 vCPU / 2 GB RAM minimum host running API, worker and PostgreSQL (brief §2).

## Measured baseline (2026-12-17)

Measured locally on macOS (Apple silicon, Node 22.12) using the production build (`node dist/server.js`).
Linux numbers will differ; re-measure on the target VPS during the deployment phase.

| Measurement                                              | Result                       |
| -------------------------------------------------------- | ---------------------------- |
| API RSS at idle after start                              | ~81 MB                       |
| API RSS after 300 readiness checks                       | ~91 MB                       |
| API RSS after 10 Argon2id logins + rate-limited attempts | ~170 MB                      |
| Web entry chunk (JS)                                     | 360 KB raw / **113 KB gzip** |
| Largest lazy chunk (forms + zod)                         | 80 KB raw / 23 KB gzip       |
| CSS                                                      | 22 KB raw / 5 KB gzip        |
| Readiness check DB latency (local)                       | 2 ms                         |
| Worker RSS (idle, after start / after 26 s)              | ~29 MB / ~22 MB              |
| Worker DB connections (idle)                             | 3 (2 pg-boss + 1 job pool)   |
| Worker graceful shutdown on SIGTERM                      | ~2 s when idle               |

### Observations

- **Argon2id memory:** each hash uses 19 MiB, and `@node-rs/argon2` runs on the libuv threadpool (default 4 threads), so login bursts can add ~76 MiB transiently. The allocator may not return it to the OS promptly. On a 2 GB host set `UV_THREADPOOL_SIZE=2` for the API (caps concurrent hashing at ~38 MiB). The auth rate limit also bounds this.
- **Entry chunk:** moving zod out of the entry chunk (marking `@mailora/shared` side-effect-free) cut it from 136 to 113 KB gzip. The rest is React DOM, React Router and TanStack Query.

### Contact import and export (slice 7, 2026-12-18)

Measured on the same Mac against the **dev servers** (`tsx watch`, not the production build), with the
local PostgreSQL 18. These are not target-VPS numbers.

| Measurement                                                      | Result                                                                           |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Upload of 100,000 rows / 7.7 MB (chunked, streamed into staging) | 3.9–4.5 s                                                                        |
| Background import of the same 100,000 rows (batches of 500)      | 16.2 s; 20.7 s after the per-batch duplicate check (AUD-062), about 4,800 rows/s |
| Import of 5,000 rows before / after the duplicate pre-pass fix   | 5.2 s → 0.7 s                                                                    |
| Worker peak RSS during the 100,000-row import                    | about 97 MB                                                                      |
| API peak RSS: 2,000-row upload / 100,000-row upload              | about 63 MB / about 102 MB (idle about 15 MB)                                    |
| Export of 132,500 contacts / 9.8 MB (keyset pages of 1,000)      | 4.6–7.4 s; API peak RSS about 100–108 MB                                         |

Peak RSS did not scale with file size: a file 50 times larger raised the API peak by about 1.6 times,
consistent with streaming. A heap profile on the target host is still to do. The first slice 7
measurement (48 s for 20,000 rows) exposed a quadratic plan in the duplicate pre-pass, fixed as
described in `DATABASE_DESIGN.md` (AUD-073).

### Segments (slice 8, 2026-12-18)

Measured on the dev servers on this Mac, not the target host. Organisation of 232,500 contacts, warm cache, `POST /api/segments/preview` (count plus a 10-contact sample):

| Definition                                                            | Time      |
| --------------------------------------------------------------------- | --------- |
| Email contains a substring (100,000 matches)                          | 55–168 ms |
| First name starts with + added in the last 30 days                    | 54–65 ms  |
| Two groups: email ends with, or (suppressed or no last name) — 17,500 | 75–77 ms  |

Substring conditions scan the organisation's rows (no trigram index under forced RLS, AUD-047), so cost grows linearly with list size. The 10 s statement timeout bounds the worst case. Tag, audience and custom-field conditions at this scale are still to measure on the target host.

### Email rendering (slice 9, 2026-12-18)

Measured on this Mac with the built packages (`node`, no dev tooling), not the target host. Sample: a 20-row, two-column email (160 blocks, 124 KB of minified HTML).

| Measure                                        | Result                          |
| ---------------------------------------------- | ------------------------------- |
| First render (worker start + MJML load)        | 1.2 s                           |
| Warm renders (20 runs)                         | p50 22 ms, p95 34 ms, max 45 ms |
| Event-loop lag during 10 queued renders        | ≤ 2.2 ms                        |
| Process RSS: before / worker active / idle-out | 76 MB / 175–210 MB / 93 MB      |
| Cached repeat through the dev API              | 8 ms                            |

Adversarial inputs (the independent reviewer's probes, 2026-12-18): 12 HTML blocks of 3,999 nested elements took about 1.2 s per render before the 32-level depth cap and 34–46 ms after it; 12 blocks of 58 nests 31 deep took about 1.3 s (mostly MJML's minifier, 592 ms of it on its own) before the 1,500-element cap and 31 ms after it. Under the cap, the worst HTML-heavy cases render in 10–35 ms. The heaviest documents that fit in the 256 KB body limit render in about 125 ms (a 100-row grid of buttons). Larger documents (742 KB of inline text: 255 ms) are refused by the body limit.

Controls: one render at a time (one core at most), one preview in flight per user, a 256 MB worker heap cap, a queue of 20, a 10 s timeout, a 5-minute idle shutdown and a 32-entry result cache. The sample email exceeds Gmail's 102 KB clip, which is why the renderer minifies and warns at that size.

### Email builder (slice 10, 2026-12-18)

Measured on this Mac with Node (the builder's model code, outside the browser), on the largest document the library can build within the limits: 43 rows, 496 blocks, 110 KB of JSON.

| Operation per edit                      | p50      | p95      |
| --------------------------------------- | -------- | -------- |
| Reducer edit (typing in the last block) | 0.008 ms | 0.015 ms |
| Design checks (`lintEmailDocument`)     | 0.55 ms  | 0.74 ms  |
| Schema check before each autosave       | 1.2 ms   | 4.3 ms   |
| Serialising the autosave body           | 0.22 ms  | 0.43 ms  |

In the browser (headless Chromium on this Mac, development build, 493-block design): typing 30 characters into the last heading re-rendered only the edited block (60 renders, which is 30 doubled by React's development StrictMode, instead of all 493 blocks per keystroke; measured with a temporary counter after the independent review found the original memoisation ineffective, AUD-111). With the Event Timing API, the slowest key event took 56 ms and the median of those over 16 ms was 16 ms (one frame). Not yet measured in a production build or on modest hardware. Autosave sends the whole document (capped at 200 KB) at most every 1.5 s while editing (10 s maximum wait), one request at a time. The builder is a separate lazy chunk of 27.9 KB gzip; the entry chunk is 115.5 KB gzip (budget 130 KB).

### Templates, sections, history and brand kits (slice 11, 2026-12-18)

- The built-in template library is 41 KB of JSON (5.2 KB gzipped), served from memory with a one-hour private cache.
- Thumbnails are the builder canvas scaled down in the browser: no server rendering or headless browser. Saved templates load their document only when the card nears the viewport.
- The builder loads the organisation's saved sections with their latest rows. Bounded at 100 sections × 50 KB (5 MB worst case); realistic sections are a few KB.
- Version history adds at most one snapshot per design every 10 minutes of editing, pruned to 25 (plus up to 25 named). Worst case 10 MB per design before TOAST compression; byte quotas come with plans.
- Bundle: entry chunk 115.8 KB gzip (budget 130 KB). Opening the builder loads about 36 KB gzip across its chunks (builder 16.8, shared canvas 11.5, inspector fields and dialog 5.1, preview 2.6); the templates and brand kit pages are 3.5 and 3.2 KB and reuse the canvas chunk.

### Campaigns (slice 12, 2026-12-19)

- Recipient counts reuse the segment SQL (ADR-0005) plus anti-joins for the suppression list and exclusions, inside a savepoint with the segment statement timeout. A slow segment becomes a check issue, not a failed request.
- Freezing recipients is one `INSERT … SELECT` in the dispatch job, with a 120 s statement timeout and the worker's concurrency of 1, so one large campaign cannot occupy more than one connection.
- Test emails render once per request in the existing render pool (one render per user at a time); the worker only fills in merge values.
- Counting and freezing at 100,000 contacts: measured with slice 13 (below).
- Bundle: the campaign list and campaign pages are 3.3 and 5.2 KB gzip; the entry chunk is 116.2 KB (budget 130 KB).

### Campaign delivery (slice 13, 2026-12-19)

Measured on this Mac against the local PostgreSQL test database (not the target host) with
`MAILORA_VOLUME=100000 npx vitest run test/delivery-volume.test.ts` (opt-in; skipped in normal
runs). One organisation, 100,002 subscribed recipients, a 6 KB email:

| Step                                                           | Result                                                    |
| -------------------------------------------------------------- | --------------------------------------------------------- |
| Recipient count (`GET /check`)                                 | 361 ms                                                    |
| Freeze (dispatch job, one `INSERT … SELECT`)                   | 1.95 s                                                    |
| Delivery engine, provider and rate limit removed               | 73.3 s for 100,002 (about 1,360 a second), 3 runs of 30 s |
| Test process memory during delivery (RSS)                      | 39 → 59 MB                                                |
| Campaign page progress (`GET /api/campaigns/:id`) mid-delivery | 29 ms (polled every 4 s while sending)                    |
| Delivery log page (all / filtered by status)                   | 6 ms / 3 ms                                               |

- The engine (claim, per-message consent query, personalising, recording each send) is about
  100 times faster than the default `DELIVERY_RATE_PER_SECOND` of 10, so the provider's rate is
  the limit: 100,000 recipients take about 2.8 hours at 10 a second, 33 minutes at 50.
- Each message costs two short transactions (the consent check and, for a send, the record);
  one delivery run at a time per worker holds one connection.
- Memory stays flat: a batch (50 by default) is in memory at a time, and the rendered email is
  stored once per campaign, not per recipient.
- Still to measure on the target host, with a real SMTP relay and SES.

### Sending domains and deliverability (slice 14, 2026-12-19)

Same setup as slice 13 (this Mac, local PostgreSQL, the opt-in volume test at 100,002 recipients,
2% marked hard-bounced):

| Step                                                                                      | Result                                      |
| ----------------------------------------------------------------------------------------- | ------------------------------------------- |
| Deliverability overview (`GET /api/deliverability`)                                       | 197 ms over 100,002 sends                   |
| Recipient count / freeze (rerun)                                                          | 346 ms / 2.49 s                             |
| Delivery engine (now also looking up the sending domain and opening its key once per run) | 1,535 a second, RSS 63 → 60 MB              |
| RSA-2048 DKIM signature (Node `crypto.sign`, 600 bytes of headers)                        | 0.57 ms each, about 1,760 a second per core |

- The overview runs ten small queries; each uses a partial index on `campaign_recipients` limited
  to rows with that event, so its cost grows with the period's sends and events, not with all
  history.
- Signing (SMTP relay only; SES signs itself) adds about 0.6 ms of CPU per message, about 0.6% of
  one core at the default 10 messages a second.
- Generating a key when a domain is added takes a few hundred milliseconds of CPU, asynchronously
  in libuv's thread pool, limited to 10 a minute per user.
- Still to measure on the target host.

### Engagement tracking and analytics (slice 15, 2026-12-19)

Same setup: this Mac, local PostgreSQL, and the opt-in volume test at 100,002 recipients. The test
records 2,000 opens through the function, one by one. It then simulates engagement in bulk: 40%
open and 5% click, about 47,000 events.

| Step                                                                        | Result                                                              |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Record one open (`app_record_email_event`, sequential round trips)          | 0.30–0.35 ms each                                                   |
| `analytics.rollup` (campaign stats plus 7 days of daily stats)              | 164–174 ms                                                          |
| Campaign report from the rollup                                             | 7–16 ms                                                             |
| Campaign report computed on view (no stats yet, or stale with new activity) | 113–117 ms                                                          |
| Dashboard overview, 30 days / 366 days                                      | 111–124 ms / 89–90 ms                                               |
| Recipient activity CSV (100,002 rows, 8 MB, pages of 1,000)                 | 0.70–0.72 s                                                         |
| Tracking per message (sign a token and fill the links, about 60 links)      | 12 µs                                                               |
| Delivery engine, now with tracking                                          | 990–1,527 a second over three runs (1,535 in slice 14's single run) |

- The tracking step costs about 1% of a message's time. The slower runs had the development API,
  worker and web servers busy alongside; the last run, after the review fixes, matched slice 14. The
  figure is engine overhead with an in-memory provider; real sending is bounded by
  `DELIVERY_RATE_PER_SECOND` (default 10).
- The rollup runs every five minutes over dirty and active campaigns only. Dashboards read the
  rollup tables, so their cost doesn't grow with recipients or events.
- An on-view report computation is limited to once per 15 seconds per campaign while it has new
  activity. At about 115 ms per 100k recipients, constant reloading of one large campaign uses
  under 1% of a core.
- The test reads the activity CSV through Fastify's `inject`, which buffers the body; that is
  where the RSS growth comes from. Over HTTP the export streams page by page.
- Still to measure on the target host.

### Automations (slice 16, 2026-12-25)

This Mac, local PostgreSQL, the opt-in volume test (`MAILORA_VOLUME=100000`): an audience of
100,002 contacts, 20,000 of them enrolled in a five-step series (email, wait, condition, tag,
webhook to an in-memory receiver), then a yearly date sweep over all 100,002.

| Step                                               | Before the review fixes | After (counts kept by triggers) |
| -------------------------------------------------- | ----------------------- | ------------------------------- |
| Enrolment, 20,000 contacts with history            | 1,388 ms (69 µs each)   | 1,419 ms (71 µs each)           |
| Worker, concurrency 2: 20,000 runs, 100,000 steps  | 1,212 steps a second    | 1,101 steps a second            |
| Builder view (counts per step and status)          | 33 ms                   | 17 ms                           |
| Automation list                                    | 7 ms                    | 3 ms                            |
| Run history, first page / waiting filter / one run | 6 / 3 / 3 ms            | 3 / 2 / 2 ms                    |
| Date sweep, 100,002 contacts / same day again      | 70 / 1 ms               | 73 / 1 ms                       |
| Worker RSS during the run                          | 195 → 169 MB            | 189 → 97 MB                     |

- The builder and list used to count every run and step-history row on each view, growing for
  ever (about 5 history rows per contact per series, no retention until slice 21). They now read
  two count tables (migration 0021, AUD-213), so their cost no longer grows with history.
- The triggers cost the worker about 9% (one aggregated upsert per statement). Real sending is
  bounded by `DELIVERY_RATE_PER_SECOND` (default 10), far below either figure.
- The RSS figures are the test process (API and worker in one), not a production worker.
- Still to measure on the target host.

### Forms and landing pages (slice 17, 2026-12-25)

This Mac, local PostgreSQL, through the API routes in-process (300 each, one after another):

| Request                                                                                                              | p50    | p95    |
| -------------------------------------------------------------------------------------------------------------------- | ------ | ------ |
| Submission (new contact, tags, pending membership, consent events, confirmation row and email job, two stat upserts) | 4.7 ms | 6.9 ms |
| Form definition for the embed script (lookup, custom fields, one stat upsert)                                        | 1.0 ms | 1.5 ms |

- Embed script: 12 KB, 3.9 KB gzip, unminified; cached an hour with an ETag; no dependencies. The web app's entry chunk grew 0.16 KB gzip (forms pages load on demand).
- Each view and submission upserts one `form_daily_stats` row: contention only within one very busy form. The in-memory limiters hold at most 50,000 IP keys and 10,000 form keys.
- Not measured on the target VPS.

### Public API and webhooks (slice 18, 2026-12-25)

This Mac, local PostgreSQL, through the API routes in-process (one after another, within the per-key limit):

| Request                                                                   | p50    | p95    |
| ------------------------------------------------------------------------- | ------ | ------ |
| `POST /api/v1/contacts` (key lookup, contact, history, outbox row, log)   | 4.1 ms | 6.0 ms |
| `GET /api/v1/contacts?limit=50`                                           | 2.2 ms | 4.2 ms |
| `POST /api/v1/events` (match, attribution, insert, triggers, outbox, log) | 4.6 ms | 8.9 ms |

- One webhook tick claimed, signed and recorded 165 deliveries in 94 ms with a sender that answers at once; real sends are bounded by the receivers (5 s each, `AUTOMATION_CONCURRENCY` at a time, 45 s a tick).
- Touch triggers (migration 0025, AUD-239), measured in the test database with 100,000 contacts: inserting 100,000 memberships 1.75 s → 3.7 s (about 10 ms more per 500-row import batch; contacts created in the same transaction are skipped); deleting a 100,000-member audience 77 ms → 345 ms (cascaded removals are not counted as contact changes; counting them took 2.4 s).
- `updatedSince` pages and the endpoint list's counts are index scans (migration 0025); the counts stop at 10,001 rows per endpoint.
- Each v1 request writes one log row (a throttled key: one per window); `last_used_at` is written at most once a minute per key. The in-memory limiters hold at most one counter per key and per bad-key IP.
- Not measured on the target VPS.

## Budgets

| Resource       | Budget (2 GB host)                                                                           |
| -------------- | -------------------------------------------------------------------------------------------- |
| API process    | ≤ 256 MB RSS steady state                                                                    |
| Worker process | ≤ 384 MB RSS; job pool `WORKER_DB_POOL_MAX` 3, queue pool `WORKER_QUEUE_POOL_MAX` 2          |
| PostgreSQL     | `shared_buffers` 256–512 MB; `max_connections` ≤ 50                                          |
| API DB pool    | `DB_POOL_MAX` 10 (default)                                                                   |
| Web entry JS   | ≤ 130 KB gzip; heavy modules (email builder, automation canvas) must be separate lazy chunks |

## Practices in place

- Statement timeout on every API connection (`DB_STATEMENT_TIMEOUT_MS`, 15 s).
- Sessions touch the DB at most once per hour per session; expired sessions are purged hourly in bounded batches.
- Worker handlers declare `localConcurrency` explicitly (session cleanup: 1).
- Members list bounded (`limit 500`) until pagination lands with invitations.
- Route-level code splitting.
- CSV import and export stream (slice 7): uploads are parsed chunk by chunk into staging batches of 500, the worker imports 500 rows per transaction with `localConcurrency: 1`, and exports read keyset pages of 1,000 in short transactions.

## Practices required for upcoming modules

- Keyset pagination for contacts and events.
- Pre-aggregated analytics tables updated by scheduled jobs; dashboards never scan raw events.
- Batch sending via `SKIP LOCKED` claims (ADR-0002).

### Billing and plan limits (slice 19, 2026-12-26)

- The contact limit check is a count bounded at the limit plus one (`select count(*) from (… limit n+1)`), an index-only scan: 5.5 ms at 50,000 contacts (the Business limit) on the test database, paid once per contact create, form submission or import batch. Enterprise (unlimited) skips it.
- Monthly emails and API requests are counter rows per organisation and month (in separate tables, so API requests never wait for a delivery batch's transaction, AUD-261), updated in the same transaction as the sends or the request; delivery claims at most what is left, so there is no per-message count.
- The billing tick reads only subscriptions past their period end or grace and at most 100 paused campaigns per run.
- Web: the Billing page loads on demand; entry chunk 118.2 KB gzip (budget 130).

### Super-admin portal and monitoring (slice 20, 2026-12-26)

- Resource thresholds (ADR-0017, `THRESHOLDS` in `modules/admin/monitoring.ts`): memory under 15% available (critical under 5%), disk over 85% used (critical over 95%), 5-minute load over 2 per CPU, database connections over 80% of `max_connections` (critical at 95%), a queue's oldest waiting job over 15 minutes, any job failed for good in the last hour, no worker heartbeat for 120 s (critical), any server error in the last hour, hard bounces over 5% or complaints over 0.1% once 200 were sent in 24 hours.
- A snapshot costs a handful of catalogue queries; the database size is estimated from `pg_class.relpages` (2.7 ms) because `pg_database_size` took 2.8 s on a busy disk (AUD-273). The monitoring page refreshes every 15 s; the job runs every 5 minutes.
- Platform settings are cached for 10 s per process, so the maintenance gate and the status endpoint cost no query per request.
- Organisation and user lists page with a keyset cursor (50 a page); the audit log pages by id.
- The sending counts of the overview and the monitor use the partial index `campaign_recipients_sent_at_idx` (independent review, AUD-288).
- The code check runs a few HMACs in the database under a row lock on one administrator's row; it is rare and cheap.
- Web: the portal is lazily loaded, outside the customer entry chunk.

### Production packaging (slice 21a, 2026-12-26)

- Memory limits per container (ADR-0018, `docs/deployment/scaling.md`): postgres 512 MB, api 576 MB (heap 192 MB + render thread 128 MB + image optimisation up to about 230 MB plus four waiting uploads of up to 10 MiB, ADR-0022; 448 MB before slice 11b), worker 512 MB (heap 224 MB + render thread 160 MB), nginx 64 MB; about 370 MB left for the OS and page cache on 2 GB. The render thread's own heap counts against the container limit (independent review).
- Idle on a workstation: about 190 MB for all five containers. PostgreSQL tuned for 2 GB (`shared_buffers` 128 MB, 40 connections, `work_mem` 4 MB, slow statements over 500 ms logged).
- Nginx serves hashed assets with a year's caching and gzip, `index.html` uncached; imports stream to the API without buffering.
- Measurements under load in memory-limited containers come in slice 21b.

### Load and resource tests (slice 21b, 2026-12-26)

Full results: [`docs/performance/LOAD_TESTS.md`](performance/LOAD_TESTS.md); tools in `loadtest/`.
The production stack with its memory limits, pinned to two cores (Apple M1 under Docker Desktop, so
read the figures as relative):

| Measurement                                                  | Result                                                                                                     |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| Import of 100,000 contacts into a fresh database             | 90.0 s → **54.7 s** after migration 0028 (AUD-333); upload 6.1 s                                           |
| Contacts first page / 20 pages by cursor at 120,000 contacts | 72 → **12 ms** / 1,164 → **126 ms** after migration 0029 (AUD-334)                                         |
| Campaign to 120,000 through SMTP                             | 0 failed; 181 messages/s against a 200/s ceiling; worker peak 173 MB                                       |
| 50 users through Nginx, 1–3 s between pages                  | p95 708 → **112 ms**                                                                                       |
| Capacity, straight to the API                                | 68.6 → **109.6 requests/s** (no pauses) with PostgreSQL uncapped and weighted (AUD-335, AUD-341); 0 errors |
| Peak memory under any load: postgres / api / worker / nginx  | 462 / 116 / 173 / 10 MB (limits 512 / 448 / 512 / 64); no OOM kills                                        |

- PostgreSQL's CPU is the first limit on 2 vCPU. Its two largest costs in the user mix, the audience
  list's counts (AUD-337) and contact search (AUD-338), no longer grow with the organisation: counts
  are kept by triggers and search uses prefix indexes (ADR-0021). The capacity figures above predate
  that and were not re-run.
- PostgreSQL has no CPU cap and double CPU weight (`cpu_shares: 2048`): caps are ceilings, so the
  weight is what keeps it a core when the api and worker are busy (AUD-341).
- Parallel query is off (`max_parallel_workers_per_gather = 0`): on two cores it only made
  concurrent requests compete, and concurrent parallel hash joins filled `/dev/shm` (AUD-336).
- Descending indexes must be declared `.desc().nullsFirst()` in the Drizzle schema to match
  `ORDER BY ... DESC`; a schema test fails otherwise (AUD-334).
