# Load and resource tests

Tools for slice 21b: the production stack (`deploy/`) under its 2 GB memory limits, pinned to two
CPUs to stand in for a 2 vCPU VPS, driven through its public HTTP API. Results and analysis:
[`docs/performance/LOAD_TESTS.md`](../docs/performance/LOAD_TESTS.md).

**For a workstation only, or a copy with no customers and no real email provider.** `setup`
gives the test organisation an unlimited plan and marks its sending domain verified directly in
the database, as the PostgreSQL superuser (a workstation has no public DNS). `campaign` sends to
every test contact: through a real provider that would be tens of thousands of bounces against your
account. The driver therefore refuses any address but this machine or the stack's own `api`
(override with `LOADTEST_ALLOW_REMOTE=1`), and `campaign` refuses unless the worker delivers to
Mailpit. **Never point it at a server with real customers.**

## Files

| File                    |                                                                                                                                                                                                                                           |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `compose.loadtest.yaml` | Override: every Mailora container on CPUs 0 and 1; the worker's rate ceiling raised (`LOADTEST_RATE_PER_SECOND`, default 200) to measure the worker rather than a provider; Mailpit (the SMTP sink) on its own CPUs, keeping 500 messages |
| `run.mjs`               | Driver (Node 22, no dependencies): `setup`, `import N [prefix]`, `queries`, `campaign`, `users VUS SECONDS [THINK_MS]`                                                                                                                    |
| `sample.sh`             | Samples memory, CPU and processes of each container every 2 s into a CSV                                                                                                                                                                  |
| `summarise.sh`          | Peak and average per container from such a CSV                                                                                                                                                                                            |

CPU figures are per core, as `docker stats` reports them: 100% is one full core, and two cores give
200% in all.

## Running

```bash
deploy/scripts/local-setup.sh            # once: local certificates and env files
cd deploy
lt() { docker compose --env-file local/compose.env -f compose.yaml -f compose.local.yaml -f ../loadtest/compose.loadtest.yaml "$@"; }
lt up -d --build
cd ..
export NODE_EXTRA_CA_CERTS=deploy/local/ca.pem

node loadtest/run.mjs setup              # a new user, organisation, domain and audience
loadtest/sample.sh loadtest/results/import.csv & node loadtest/run.mjs import 100000; kill %1
loadtest/summarise.sh loadtest/results/import.csv
node loadtest/run.mjs queries
node loadtest/run.mjs campaign           # sends to the whole audience through Mailpit
node loadtest/run.mjs users 50 120 2000  # 50 people clicking every 1-3 s, through Nginx
```

Run one test at a time. For a database as fresh as a new server's, `lt down -v` first (this deletes
the local stack's data).

Capacity without Nginx's per-address limit (30 requests a second from one address, by design): run
the driver inside the backend network against the API directly:

```bash
docker run --rm --network mailora_backend -v "$PWD/loadtest:/lt" -e LOADTEST_BASE=http://api:3000 \
  -e LOADTEST_ORIGIN=https://localhost:8443 -e LOADTEST_PG_CONTAINER=mailora-postgres-1 \
  node:22-bookworm-slim node /lt/run.mjs users 100 60 0
```

`results/` (git-ignored) holds the state file with the test user's session, the generated CSV
files and the samples.
