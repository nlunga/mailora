import { pino } from 'pino';
import { createDatabase } from './db/client.js';
import { checkRestrictedRole } from './db/role-check.js';
import { createRenderPool } from '@mailora/email';
import { createDeliveryProvider } from './delivery/providers.js';
import { deliveryProviderConfig, loadWorkerConfig, mailTransportConfig } from './jobs/config.js';
import { createMailer } from './mail/mailer.js';
import { startWorker } from './jobs/worker.js';
import { serializeError } from './lib/log-serializers.js';

/** Background worker entrypoint: `node dist/worker.js` (ADR-0002). */
const config = loadWorkerConfig();
const logger = pino({
  level: config.LOG_LEVEL,
  base: { service: 'mailora-worker' },
  serializers: { err: serializeError },
});

const database = createDatabase({
  connectionString: config.DATABASE_URL,
  max: config.WORKER_DB_POOL_MAX,
  statementTimeoutMs: config.DB_STATEMENT_TIMEOUT_MS,
  applicationName: 'mailora-worker-jobs',
});

const roleProblem = await checkRestrictedRole(database.pool);
if (roleProblem) {
  if (config.NODE_ENV === 'production') {
    logger.fatal(roleProblem);
    await database.close();
    process.exit(1);
  }
  logger.warn(roleProblem);
}

const mailer = createMailer(mailTransportConfig(config), logger);
// Campaign delivery: the provider and a render worker that starts on first
// use and is released when idle (ADR-0006).
const provider = await createDeliveryProvider(deliveryProviderConfig(config));
const renderer = createRenderPool();
logger.info(
  { provider: provider.name, ratePerSecond: config.DELIVERY_RATE_PER_SECOND },
  'campaign delivery configured',
);

const worker = await startWorker({
  connectionString: config.DATABASE_URL,
  queuePoolMax: config.WORKER_QUEUE_POOL_MAX,
  pollingIntervalSeconds: config.WORKER_POLL_INTERVAL_SECONDS,
  db: database.db,
  logger,
  mailer,
  appOrigin: new URL(config.APP_ORIGIN).origin,
  delivery: {
    provider,
    renderer,
    ratePerSecond: config.DELIVERY_RATE_PER_SECOND,
    unsubscribeSecret: config.UNSUBSCRIBE_SECRET,
    settings: { batchSize: config.DELIVERY_BATCH_SIZE, concurrency: config.DELIVERY_CONCURRENCY },
    socialIconBaseUrl: config.EMAIL_SOCIAL_ICON_BASE_URL || undefined,
  },
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'worker shutting down');
  const force = setTimeout(
    () => process.exit(1),
    (config.WORKER_SHUTDOWN_TIMEOUT_SECONDS + 5) * 1000,
  );
  force.unref();
  try {
    await worker.stop(config.WORKER_SHUTDOWN_TIMEOUT_SECONDS);
    mailer.close();
    provider.close();
    await renderer.close();
    await database.close();
    process.exit(0);
  } catch (err) {
    logger.error({ err }, 'error during worker shutdown');
    process.exit(1);
  }
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
