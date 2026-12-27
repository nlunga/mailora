# Queues and jobs

All background work runs in the worker process from queues kept in PostgreSQL by **pg-boss**
(schema `pgboss`), so there is no Redis or broker to run
([ADR-0002](../adr/0002-background-jobs-on-postgresql.md)). Queues and their policies are declared
once in `apps/api/src/jobs/queue.ts`; handlers are registered in `apps/api/src/jobs/worker.ts`.

```mermaid
flowchart LR
  API -->|"send() inside the request's<br/>transaction"| Q[(pgboss.job)]
  C[pg-boss cron] --> Q
  M[maintenance job] -->|re-enqueue lost work| Q
  Q --> W1[Worker handlers]
  W1 -->|continuations| Q
```

## Rules every job follows

- **Enqueued in the same transaction** as the change that needs it, where that matters (scheduling,
  dispatch, resuming), so a rollback leaves no job and a commit always has one.
- **Payloads hold ids only**, never email addresses or content. Handlers re-read what they need inside
  the organisation's tenant scope.
- **Idempotent:** a handler checks that the work is still wanted (for example a campaign still
  scheduled for that time) before acting, because a job can run twice.
- **Bounded:** every queue has an expiry; long work is cut into slices that queue their own
  continuation.
- **Kept briefly:** finished jobs are deleted after an hour (the frequent ticks) up to 30 days, depending on the queue.

## Queues

| Queue                         | Started by                                                                                                        | Policy                | Retries                      | Expiry |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------- | ---------------------------- | ------ |
| `maintenance.session-cleanup` | Hourly at :17                                                                                                     | —                     | 3, 60 s apart                | 10 min |
| `email.platform`              | Sign-up, reset, invitations, alerts                                                                               | —                     | 5, 30 s up to 30 min         | 2 min  |
| `contacts.import`             | An import is confirmed                                                                                            | —                     | 3, 30 s                      | 60 min |
| `campaigns.dispatch`          | Scheduling (delayed to send time)                                                                                 | —                     | 3, 30 s                      | 15 min |
| `campaigns.deliver`           | Dispatch, resume, maintenance                                                                                     | stately, per campaign | 5, 30 s up to 10 min         | 15 min |
| `campaigns.test-email`        | A test email is requested                                                                                         | —                     | 3, 30 s                      | 2 min  |
| `analytics.rollup`            | Every 5 minutes                                                                                                   | singleton             | 1                            | 10 min |
| `automations.tick`            | Every minute, nudged every `AUTOMATION_POLL_SECONDS` (10 s)                                                       | stately               | none (the next tick retries) | 5 min  |
| `automations.sweep`           | Every minute                                                                                                      | singleton             | 1                            | 10 min |
| `webhooks.tick`               | Every minute, nudged more often                                                                                   | stately               | none                         | 5 min  |
| `domains.check`               | Maintenance (new domains hourly, others twice a day), or on request                                               | stately, per domain   | 2, 60 s                      | 5 min  |
| `domains.remove`              | A domain is deleted                                                                                               | —                     | 5, 60 s                      | 5 min  |
| `billing.event`               | A Paystack webhook is stored                                                                                      | —                     | 10, 60 s up to 4 h           | 5 min  |
| `billing.tick`                | Every 5 minutes                                                                                                   | stately               | none                         | 10 min |
| `platform.monitor`            | Every 5 minutes                                                                                                   | stately               | none                         | 2 min  |
| `exports.build`               | A background export is asked for (ADR-0025); one at a time                                                        | —                     | none (fails in words)        | 60 min |
| `maintenance.export-cleanup`  | Hourly at :23: expiry, purge, strays, crashed builds' work folders                                                | singleton             | none (the next run retries)  | 30 min |
| `campaigns.rss-tick`          | Every 5 minutes (ADR-0029)                                                                                        | singleton             | none                         | 10 min |
| `delivery.bounce-mailbox`     | Every 5 minutes at :02, :07, …, when a bounce mailbox is set (ADR-0031)                                           | singleton             | none                         | 10 min |
| `maintenance.reseal`          | At start (one job however many workers) and hourly at :41, while `DATA_ENCRYPTION_KEY_PREVIOUS` is set (ADR-0034) | singleton             | none                         | 10 min |

`stately` keeps at most one waiting and one running job (per `singletonKey`), which is how one
delivery job per campaign and one tick at a time are guaranteed.

## The maintenance job

Hourly, `maintenance.session-cleanup` also tidies up and repairs:

- deletes expired sessions and tokens, old import rows, test sends, form confirmations and
  integration logs;
- fails imports and campaigns that stalled;
- gives every campaign that is `queued` or `sending` but has no delivery job a new one, so a lost job
  cannot strand a campaign (a job waiting out a back-off is left alone);
- queues DNS checks for sending domains that are due.

## Concurrency on a small server

Most handlers run one job at a time (`localConcurrency: 1`); imports and domain checks run two.
Delivery parallelism is inside the job (`DELIVERY_CONCURRENCY` messages in flight, paced by
`DELIVERY_RATE_PER_SECOND`); automations by `AUTOMATION_CONCURRENCY`. Fairness between organisations
comes from time slices and interleaved claims, not from more threads.

A second worker process can be added with the same image: claims use `FOR UPDATE SKIP LOCKED`, and
pg-boss distributes jobs safely ([Scaling](../deployment/scaling.md)).

## Worker health

The worker writes a heartbeat to `worker_heartbeats` every 30 seconds. `GET /api/health/worker`
reports 503 if none arrived in 2 minutes, and the monitoring job alerts on a stale worker and on the
oldest ready job waiting more than 15 minutes ([Logging and monitoring](./logging-and-monitoring.md)).
Schema changes to pg-boss are applied by migrations, never by the worker at start.
