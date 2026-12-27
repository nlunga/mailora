import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createDatabase } from './db/client.js';
import { loadCountryDatabase } from './delivery/geoip.js';
import { checkRestrictedRole } from './db/role-check.js';
import { createQueueClient, ensureQueues } from './jobs/queue.js';

const config = loadConfig();
const database = createDatabase({
  connectionString: config.DATABASE_URL,
  max: config.DB_POOL_MAX,
  statementTimeoutMs: config.DB_STATEMENT_TIMEOUT_MS,
});
// Send-only queue client: the API enqueues, the worker process consumes.
const queue = createQueueClient({
  connectionString: config.DATABASE_URL,
  max: 2,
  instanceName: 'api',
  schedule: false,
  supervise: false,
});
await queue.start();
// Idempotent; lets the API enqueue even if the worker has never started.
await ensureQueues(queue);
// Countries for reports (ADR-0033): a configured file that cannot be read stops
// the start, rather than quietly reporting no countries.
const countryLookup = config.GEOIP_COUNTRY_DB
  ? await loadCountryDatabase(config.GEOIP_COUNTRY_DB)
  : null;
const app = await buildApp({
  config,
  db: database.db,
  pool: database.pool,
  jobs: queue,
  countryLookup,
});
if (countryLookup) app.log.info({ ranges: countryLookup.size }, 'country database loaded');

const roleProblem = await checkRestrictedRole(database.pool);
if (roleProblem) {
  if (config.NODE_ENV === 'production') {
    app.log.fatal(roleProblem);
    await database.close();
    process.exit(1);
  }
  app.log.warn(roleProblem);
}

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, 'shutting down');
  const force = setTimeout(() => process.exit(1), 10_000);
  force.unref();
  try {
    await app.close();
    await queue.stop({ graceful: true, timeout: 5_000, close: true });
    await database.close();
    process.exit(0);
  } catch (err) {
    app.log.error({ err }, 'error during shutdown');
    process.exit(1);
  }
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

await app.listen({ host: config.HOST, port: config.PORT });
