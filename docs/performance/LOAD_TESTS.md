# Load and resource tests (slice 21b)

Measured on 2026-12-26 against the production stack (`deploy/compose.yaml`) with its memory limits,
pinned to two CPU cores to stand in for the 2 vCPU / 2 GB minimum server (brief §2). The tools and
how to re-run them are in [`loadtest/README.md`](../../loadtest/README.md).

The runs found four defects, all fixed in this slice, and two costs fixed later (2026-12-27):

| Finding | What the load showed                                                                                                                                     | Change                                                                                   | Effect                                                                                |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| AUD-333 | The first large import into a new database slowed as it went: the contact "touch" trigger walked the organisation's contacts for every batch of 500      | Migration 0028: the triggers update by primary key                                       | 100,000-row import 90.0 s → 54.7 s; batch cost no longer grows with the size          |
| AUD-334 | Every list sorted all of an organisation's rows to show one page: the descending indexes were `NULLS LAST`, the queries `DESC` (which means NULLS FIRST) | Migration 0029: indexes rebuilt as plain `DESC`; a schema test guards it                 | First page of contacts 72 → 12 ms; 50 users p95 708 → 112 ms                          |
| AUD-335 | PostgreSQL was capped at one core and saturated there while the API used a fifth of one                                                                  | `deploy/compose.yaml`: no CPU cap on PostgreSQL, double CPU weight                       | Capacity 68.6 → 109.6 requests a second                                               |
| AUD-336 | Two requests failed (HTTP 500) at 300 users: concurrent parallel hash joins filled `/dev/shm`                                                            | `max_parallel_workers_per_gather = 0` on 2 vCPU                                          | No errors in any later run                                                            |
| AUD-337 | The audience list recounts every membership on each call (about 110 ms at 120,000 contacts), the largest database cost in the user mix                   | Migration 0035 (2026-12-27, ADR-0021): changes appended by triggers, folded every minute | Read in 0.1 ms at any size (measured on a local copy, not re-run on the stack)        |
| AUD-338 | Contact search scans every contact (a `LIKE '%term%'`, about 47 ms at 120,000)                                                                           | Migration 0034 (2026-12-27, ADR-0021): search by prefix on pattern indexes               | 0.2–1 ms, worst seen 11 ms, instead of 40–74 ms (local copy, not re-run on the stack) |

**Memory was never the limit.** No container was killed or restarted in any run. The highest use
against its limit was PostgreSQL's (462 of 512 MB), most of it reclaimable page cache. Under every
load the four containers together stayed under about 700 MB.

Reviewed independently after the runs (AUD-340–348): the figures below were checked against the
raw logs and corrected where they differed, and the capacity runs were repeated with the final
settings.

## Set-up and its limits

| Item      | Value                                                                                                                                                                                                       |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Machine   | Apple M1, Docker Desktop 29.9 (Linux VM with 8 CPUs and 4 GB)                                                                                                                                               |
| CPU       | Every Mailora container pinned to cores 0 and 1 (`cpuset`), on top of its own CPU cap; the load driver and Mailpit on other cores                                                                           |
| Memory    | The production limits: postgres 512 MB, api 448 MB, worker 512 MB, nginx 64 MB                                                                                                                              |
| Software  | PostgreSQL 18, Node 22, the production images built from this commit                                                                                                                                        |
| Mail      | Mailpit as the SMTP server (STARTTLS required, keeps the newest 500 messages). The worker's sending ceiling raised to 200 a second to measure the worker; a real provider's own rate decides it on a server |
| Driver    | `loadtest/run.mjs` over HTTPS through Nginx, as a browser would; capacity runs inside the backend network, straight to the API, to get past Nginx's per-address limit                                       |
| Test data | One organisation with 120,000 contacts in one audience (100,000 plus 20,000), on the enterprise plan; its sending domain marked verified in the database                                                    |
| Sampling  | `docker stats` per container. Runs before the review were sampled about every 4 s, the final capacity runs every 2 s; averages and peaks come from those samples                                            |

Read the figures as relative rather than as a server's. An M1 core is faster than a typical VPS
vCPU, the disk is a fast local SSD inside a VM (`fdatasync` 81 µs), and there is no network between
the driver and the server. On a real server expect the CPU-bound figures to be lower, perhaps by
half. Re-run these tests on the first server, on a copy with no customers, before opening it to
customers.

## 1. Large contact import

A 100,000-row CSV (4.4 MB) uploaded through Nginx and imported by the worker into a new audience,
on a database as fresh as a new server's (`docker compose down -v`).

| Run                                                       | Upload | Processing                | PostgreSQL CPU (avg) | Peak memory: postgres / api / worker / nginx |
| --------------------------------------------------------- | ------ | ------------------------- | -------------------- | -------------------------------------------- |
| Fresh database, before AUD-333                            | 6.8 s  | 90.0 s (1,111 rows/s)     | 71% of a core        | 188 / 113 / 87 / 8 MB                        |
| Second organisation, statistics already current (before)  | 5.3 s  | 49.7 s (2,012 rows/s)     | —                    | —                                            |
| Fresh database, with migration 0028                       | 6.1 s  | **54.7 s (1,828 rows/s)** | 55% of a core        | 193 / 83 / 77 / 9 MB                         |
| 20,000 more into the same organisation (100,000 existing) | 1.3 s  | 12.2 s (1,636 rows/s)     | —                    | —                                            |

The 20,000-row figures come from the driver's console output; no log file was kept for that run.

All 100,000 rows were created with no failures. Before the fix, the slow-statement log
(`auto_explain`) showed the audience-membership insert's trigger taking from 0.4 s to 2.8 s a batch
and growing, with "Rows Removed by Join Filter" reaching 1.5 million: with statistics that still
described a small organisation, PostgreSQL chose to scan its existing contacts for every batch.
After the fix no statement in the 20,000-row import took over 40 ms except six inserts (0.3 s in
all).

The import is now limited by the worker processing one batch of 500 at a time, by design
(`localConcurrency: 1`), so an import never takes the server from other work.

## 2. Large audience queries

Each operation timed five times through Nginx against the 120,000-contact organisation, one at a
time (the export twice; its figures are the slower of the two runs).

| Operation                                   | Before 0029 (p50) | After 0029 (p50) | After 0029 (max) |
| ------------------------------------------- | ----------------- | ---------------- | ---------------- |
| Contacts, first page of 50                  | 72 ms             | **12 ms**        | 124 ms (first)   |
| Contacts, 20 pages deep by cursor (in all)  | 1,164 ms          | **126 ms**       | 130 ms           |
| Contacts, filtered by audience              | 102 ms            | **8 ms**         | 22 ms            |
| Contacts, subscribed only                   | 95 ms             | **7 ms**         | 11 ms            |
| Search, exact address                       | 66 ms             | 47 ms            | 66 ms            |
| Search, address prefix                      | 65 ms             | 45 ms            | 46 ms            |
| Search, surname                             | 61 ms             | 49 ms            | 49 ms            |
| Audience list with counts                   | 88 ms             | 113 ms           | 361 ms           |
| Segment preview: email contains "77"        | 97 ms             | 49 ms            | 63 ms            |
| Segment preview: first name equals          | 60 ms             | 30 ms            | 31 ms            |
| Analytics overview (30 days)                | 273 ms            | 204 ms           | 211 ms           |
| Campaign list                               | 4 ms              | 4 ms             | 7 ms             |
| Export of all 120,000 contacts (9.1 MB CSV) | 5.5 s             | 2.1 s            | —                |

The "after" column also has AUD-335 and AUD-336 applied: no parallel query, so the audience list's
count is a little slower alone and much faster under concurrency. The list pages, cursor walks and
filters now read only the rows they return. Search and the audience counts still read every contact
(AUD-337, AUD-338): fine at this size, but they grow with the organisation.

## 3. Campaign to a large audience

One campaign from the library's newsletter template to all 120,000 contacts, scheduled to send now,
through the worker's SMTP path to Mailpit. PostgreSQL was still capped at one core during this run.

| Measurement                | Result                                                                                    |
| -------------------------- | ----------------------------------------------------------------------------------------- |
| Recipients frozen          | 120,000 in 11.1 s after scheduling                                                        |
| Delivery                   | 120,000 sent, 0 failed, in 664 s after freezing: **181 messages a second** (ceiling 200)  |
| Checked at the SMTP server | 120,000 accepted, 19.7 KB each on average, DKIM-signed, with one-click `List-Unsubscribe` |
| Checked in the database    | Every recipient `sent` exactly once                                                       |
| Worker                     | Peak 173 MB of 512 MB (average 125 MB); CPU 69% of a core on average, 92% at peak         |
| PostgreSQL                 | Peak 369 MB of 512 MB (mostly page cache); CPU 35% on average                             |
| API (idle meanwhile)       | 72 MB                                                                                     |

Each message is rendered for its recipient (merge tags, tracking links, unsubscribe link), so this
also covers email compilation under load. The worker, not the database, is the limit here, at
about 180 messages a second a core on an M1. Real sending is limited by the provider's rate
(`DELIVERY_RATE_PER_SECOND`, for example 14 a second in a new Amazon SES account): at that rate the
same campaign takes about 2.4 hours, and the worker is almost idle.

## 4. Concurrent users

Each simulated user signs in once, then repeatedly opens a page and waits 1 to 3 seconds (random)
before the next. The mix: the contact list (30%), a contact search, the account, campaigns,
audiences, designs, automations and one campaign's report (10% each). All are reads; writes are
covered by the import and campaign runs.

**Through Nginx** (HTTPS, all from one address):

| Users | Before 0029: requests/s, p50 / p95 / p99                | After 0029: requests/s, p50 / p95 / p99 | PostgreSQL CPU after (avg) |
| ----- | ------------------------------------------------------- | --------------------------------------- | -------------------------- |
| 50    | 22.4/s, 112 / 708 / 1,018 ms                            | **24.2/s, 11 / 112 / 212 ms**           | 37% of a core              |
| 150   | 26.7/s (104 refused with 429), 3,534 / 4,544 / 4,988 ms | 72.7/s, 59% refused with 429            | 44%                        |

At 150 users from one address Nginx refused most requests, as configured (30 requests a second per
address, burst 60, ADR-0018). That limit protects against one abusive client. It also applies to an
office whose staff share one public address: see AUD-339.

**Straight to the API** (from inside the backend network, no per-address limit). "After" is with
the final settings: no CPU cap and double CPU weight for PostgreSQL, no parallel query:

| Run                               | Before AUD-335/336                               | After                                           |
| --------------------------------- | ------------------------------------------------ | ----------------------------------------------- |
| 300 users, 1–3 s between pages    | 67.2/s; p50 2,255 ms, p95 3,485 ms; **2 errors** | **105.9/s; p50 712 ms, p95 1,545 ms; 0 errors** |
| 40 users with no pause (capacity) | 68.6/s; p50 498 ms, p95 1,300 ms                 | **109.6/s; p50 293 ms, p95 978 ms**             |
| PostgreSQL CPU (avg)              | 94–96% (its one-core cap)                        | 172–177% (both cores)                           |
| API CPU (avg) / peak memory       | 19% / 114 MB                                     | 22–24% / 103 MB                                 |

So the server answers about **105–110 requests a second** of this mix, with PostgreSQL using both
cores. About 50 people working at once get answers in well under a second; at 300 clicking every
1 to 3 seconds (demand of about 120 requests a second) requests queue for about a second. People
in a real session pause far longer between pages, so this is a lower bound on how many can be
signed in at once.

PostgreSQL is now the limit. Most of its time goes to the audience counts (AUD-337) and contact
search (AUD-338); the other reads take a few milliseconds each.

## 5. Memory and CPU summary

Peak memory (MB) per container in each run, against its limit:

| Run                               | postgres (512) | api (448) | worker (512) | nginx (64) |
| --------------------------------- | -------------- | --------- | ------------ | ---------- |
| Import of 100,000 (after 0028)    | 193            | 83        | 77           | 9          |
| Queries                           | 216            | 89        | 54           | 8          |
| Campaign to 120,000               | 369            | 72        | 173          | 7          |
| 150 users via Nginx (before 0029) | 462            | 108       | 100          | 10         |
| 300 users direct (final settings) | 144            | 103       | 82           | 5          |

PostgreSQL's figure is mostly page cache: just after the run with its 462 MB peak, 75 MB was process
memory, 150 MB the shared buffers and the rest cached table data, which the kernel reclaims before it would kill
anything. The Node processes stayed far below their heap ceilings. Restart counts and `OOMKilled`
were checked after the runs: 0 and false for every container.

The API and worker keep their one-core caps. Caps are ceilings, not reservations, so PostgreSQL also
has double CPU weight (`cpu_shares: 2048`): when the API and worker are both busy at their caps it
still gets one of the two cores (AUD-341).

## What this means for the 2 vCPU / 2 GB server

- **Memory fits** with room: the limits total about 1.5 GB, and under load the containers used
  under 700 MB together.
- **CPU is the first limit**, and it is PostgreSQL's. About 105–110 API requests a second on the test
  machine; perhaps half that on a typical VPS. Fixing AUD-337 and AUD-338 was the next step before
  more hardware (done 2026-12-27, ADR-0021; not yet re-measured on the stack).
- **Imports and sending are paced by design** (one import batch at a time; the provider's sending
  rate), so neither takes the server from interactive use.
- Grow as [Resources and scaling](../deployment/scaling.md) describes; the first sign to watch is
  PostgreSQL's CPU in `docker stats` while pages are slow.
