# Performance

Mailora is designed to run on a **2 vCPU / 2 GB** server. Every module keeps to memory budgets, does
heavy work in the background, and reads summaries instead of scanning history. Measurements, module
by module, are in [Performance strategy](../PERFORMANCE_STRATEGY.md); the load and resource tests on a
constrained stack are in [Load tests](../performance/LOAD_TESTS.md).

## Budgets

| Resource       | Budget                                                                      | Production Compose limit | Measured peak under load   |
| -------------- | --------------------------------------------------------------------------- | ------------------------ | -------------------------- |
| API process    | ≤ 256 MB steady                                                             | 448 MB                   | 108 MB                     |
| Worker process | ≤ 384 MB                                                                    | 512 MB                   | 173 MB (sending at 181/s)  |
| PostgreSQL     | `shared_buffers` 128 MB, 40 connections (`deploy/postgres/postgresql.conf`) | 512 MB                   | 462 MB (mostly page cache) |
| Nginx          | —                                                                           | 64 MB                    | under 10 MB                |
| Web entry JS   | ≤ 130 KB gzip; builder and canvas lazy                                      | —                        | 118 KB gzip (slice 19)     |

All four containers together stayed under about 700 MB in every load test; none was killed or
restarted.

## Measured capacity

From [Load tests](../performance/LOAD_TESTS.md), on two pinned cores of an Apple M1 (faster per core
than a typical VPS, so read these as relative):

| Workload                  | Result                                                   |
| ------------------------- | -------------------------------------------------------- |
| Import 100,000 contacts   | 54.7 s (1,828 rows a second)                             |
| Freeze 120,000 recipients | 11.1 s                                                   |
| Send to 120,000           | 181 messages a second, each personalised and DKIM-signed |
| Contact list, first page  | 12 ms at 120,000 contacts; 20 pages deep, 126 ms in all  |
| Mixed browsing            | 105–110 requests a second; 50 people at once: p95 112 ms |

PostgreSQL is the limit. Its two largest costs, audience counts (AUD-337) and contact search
(AUD-338), were fixed afterwards (ADR-0021): counts are kept by triggers, and search matches the start
of the email, domain or name through indexes. The figures above predate that.

## Practices

**Database**

- Every list pages by key against an index in the same order, never by offset. Descending index
  columns are `NULLS FIRST` to match `ORDER BY … DESC`; a schema test enforces it.
- A statement timeout on every API connection (15 s), shorter for segment counts.
- Counts that screens show often are kept by triggers or by the 5-minute analytics roll-up.
- No parallel query (`max_parallel_workers_per_gather = 0`): on two cores it gained nothing and
  concurrent hash joins exhausted shared memory (AUD-336). PostgreSQL has no CPU cap and twice the
  CPU weight of the app containers (AUD-335).
- Sessions are touched at most once an hour.

**Background work**

- Imports and exports stream: uploads are parsed in chunks into staging batches of 500; the worker
  imports 500 rows per transaction; exports read keyset pages of 1,000 in short transactions.
- Sending claims batches with `SKIP LOCKED` in 30-second slices; the email is rendered once per
  campaign and personalised per recipient.
- Rendering runs in one thread with a heap cap, a bounded queue and a cache, and stops when idle
  ([Rendering](./rendering.md)).
- Handlers declare their concurrency explicitly; fairness comes from slices and interleaving.

**Web app**

- One lazily loaded chunk per route; the builder and the automation canvas are separate chunks.
- Server data cached and invalidated by TanStack Query; searches are debounced.
- Static files are fingerprinted and served by Nginx with a one-year immutable cache;
  `index.html` is never cached.

## Re-running the measurements

The load-test kit is in [`loadtest/`](../../loadtest/README.md). It runs against the production
images with their limits, refuses remote targets unless told otherwise, and must not run alongside
other tests.
