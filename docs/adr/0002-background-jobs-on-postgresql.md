# ADR-0002: Background jobs on PostgreSQL before Redis

- **Status:** Accepted, implemented 2026-12-17 (pg-boss 12.42.2, first job: expired-session cleanup)
- **Date:** 2026-12-17

## Context

The brief requires asynchronous processing for imports, exports, sending, webhooks, automations and
analytics. BullMQ + Redis is the common choice, but Redis is another resident service on a 2 GB host
and another thing to back up and secure. PostgreSQL is already present and durable.

## Options considered

1. **BullMQ + Redis.** High throughput, mature. Adds a service, memory, and a second durable store to reason about.
2. **pg-boss (PostgreSQL-backed queue).** No new service; jobs are transactional with business data; uses `SKIP LOCKED`. Lower ceiling than Redis, well above our initial volumes.
3. **Hand-rolled queue tables.** Full control; re-implements retries, scheduling and cron.

## Decision

Use **pg-boss** for orchestration jobs (import file X, start campaign Y, run automation step Z),
behind a small internal `JobQueue` interface so the backend can be swapped.

Do not create one queue job per recipient for campaign delivery. Store recipients in a
`campaign_recipients` table with a status column. Send in batches: workers claim rows with
`SELECT … FOR UPDATE SKIP LOCKED`, mark them, and send. The unique `(campaign_id, contact_id)`
constraint plus per-row status is the idempotency guarantee against duplicate delivery.

### Implementation notes

- The pg-boss schema (`pgboss`) is installed by a normal migration (`drizzle/0003_job_queue.sql`),
  generated with `npm run db:pgboss-sql -w @mailora/api -- install` and owned by the owner role.
  The app role receives DML/EXECUTE grants only.
- The worker runs pg-boss as the restricted app role with `migrate`, `createSchema` and `reindex`
  disabled. **Partitioned queues are not allowed** (they create tables at runtime).
- pg-boss is pinned to an exact version. Upgrading means generating
  `scripts/pgboss-sql.ts migrate <fromVersion>` into a new migration. The `detectSchemaDrift`
  test in `test/jobs.test.ts` fails if this is forgotten.
- Index re-building (`REINDEX CONCURRENTLY`) is an owner-role maintenance task
  (`boss.getReindexCommands()`), not run by the worker.
- Handlers must be idempotent and pass tenant context explicitly via `withTenant` when they touch tenant data.

## Consequences

- No Redis until it is justified by measured queue throughput or a cross-instance rate-limit/cache need. The upgrade trigger will be documented in `docs/PERFORMANCE_STRATEGY.md`.
- Queue load shares the database's I/O and connection budget; worker pool sizes must be counted in `max_connections` planning.
