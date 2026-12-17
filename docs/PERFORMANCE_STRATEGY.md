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

## Practices required for upcoming modules

- Streaming CSV import/export; never buffer whole files.
- Keyset pagination for contacts and events.
- Pre-aggregated analytics tables updated by scheduled jobs; dashboards never scan raw events.
- Batch sending via `SKIP LOCKED` claims (ADR-0002).
