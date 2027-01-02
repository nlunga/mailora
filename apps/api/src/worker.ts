import { socialIconBaseUrl } from './config.js';
import { probeTrackingHost } from './delivery/tracking-host.js';
import { imapBounceMailbox } from './jobs/bounce-mailbox.js';
import { createImageStore } from './lib/storage/index.js';
import { pino } from 'pino';
import { createBillingDeps } from './modules/billing/deps.js';
import { createDatabase } from './db/client.js';
import { checkRestrictedRole } from './db/role-check.js';
import { createRenderPool } from '@mailora/email';
import { Resolver } from 'node:dns/promises';
import { createDeliveryProvider } from './delivery/providers.js';
import {
  createSesIdentityApi,
  createSesProviderDomains,
  relayProviderDomains,
} from './delivery/provider-domains.js';
import {
  checkSesConfigurationSets,
  createSesConfigurationSetApi,
  MissingConfigurationSetError,
} from './delivery/ses-configuration-sets.js';
import { secretBoxFromConfig } from './lib/secret-box.js';
import { createExportStore } from './lib/storage/exports.js';
import {
  deliveryProviderConfig,
  liveEmailRelayConfig,
  loadWorkerConfig,
  mailTransportConfig,
} from './jobs/config.js';
import { withLiveCopies } from './delivery/live-email.js';
import { createMailer } from './mail/mailer.js';
import { startWorker } from './jobs/worker.js';
import { serializeError } from './lib/log-serializers.js';
import { recordingLog } from './lib/platform-errors.js';
import { sendWebhook } from './modules/automations/webhook.js';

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

// The SES configuration sets named, checked once (AUD-600): a set SES says
// does not exist stops the start; other failures are only logged.
const sesSets = [
  config.DELIVERY_PROVIDER === 'ses' ? config.SES_CONFIGURATION_SET : undefined,
  config.MAIL_TRANSPORT === 'ses' ? config.MAIL_SES_CONFIGURATION_SET : undefined,
];
if (config.SES_REGION && sesSets.some(Boolean)) {
  try {
    await checkSesConfigurationSets(
      await createSesConfigurationSetApi(config.SES_REGION),
      sesSets,
      config.SES_REGION,
      logger,
    );
  } catch (err) {
    if (!(err instanceof MissingConfigurationSetError)) {
      // The check itself could not run (the SDK failed to load): only warn.
      logger.warn({ err }, 'could not check SES configuration sets');
    } else {
      logger.fatal({ err }, 'SES configuration set missing');
      await database.close();
      process.exit(1);
    }
  }
}

// Campaign delivery: the provider and a render worker that starts on first
// use and is released when idle (ADR-0006).
const usual = {
  mailer: createMailer(mailTransportConfig(config), logger),
  provider: await createDeliveryProvider(deliveryProviderConfig(config)),
};
// Staging only: while an administrator has real email on, each message the
// catcher took also goes to the real recipient (ADR-0038).
const liveRelay = liveEmailRelayConfig(config);
const { mailer, provider } = liveRelay
  ? withLiveCopies(database.db, usual, {
      provider: await createDeliveryProvider(liveRelay.smtp),
      mailer: createMailer({ ...liveRelay.smtp, from: liveRelay.from }, logger),
      log: logger,
    })
  : usual;
const renderer = createRenderPool({ maxHeapMb: config.EMAIL_RENDER_MAX_HEAP_MB });
logger.info(
  { provider: provider.name, ratePerSecond: config.DELIVERY_RATE_PER_SECOND },
  'campaign delivery configured',
);

// Sending domains: DNS through the system's resolvers with bounded waits, and
// (with SES) registration of verified domains under the same DKIM key.
const resolver = new Resolver({ timeout: 5000, tries: 2 });
const providerDomains =
  config.DELIVERY_PROVIDER === 'ses' && config.SES_REGION
    ? createSesProviderDomains(await createSesIdentityApi(config.SES_REGION), {
        configurationSet: config.SES_CONFIGURATION_SET,
        region: config.SES_REGION,
      })
    : relayProviderDomains;

const worker = await startWorker({
  connectionString: config.DATABASE_URL,
  queuePoolMax: config.WORKER_QUEUE_POOL_MAX,
  pollingIntervalSeconds: config.WORKER_POLL_INTERVAL_SECONDS,
  db: database.db,
  logger,
  mailer,
  appOrigin: new URL(config.APP_ORIGIN).origin,
  imageStore: createImageStore(config, config.APP_ORIGIN),
  exportStore: createExportStore(config),
  domains: {
    policy: config.SENDING_DOMAIN_POLICY,
    secretBox: secretBoxFromConfig(config),
    resolver,
    providerDomains,
    spfInclude: config.SENDING_SPF_INCLUDE,
    tracking: {
      target: new URL(config.APP_ORIGIN).hostname,
      resolver,
      probe: probeTrackingHost,
    },
  },
  automations: {
    concurrency: config.AUTOMATION_CONCURRENCY,
    pollSeconds: config.AUTOMATION_POLL_SECONDS,
    sendWebhook: (request) => sendWebhook(request),
  },
  webhooks: {
    concurrency: config.AUTOMATION_CONCURRENCY,
    pollSeconds: config.AUTOMATION_POLL_SECONDS,
    sendWebhook: (request) => sendWebhook(request),
  },
  delivery: {
    provider,
    renderer,
    ratePerSecond: config.DELIVERY_RATE_PER_SECOND,
    unsubscribeSecret: config.UNSUBSCRIBE_SECRET,
    settings: { batchSize: config.DELIVERY_BATCH_SIZE, concurrency: config.DELIVERY_CONCURRENCY },
    socialIconBaseUrl: socialIconBaseUrl(config),
    ...(config.DELIVERY_BOUNCE_ADDRESS && config.DELIVERY_BOUNCE_IMAP_URL
      ? {
          bounceMailbox: {
            address: config.DELIVERY_BOUNCE_ADDRESS,
            // Connection trouble outside a command: logged without the address or password.
            open: imapBounceMailbox(config.DELIVERY_BOUNCE_IMAP_URL, (err) =>
              logger.warn(
                { error: err.name, code: (err as { code?: unknown }).code },
                'bounce mailbox connection error',
              ),
            ),
          },
        }
      : {}),
  },
  billing: createBillingDeps(
    { ...config, appOrigin: new URL(config.APP_ORIGIN).origin },
    { log: recordingLog(logger, database.db, 'billing') },
  ),
  platform: {
    provider: config.DELIVERY_PROVIDER,
    diskPath: config.MONITOR_DISK_PATH,
    version: process.env.npm_package_version ?? null,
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
