# Logging and monitoring

How to see what Mailora is doing, and how it tells operators when something is wrong
([ADR-0017](../adr/0017-super-admin-portal-and-monitoring.md)). Commands for a server are in
[Operations](../deployment/operations.md#monitoring).

## Logs

The API and worker write **JSON lines with pino**; the level is `LOG_LEVEL` (`info` by default).
In production, containers log to Docker's `local` driver, rotated at 10 MB × 5 files each.

| Kept out of logs                                           | How                                                                                          |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Cookies, `Authorization`, `Set-Cookie`                     | Fastify logger redaction                                                                     |
| Query strings (reset and verification tokens travel there) | `serializeRequest` logs the path with `?[query]` (`lib/log-serializers.ts`)                  |
| SQL parameters (they hold addresses and names)             | `serializeError` strips Drizzle's query parameters                                           |
| Request and response bodies                                | Never logged                                                                                 |
| Tokens in unsubscribe, confirmation and tracking paths     | Nginx writes `[token]` instead; the API's tracking and unsubscribe routes log at `warn` only |
| Provider replies (they can quote addresses)                | Delivery keeps a short error code only                                                       |

Client IP addresses do appear, in Nginx's access log and in audit records.

Useful fields: `reqId` (one per request), `jobId` on worker lines, and `err` with its `code` for
classified errors.

## Error records for the admin portal

Unexpected errors are logged and also recorded in `platform_errors` by `recordPlatformError`
(`lib/platform-errors.ts`), so administrators can see them without reading logs:

- sources `api`, `worker`, `billing`; stores the error code, a message cut to 300 characters, the
  route pattern and the organisation id, never request data;
- at most 60 rows a minute per process, and recording never throws;
- the application role may only insert; administrators read them through a definer function;
- purged by the hourly cleanup.

## Health endpoints

| Endpoint                 | Answers                                                                                       | Use                                    |
| ------------------------ | --------------------------------------------------------------------------------------------- | -------------------------------------- |
| `GET /api/health`        | 200 if the process is up                                                                      | Liveness                               |
| `GET /api/health/ready`  | 200 after `select 1` succeeds; 503 otherwise                                                  | Container health check, uptime monitor |
| `GET /api/health/worker` | 200 if a worker heartbeat arrived in the last 2 minutes; 503 otherwise (60 requests a minute) | Uptime monitor                         |

Point an external uptime monitor at the last two; it is the only alert that works when the whole
server is down.

## The monitoring page

`/admin/monitoring` in the super-admin portal refreshes every 15 seconds and shows host memory, disk
and load, database connections and size, queue depth and the oldest waiting job, worker heartbeats,
sending health and recent server errors.

The `platform.monitor` job checks the same figures **every 5 minutes** and emails administrators when
one crosses a threshold (each warning at most every 6 hours):

| Measure                      | Warning                   | Critical |
| ---------------------------- | ------------------------- | -------- |
| Memory available             | under 15%                 | under 5% |
| Disk used                    | over 85%                  | over 95% |
| Load per CPU                 | over 2                    | —        |
| Database connections in use  | over 80% of the maximum   | —        |
| Oldest ready job in a queue  | waiting over 15 minutes   | —        |
| Worker heartbeat             | none for 120 seconds      | —        |
| Hard bounce rate (last 24 h) | over 5%, once 200+ sent   | —        |
| Complaint rate (last 24 h)   | over 0.1%, once 200+ sent | —        |

Thresholds live in `THRESHOLDS` (`apps/api/src/modules/admin/monitoring.ts`). Containers see the
host's memory and disk, so those figures are the server's.

## Audit log

Separate from logs: `audit_logs` records who did what in each organisation (sign-ins, role changes,
sends, deletions, exports, key and webhook changes, admin actions), in the same transaction as the
change. Super-administrators read it in the portal (`/admin/audit`). Owners and admins read their
own organisation's entries at **Settings → Audit log** (`GET /api/organisation/audit`, `audit:read`,
ADR-0024). There, actions by Mailora staff show without the administrator, their reason, details or
address. Labels for actions live in `packages/shared/src/audit.ts`. Give a new action a label, and
record only metadata the organisation's owners and admins may read.
