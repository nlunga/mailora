# Resources and scaling

Mailora starts on one 2 vCPU / 2 GB server and grows by giving each part more room, then by moving
parts to their own hosts. Nothing here needs Kubernetes, Redis or a message broker until the
largest step (brief §2.7–2.8; ADR-0002, ADR-0018).

## Limits per service (2 GB server)

Set in `deploy/compose.yaml`. A container that reaches its memory limit is killed and restarted by
Docker (`restart: unless-stopped`), so the limits protect the others, above all PostgreSQL.

| Service    | Memory | CPU           | Node heap | Render thread heap | Idle (measured) | Notes                                                                                                                                                                                                                 |
| ---------- | ------ | ------------- | --------- | ------------------ | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `postgres` | 512 MB | — (weight 2×) | —         | —                  | 59 MB           | `shared_buffers` 128 MB, `max_connections` 40, `work_mem` 4 MB, no parallel query                                                                                                                                     |
| `api`      | 576 MB | 1.0           | 192 MB    | 128 MB             | 70 MB           | 10 database connections; builder previews and test emails render in a worker thread; image optimisation (sharp, one at a time, up to about 230 MB outside the heap, plus up to four 10 MiB uploads waiting, ADR-0022) |
| `worker`   | 512 MB | 1.0           | 224 MB    | 160 MB             | 56 MB           | 3 + 2 database connections; rendering, imports, delivery                                                                                                                                                              |
| `nginx`    | 64 MB  | 0.5           | —         | —                  | 4 MB            | One worker process                                                                                                                                                                                                    |
| `migrate`  | 256 MB | —             | —         | —                  | —               | Runs only during start-up and updates                                                                                                                                                                                 |

The email render thread has its own heap ceiling (`EMAIL_RENDER_MAX_HEAP_MB`), on top of the
process's (`NODE_OPTIONS`); both, plus Node's own overhead (about 60–80 MB), must stay under the
container's limit, or a heavy email gets the whole process killed instead of only its render.

Total limits: about 1.65 GB, leaving about 370 MB for the OS, Docker and the page cache, plus 2 GB
of swap as a safety margin. CPU values are caps, not reservations: on 2 vCPU the services share.
PostgreSQL has no cap, because every request waits on it. Caps are ceilings, not reservations, so it
also has double CPU weight (`cpu_shares: 2048`): when the api and worker are both busy at their
one-core caps, it still gets one of the two cores. Idle figures were measured on 2026-12-26.

Under load (slice 21b, [Load and resource tests](../performance/LOAD_TESTS.md)) no container came
near its memory limit: peaks of 462 MB for PostgreSQL (mostly page cache), 116 MB for the api and
173 MB for the worker while it sent to 120,000 contacts. CPU ran out first, and it was
PostgreSQL's: about 105–110 API requests a second on the test machine with both cores busy.

## When to grow

Watch the admin portal's Monitoring page and its warnings (memory under 15% available, disk over
85%, load over 2 per CPU, database connections over 80%, queue backlog over 15 minutes), and
`docker stats`:

| Sign                                                                                                                         | Step                                                                                                                            |
| ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Host memory warnings, or containers restarting (`docker compose ps` shows restarts, `docker inspect -f '{{.RestartCount}}'`) | Move to 4 GB and raise the limits (below)                                                                                       |
| Disk over 85%                                                                                                                | Larger disk, or move backups off the server sooner; check the largest tables ([Operations](operations.md#database-maintenance)) |
| Queue backlog: campaigns take longer than expected, automation steps late                                                    | Raise `DELIVERY_RATE_PER_SECOND` within the provider's rate; then a second worker (below)                                       |
| Database CPU or IO high while the API is slow                                                                                | Move PostgreSQL to its own server (below)                                                                                       |
| Database connections over 80%                                                                                                | Add PgBouncer, or lower `DB_POOL_MAX`                                                                                           |
| More traffic than one API process serves                                                                                     | A second API instance (below)                                                                                                   |

## Step 1: a bigger server (4 GB)

Put local changes in `deploy/compose.override.yaml`, which Docker Compose reads automatically and
git ignores, so `git pull` never conflicts with them (edit the tracked `compose.yaml` and Nginx
files only in the repository itself):

```yaml
# deploy/compose.override.yaml: 4 GB server
services:
  postgres:
    mem_limit: 1g
    command:
      - postgres
      - -c
      - config_file=/etc/postgresql/postgresql.conf
      - -c
      - shared_buffers=256MB
      - -c
      - effective_cache_size=768MB
      - -c
      - work_mem=8MB
      # Only with 4 or more vCPUs: parallel query (off on 2 vCPU, AUD-336).
      # It needs more /dev/shm: uncomment shm_size below with it, or
      # concurrent queries fail with "could not resize shared memory segment".
      # - -c
      # - max_parallel_workers_per_gather=2
    # shm_size: 512m
  api:
    mem_limit: 768m
    environment:
      NODE_OPTIONS: --max-old-space-size=320
      EMAIL_RENDER_MAX_HEAP_MB: '192'
  worker:
    mem_limit: 896m
    environment:
      NODE_OPTIONS: --max-old-space-size=448
      EMAIL_RENDER_MAX_HEAP_MB: '256'
      DELIVERY_CONCURRENCY: '8'
```

Then `docker compose up -d` (PostgreSQL restarts with the new settings: a few seconds of API
errors; do it at a quiet time). Check it took effect with `docker stats --no-stream`.

## Step 2: a second worker

Workers coordinate through PostgreSQL, so more of them share the queues safely. Add a service in
`deploy/compose.override.yaml` that repeats `worker` with its own `hostname`. Remember that `DELIVERY_RATE_PER_SECOND` applies per worker: halve it
when doubling workers to keep the same total rate. Each worker adds 5 database connections.

## Step 3: PostgreSQL on its own server

1. Set up PostgreSQL 18 on the new host with the same roles (`deploy/postgres/10-mailora-roles.sh`
   shows the statements) and the tuning in `deploy/postgres/postgresql.conf` sized for that host.
   Allow connections only from the app server, over TLS.
2. Take a backup, restore it on the new host (`pg_restore -U mailora_owner -d mailora …`).
3. In `deploy/compose.yaml`, point `DATABASE_URL` and `DATABASE_MIGRATION_URL` at the new host
   (add `?sslmode=require`), remove the `postgres` service and the `depends_on` entries on it, and
   change `backup.sh` to run `pg_dump` against the new host.
4. Consider managed PostgreSQL, which also gives point-in-time recovery instead of daily dumps.

## Step 4: more than one API instance

Sessions already live in PostgreSQL, and the form and API key limits are counted there (ADR-0023).
The sign-in throttle and per-route limits stay per process, so with two instances a client gets up
to twice those small allowances; put the instances behind Nginx's `upstream mailora_api` block.

## Later

- Images and other uploads in S3-compatible object storage (with the image library, slice 11b).
- A second email provider for failover (the delivery layer is provider-neutral, ADR-0010).
- Point-in-time recovery (WAL archiving) once a day's loss of data is too much: today's recovery
  point is the last daily backup.
