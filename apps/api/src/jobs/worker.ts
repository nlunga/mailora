import type { Logger } from 'pino';
import { handleReseal, resealReport, scheduleReseal } from './reseal.js';
import { databaseOutboundLimit } from '../lib/rate-store.js';
import type { PgBoss } from 'pg-boss';
import type { Database } from '../db/client.js';
import type { Mailer } from '../mail/mailer.js';
import type { DeliveryProvider } from '../delivery/providers.js';
import {
  createRateLimiter,
  handleCampaignDelivery,
  type DeliverySettings,
  type Renderer,
} from './delivery.js';
import { handlePlatformEmail } from './platform-email.js';
import { handleDomainCheck, handleDomainRemove } from './domains.js';
import { handleAnalyticsRollup } from './analytics.js';
import { handleAutomationSweep, handleAutomationTick, type AutomationDeps } from './automations.js';
import { handleWebhookTick, type WebhookDeliveryDeps } from './webhooks.js';
import type { WebhookRequest, WebhookResult } from '../modules/automations/webhook.js';
import type { TxtResolver } from '../delivery/dns-check.js';
import type { TrackingHostDeps } from '../delivery/tracking-host.js';
import type { ProviderDomains } from '../delivery/provider-domains.js';
import type { SecretBox } from '../lib/secret-box.js';
import type { DomainPolicy } from '../modules/campaigns/check.js';
import { transactionExecutor } from './tx-executor.js';
import {
  QUEUES,
  ANALYTICS_ROLLUP_CRON,
  BILLING_TICK_CRON,
  AUTOMATION_SWEEP_CRON,
  AUTOMATION_TICK_CRON,
  AUTOMATION_TICK_KEY,
  WEBHOOK_TICK_CRON,
  WEBHOOK_TICK_KEY,
  SESSION_CLEANUP_CRON,
  AUDIENCE_COUNTS_CRON,
  RSS_TICK_CRON,
  BOUNCE_MAILBOX_CRON,
  RESEAL_CRON,
  STORAGE_CLEANUP_CRON,
  STORAGE_SWEEP_CRON,
  EXPORT_CLEANUP_CRON,
  PLATFORM_MONITOR_CRON,
  createQueueClient,
  ensureQueues,
  type CampaignDeliveryJob,
  type DomainCheckJob,
  type DomainRemoveJob,
  type CampaignDispatchJob,
  type CampaignTestEmailJob,
  type ContactImportJob,
  type PlatformEmailJob,
  type BillingEventJob,
  type JobSender,
  type DataExportJob,
} from './queue.js';
import { handleRssTick, protectedFeedFetch } from './rss.js';
import { handleBounceMailboxPoll, type BounceMailbox } from './bounce-mailbox.js';
import { foldAudienceCounts } from './audience-counts.js';
import { cleanUpStorage, sweepOrphanFiles } from './storage-cleanup.js';
import type { ImageStore } from '../lib/storage/index.js';
import { handleBillingTick } from './billing.js';
import { errorCode, recordPlatformError } from '../lib/platform-errors.js';
import {
  clearHeartbeat,
  handlePlatformMonitor,
  newHeartbeatInfo,
  writeHeartbeat,
  HEARTBEAT_SECONDS,
  type HeartbeatInfo,
} from './platform.js';
import { processBillingEvent, type BillingDeps } from '../modules/billing/service.js';
import { handleCampaignDispatch, handleCampaignTestEmail } from './campaigns.js';
import { processContactImport } from '../modules/imports/process.js';
import { buildExport, expireExports } from '../modules/exports/service.js';
import type { ExportStore } from '../lib/storage/exports.js';
import {
  campaignsInDelivery,
  campaignsWithDeliveryJob,
  sendingDomainsDue,
  failStalledCampaigns,
  failStalledImports,
  purgeOldCampaignTestSends,
  purgeOldFormConfirmations,
  purgeIntegrationLogs,
  purgeOldAutomationSteps,
  purgeExpiredImportRows,
  purgeFinishedInvitations,
  purgeRateLimitWindows,
  purgeExpiredSessions,
  purgeStaleUserTokens,
} from './session-cleanup.js';

export interface WorkerOptions {
  connectionString: string;
  queuePoolMax: number;
  pollingIntervalSeconds: number;
  db: Database;
  logger: Logger;
  mailer: Mailer;
  /** Public origin of the web app, for links in emails. */
  appOrigin: string;
  /** Register recurring schedules (off in tests that drive jobs directly). */
  schedule?: boolean;
  /** Sending domains (ADR-0011): checks, keys and the policy campaigns follow. */
  domains: {
    policy: DomainPolicy;
    secretBox: SecretBox;
    resolver: TxtResolver;
    providerDomains: ProviderDomains;
    spfInclude?: string;
    tracking?: TrackingHostDeps;
  };
  /** Automations (ADR-0013). Tests that drive them directly leave it out. */
  automations?: {
    concurrency: number;
    pollSeconds: number;
    sendWebhook: (request: WebhookRequest) => Promise<WebhookResult>;
  };
  /** Outbound webhooks (ADR-0015). Tests that drive them directly leave it out. */
  webhooks?: {
    concurrency: number;
    pollSeconds: number;
    sendWebhook: (request: WebhookRequest) => Promise<WebhookResult>;
  };
  /** Billing (ADR-0016). Tests that drive it directly leave it out. */
  billing?: BillingDeps;
  /** Heartbeat and resource warnings (ADR-0017). Tests that drive them directly leave it out. */
  platform?: { provider: string; diskPath: string; version: string | null };
  /** Image storage (ADR-0022), for deleting files of deleted images. Tests may leave it out. */
  imageStore?: ImageStore;
  /** Background exports (ADR-0025): builds files and deletes expired ones. Tests may leave it out. */
  exportStore?: ExportStore;
  /** Campaign delivery (ADR-0010). Tests that do not deliver leave it out. */
  delivery?: {
    provider: DeliveryProvider;
    renderer: Renderer;
    ratePerSecond: number;
    unsubscribeSecret: string;
    settings?: Partial<DeliverySettings>;
    socialIconBaseUrl?: string;
    /** Bounces through an SMTP relay (ADR-0031). */
    bounceMailbox?: { address: string; open: () => Promise<BounceMailbox> };
  };
}

export interface WorkerHandle {
  boss: PgBoss;
  stop: (timeoutSeconds: number) => Promise<void>;
}

/**
 * Start consuming Mailora's queues. Each handler runs with bounded concurrency
 * so the worker stays within its memory budget (docs/PERFORMANCE_STRATEGY.md).
 * Handlers must be idempotent: pg-boss retries failed or expired jobs.
 */
export async function startWorker(options: WorkerOptions): Promise<WorkerHandle> {
  const { logger } = options;
  const schedule = options.schedule ?? true;
  const boss = createQueueClient({
    connectionString: options.connectionString,
    max: options.queuePoolMax,
    instanceName: 'worker',
    schedule,
    supervise: true,
  });
  boss.on('error', (err) => logger.error({ err }, 'job queue error'));

  await boss.start();
  await ensureQueues(boss);

  /** One waiting delivery job per campaign (the queue's `stately` policy drops duplicates). */
  const enqueueDelivery = async (job: CampaignDeliveryJob, startAfter?: Date) => {
    await boss.send(QUEUES.campaignDelivery.name, job, {
      singletonKey: job.campaignId,
      ...(startAfter ? { startAfter } : {}),
    });
  };

  if (options.billing) await registerBilling(boss, options, options.billing, schedule);

  await boss.work(
    QUEUES.sessionCleanup.name,
    { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: options.pollingIntervalSeconds },
    async ([job]) => {
      if (!job) return;
      const sessions = await purgeExpiredSessions(options.db);
      const tokens = await purgeStaleUserTokens(options.db);
      const invitations = await purgeFinishedInvitations(options.db);
      const rateWindows = await purgeRateLimitWindows(options.db);
      const stalledImports = await failStalledImports(options.db);
      const importRows = await purgeExpiredImportRows(options.db);
      const testSends = await purgeOldCampaignTestSends(options.db);
      const formConfirmations = await purgeOldFormConfirmations(options.db);
      const integrationLogs = await purgeIntegrationLogs(options.db);
      const stalledCampaigns = await failStalledCampaigns(options.db);
      // A lost delivery job must not strand a campaign: give each campaign
      // waiting for or in delivery a job if it has none. One that has a job
      // (perhaps delayed by a back-off) keeps it: a new one would take its
      // place and lose the back-off.
      const inDelivery = await campaignsInDelivery(options.db);
      const live = await campaignsWithDeliveryJob(
        options.db,
        inDelivery.map((c) => c.campaignId),
      );
      const lost = inDelivery.filter((c) => !live.has(c.campaignId));
      for (const c of lost) {
        await enqueueDelivery({ organisationId: c.organisationId, campaignId: c.campaignId });
      }
      // Sending domains due a DNS check (new ones hourly, the rest twice a day).
      const dueDomains = await sendingDomainsDue(options.db);
      for (const d of dueDomains) {
        const data: DomainCheckJob = { organisationId: d.organisationId, domainId: d.domainId };
        await boss.send(QUEUES.domainCheck.name, data, { singletonKey: d.domainId });
      }
      // Last, and on its own: the heaviest purge must never cost the recovery
      // steps above their hourly turn (AUD-202 review).
      let automationSteps: number | 'failed' = 0;
      try {
        automationSteps = await purgeOldAutomationSteps(options.db);
      } catch (err) {
        automationSteps = 'failed';
        logger.error({ jobId: job.id, err }, 'automation step retention failed');
      }
      logger.info(
        {
          jobId: job.id,
          sessions,
          tokens,
          invitations,
          rateWindows,
          stalledImports,
          importRows,
          testSends,
          formConfirmations,
          integrationLogs,
          automationSteps,
          stalledCampaigns,
          inDelivery: inDelivery.length,
          deliveryJobsRestored: lost.length,
          domainChecks: dueDomains.length,
        },
        'expired sessions, tokens, import rows and test sends purged',
      );
      return { sessions, tokens, stalledImports, importRows, testSends };
    },
  );

  await boss.work<PlatformEmailJob>(
    QUEUES.platformEmail.name,
    { localConcurrency: 2, batchSize: 1, pollingIntervalSeconds: options.pollingIntervalSeconds },
    async ([job]) => {
      if (!job) return;
      const outcome = await handlePlatformEmail(
        {
          db: options.db,
          mailer: options.mailer,
          appOrigin: options.appOrigin,
          jobs: boss as unknown as JobSender,
        },
        job.data,
      );
      // Log the kind and outcome only: never addresses or links.
      logger.info({ jobId: job.id, kind: job.data.kind, ...outcome }, 'platform email processed');
      return outcome;
    },
  );

  // One import at a time per worker: each batch is a sizeable transaction,
  // and the 2 GB target host has little headroom (docs/PERFORMANCE_STRATEGY.md).
  await boss.work<ContactImportJob>(
    QUEUES.contactImport.name,
    { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: options.pollingIntervalSeconds },
    async ([job]) => {
      if (!job) return;
      const started = Date.now();
      const outcome = await processContactImport(options.db, job.data);
      // Ids and counts only: never row contents.
      logger.info(
        { jobId: job.id, importId: job.data.importId, ms: Date.now() - started, ...outcome },
        'contact import processed',
      );
      return outcome;
    },
  );

  // One dispatch at a time: freezing recipients is a sizeable write.
  await boss.work<CampaignDispatchJob>(
    QUEUES.campaignDispatch.name,
    { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: options.pollingIntervalSeconds },
    async ([job]) => {
      if (!job) return;
      const started = Date.now();
      const outcome = await handleCampaignDispatch(
        options.db,
        job.data,
        async (tx, delivery) => {
          await boss.send(QUEUES.campaignDelivery.name, delivery, {
            singletonKey: delivery.campaignId,
            db: transactionExecutor(tx),
          });
        },
        { domainPolicy: options.domains.policy },
      );
      logger.info(
        { jobId: job.id, campaignId: job.data.campaignId, ms: Date.now() - started, ...outcome },
        'campaign dispatch processed',
      );
      return outcome;
    },
  );

  await boss.work<CampaignTestEmailJob>(
    QUEUES.campaignTestEmail.name,
    { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: options.pollingIntervalSeconds },
    async ([job]) => {
      if (!job) return;
      const outcome = await handleCampaignTestEmail(
        {
          db: options.db,
          mailer: options.mailer,
          appOrigin: options.appOrigin,
          // The error's kind only: SMTP replies can quote the address.
          onSendError: (err) =>
            logger.warn(
              { jobId: job.id, error: err instanceof Error ? err.name : 'unknown' },
              'campaign test email not sent',
            ),
        },
        job.data,
      );
      // Counts only: never addresses.
      logger.info({ jobId: job.id, ...outcome }, 'campaign test email processed');
      return outcome;
    },
  );

  // One campaign run at a time per worker: the rate limit is shared, and a
  // run hands over to the next campaign's job after its time slice.
  const delivery = options.delivery;
  // Aborted at shutdown: a run stops taking recipients and puts the rest back.
  const stopping = new AbortController();
  if (delivery) {
    const limiter = createRateLimiter(delivery.ratePerSecond);
    await boss.work<CampaignDeliveryJob>(
      QUEUES.campaignDelivery.name,
      { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: options.pollingIntervalSeconds },
      async ([job]) => {
        if (!job) return;
        const started = Date.now();
        const outcome = await handleCampaignDelivery(
          {
            db: options.db,
            provider: delivery.provider,
            renderer: delivery.renderer,
            limiter,
            appOrigin: options.appOrigin,
            unsubscribeSecret: delivery.unsubscribeSecret,
            socialIconBaseUrl: delivery.socialIconBaseUrl,
            settings: delivery.settings,
            enqueue: enqueueDelivery,
            signal: stopping.signal,
            domainPolicy: options.domains.policy,
            secretBox: options.domains.secretBox,
            bounceAddress: delivery.bounceMailbox?.address,
          },
          job.data,
        );
        if (outcome.status === 'continuing' && outcome.throttled) {
          logger.warn(
            { campaignId: job.data.campaignId, ratePerSecond: delivery.ratePerSecond },
            'email provider is throttling: DELIVERY_RATE_PER_SECOND may be above its sending rate',
          );
        }
        // Ids, counts and codes only: never addresses.
        logger.info(
          { jobId: job.id, campaignId: job.data.campaignId, ms: Date.now() - started, ...outcome },
          'campaign delivery run',
        );
        return outcome;
      },
    );
  }

  const domainDeps = { db: options.db, ...options.domains };
  await boss.work<DomainCheckJob>(
    QUEUES.domainCheck.name,
    { localConcurrency: 2, batchSize: 1, pollingIntervalSeconds: options.pollingIntervalSeconds },
    async ([job]) => {
      if (!job) return;
      const outcome = await handleDomainCheck(domainDeps, job.data);
      // Statuses only: never DNS record contents.
      logger.info(
        { jobId: job.id, domainId: job.data.domainId, ...outcome },
        'sending domain checked',
      );
      return outcome;
    },
  );
  await boss.work<DomainRemoveJob>(
    QUEUES.domainRemove.name,
    { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: options.pollingIntervalSeconds },
    async ([job]) => {
      if (!job) return;
      await handleDomainRemove(domainDeps, job.data);
      logger.info({ jobId: job.id }, 'sending domain removed from the provider');
    },
  );

  await boss.work(
    QUEUES.analyticsRollup.name,
    { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: options.pollingIntervalSeconds },
    async ([job]) => {
      if (!job) return;
      const outcome = await handleAnalyticsRollup(options.db);
      if (outcome.campaigns > 0) logger.info({ jobId: job.id, ...outcome }, 'analytics rolled up');
      return outcome;
    },
  );

  await boss.work(
    QUEUES.audienceCounts.name,
    { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: options.pollingIntervalSeconds },
    async ([job]) => {
      if (!job) return;
      const outcome = await foldAudienceCounts(options.db);
      if (outcome.truncated) logger.warn({ jobId: job.id, ...outcome }, 'audience counts backlog');
      return outcome;
    },
  );

  const imageStore = options.imageStore;
  if (imageStore) {
    await boss.work(
      QUEUES.storageCleanup.name,
      { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: options.pollingIntervalSeconds },
      async ([job]) => {
        if (!job) return;
        const outcome = await cleanUpStorage(options.db, imageStore);
        if (outcome.failed > 0) {
          logger.warn({ jobId: job.id, ...outcome }, 'some image files could not be deleted');
        }
        return outcome;
      },
    );
    await boss.work(
      QUEUES.storageSweep.name,
      { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: options.pollingIntervalSeconds },
      async ([job]) => {
        if (!job) return;
        const outcome = await sweepOrphanFiles(options.db, imageStore);
        if (outcome.queued > 0) {
          logger.warn(
            { jobId: job.id, ...outcome },
            'image files without a row queued for deletion',
          );
        }
        return outcome;
      },
    );
  }

  const exportStore = options.exportStore;
  if (exportStore) {
    // One export at a time: each holds a short transaction per page, and the
    // 2 GB target host has little headroom (docs/PERFORMANCE_STRATEGY.md).
    await boss.work<DataExportJob>(
      QUEUES.dataExport.name,
      { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: options.pollingIntervalSeconds },
      async ([job]) => {
        if (!job) return;
        const started = Date.now();
        const outcome = await buildExport(
          {
            db: options.db,
            store: exportStore,
            jobs: boss as unknown as JobSender,
            // Aborted at the job's expiry or on shutdown: the build stops at the next page.
            signal: job.signal,
          },
          job.data,
        );
        // Ids and counts only: never what was exported.
        logger.info(
          { jobId: job.id, exportId: job.data.exportId, ms: Date.now() - started, ...outcome },
          'export built',
        );
        return outcome;
      },
    );
    await boss.work(
      QUEUES.exportCleanup.name,
      { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: options.pollingIntervalSeconds },
      async ([job]) => {
        if (!job) return;
        const outcome = await expireExports(options.db, exportStore);
        logger.info({ jobId: job.id, ...outcome }, 'exports expired');
        return outcome;
      },
    );
  }

  // Data key rotation (ADR-0034): stored secrets sealed again under the current key.
  const secretBox = options.domains.secretBox;
  await boss.work(
    QUEUES.reseal.name,
    { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: options.pollingIntervalSeconds },
    async ([job]) => {
      if (!job || !secretBox.hasPreviousKeys) return;
      const outcome = await handleReseal({ db: options.db, secretBox, signal: stopping.signal });
      const report = resealReport(outcome);
      logger[report.level]({ jobId: job.id, ...report.fields }, report.message);
      return { ...outcome, unreadable: outcome.unreadable.length };
    },
  );

  // The bounce mailbox (ADR-0031): bounce reports from an SMTP relay's recipients.
  const bounceMailbox = options.delivery?.bounceMailbox;
  const unsubscribeSecret = options.delivery?.unsubscribeSecret;
  await boss.work(
    QUEUES.bounceMailbox.name,
    { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: options.pollingIntervalSeconds },
    async ([job]) => {
      if (!job || !bounceMailbox || !unsubscribeSecret) return;
      try {
        const outcome = await handleBounceMailboxPoll({
          db: options.db,
          open: bounceMailbox.open,
          address: bounceMailbox.address,
          secret: unsubscribeSecret,
          signal: stopping.signal,
        });
        if (outcome.read > 0) logger.info({ jobId: job.id, ...outcome }, 'bounce mailbox read');
        return outcome;
      } catch (err) {
        // Connection or sign-in trouble: logged (never the address or password), tried again at the next poll.
        logger.error(
          {
            jobId: job.id,
            error: err instanceof Error ? err.name : 'unknown',
            code: (err as { code?: unknown })?.code,
          },
          'bounce mailbox could not be read',
        );
        return { error: true };
      }
    },
  );

  // RSS campaigns (ADR-0029): new posts become issues, sent through dispatch.
  await boss.work(
    QUEUES.rssTick.name,
    { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: options.pollingIntervalSeconds },
    async ([job]) => {
      if (!job) return;
      const outcome = await handleRssTick({
        db: options.db,
        fetchFeed: protectedFeedFetch(),
        enqueueDispatch: async (tx, dispatch) => {
          await boss.send(QUEUES.campaignDispatch.name, dispatch, {
            startAfter: new Date(dispatch.scheduledAt),
            db: transactionExecutor(tx),
          });
        },
        onError: (err, context) =>
          logger.error(
            {
              campaignId: context.campaignId,
              error: err instanceof Error ? err.name : 'unknown',
              err,
            },
            'rss check failed',
          ),
      });
      if (outcome.checked > 0) logger.info({ jobId: job.id, ...outcome }, 'rss feeds checked');
      return outcome;
    },
  );

  const automationTimer = options.automations
    ? await startAutomations(boss, options, options.automations, schedule)
    : null;

  const webhookTimer = options.webhooks
    ? await startWebhooks(boss, options, options.webhooks, schedule)
    : null;

  const heartbeat = options.platform
    ? await startPlatform(boss, options, options.platform, schedule)
    : null;

  if (schedule) {
    await boss.schedule(QUEUES.analyticsRollup.name, ANALYTICS_ROLLUP_CRON);
    await boss.schedule(QUEUES.sessionCleanup.name, SESSION_CLEANUP_CRON);
    await boss.schedule(QUEUES.audienceCounts.name, AUDIENCE_COUNTS_CRON);
    await boss.schedule(QUEUES.rssTick.name, RSS_TICK_CRON);
    if (bounceMailbox) await boss.schedule(QUEUES.bounceMailbox.name, BOUNCE_MAILBOX_CRON);
    else await boss.unschedule(QUEUES.bounceMailbox.name);
    await scheduleReseal(boss, secretBox, QUEUES.reseal.name, RESEAL_CRON);
    if (imageStore) {
      await boss.schedule(QUEUES.storageCleanup.name, STORAGE_CLEANUP_CRON);
      await boss.schedule(QUEUES.storageSweep.name, STORAGE_SWEEP_CRON);
    }
    if (exportStore) await boss.schedule(QUEUES.exportCleanup.name, EXPORT_CLEANUP_CRON);
  }

  logger.info({ queues: Object.values(QUEUES).map((q) => q.name) }, 'worker started');

  return {
    boss,
    stop: async (timeoutSeconds) => {
      stopping.abort();
      if (automationTimer) clearInterval(automationTimer);
      if (webhookTimer) clearInterval(webhookTimer);
      if (heartbeat) clearInterval(heartbeat.timer);
      await boss.stop({ graceful: true, timeout: timeoutSeconds * 1000, close: true });
      if (heartbeat) await clearHeartbeat(options.db, heartbeat.info).catch(() => {});
    },
  };
}

/** The heartbeat every 30 seconds and the resource monitor every 5 minutes (ADR-0017). */
async function startPlatform(
  boss: PgBoss,
  options: WorkerOptions,
  settings: NonNullable<WorkerOptions['platform']>,
  schedule: boolean,
): Promise<{ timer: NodeJS.Timeout; info: HeartbeatInfo }> {
  const { logger } = options;
  const info = newHeartbeatInfo(settings.version);
  const beat = () =>
    writeHeartbeat(options.db, info).catch((err) => logger.warn({ err }, 'heartbeat failed'));
  await beat();
  const timer = setInterval(() => void beat(), HEARTBEAT_SECONDS * 1000);
  timer.unref();
  await boss.work(
    QUEUES.platformMonitor.name,
    { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: options.pollingIntervalSeconds },
    async ([job]) => {
      if (!job) return;
      const outcome = await handlePlatformMonitor({
        db: options.db,
        jobs: boss as unknown as JobSender,
        provider: settings.provider,
        diskPath: settings.diskPath,
      });
      if (outcome.warnings > 0) logger.warn({ jobId: job.id, ...outcome }, 'resource warnings');
      return outcome;
    },
  );
  if (schedule) await boss.schedule(QUEUES.platformMonitor.name, PLATFORM_MONITOR_CRON);
  return { timer, info };
}

/** Automation queues (ADR-0013): ticks run due steps, the sweep finds date and activity triggers. */
async function startAutomations(
  boss: PgBoss,
  options: WorkerOptions,
  settings: NonNullable<WorkerOptions['automations']>,
  schedule: boolean,
): Promise<NodeJS.Timeout> {
  const { logger } = options;
  const deps: AutomationDeps = {
    db: options.db,
    secretBox: options.domains.secretBox,
    concurrency: settings.concurrency,
    sendWebhook: settings.sendWebhook,
    outboundLimit: databaseOutboundLimit(options.db),
    enqueueDelivery: async (tx, job) => {
      await boss.send(QUEUES.campaignDelivery.name, job, {
        singletonKey: job.campaignId,
        db: transactionExecutor(tx),
      });
    },
    // Ids and error kinds only: never addresses or webhook replies.
    onError: (err, context) =>
      logger.error(
        { runId: context.runId, error: err instanceof Error ? err.name : 'unknown', err },
        'automation step failed',
      ),
  };
  await boss.work(
    QUEUES.automationTick.name,
    { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: options.pollingIntervalSeconds },
    async ([job]) => {
      if (!job) return;
      const outcome = await handleAutomationTick(deps);
      if (outcome.runs > 0 || outcome.errors > 0) {
        logger.info({ jobId: job.id, ...outcome }, 'automation steps processed');
      }
      return outcome;
    },
  );
  await boss.work(
    QUEUES.automationSweep.name,
    { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: options.pollingIntervalSeconds },
    async ([job]) => {
      if (!job) return;
      const outcome = await handleAutomationSweep(options.db, (err, context) =>
        logger.error(
          {
            automationId: context.automationId,
            error: err instanceof Error ? err.name : 'unknown',
            err,
          },
          'automation sweep failed',
        ),
      );
      if (outcome.started > 0 || outcome.errors > 0)
        logger.info({ jobId: job.id, ...outcome }, 'automation triggers swept');
      return outcome;
    },
  );
  if (schedule) {
    await boss.schedule(
      QUEUES.automationTick.name,
      AUTOMATION_TICK_CRON,
      {},
      {
        singletonKey: AUTOMATION_TICK_KEY,
      },
    );
    await boss.schedule(QUEUES.automationSweep.name, AUTOMATION_SWEEP_CRON);
  }
  // Nudge more often than cron allows; the queue keeps one waiting tick.
  const nudge = () =>
    boss
      .send(QUEUES.automationTick.name, {}, { singletonKey: AUTOMATION_TICK_KEY })
      .catch((err: unknown) => logger.warn({ err }, 'automation tick not queued'));
  return setInterval(nudge, settings.pollSeconds * 1000);
}

/** Outbound webhook deliveries (ADR-0015). */
async function startWebhooks(
  boss: PgBoss,
  options: WorkerOptions,
  settings: NonNullable<WorkerOptions['webhooks']>,
  schedule: boolean,
): Promise<NodeJS.Timeout> {
  const { logger } = options;
  const deps: WebhookDeliveryDeps = {
    db: options.db,
    secretBox: options.domains.secretBox,
    concurrency: settings.concurrency,
    sendWebhook: settings.sendWebhook,
    outboundLimit: databaseOutboundLimit(options.db),
    // Ids and error kinds only: never payloads or replies.
    onError: (err, context) =>
      logger.error(
        { deliveryId: context.deliveryId, error: err instanceof Error ? err.name : 'unknown', err },
        'webhook delivery failed',
      ),
  };
  await boss.work(
    QUEUES.webhookTick.name,
    { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: options.pollingIntervalSeconds },
    async ([job]) => {
      if (!job) return;
      const outcome = await handleWebhookTick(deps);
      if (outcome.succeeded + outcome.retrying + outcome.failed + outcome.errors > 0) {
        logger.info({ jobId: job.id, ...outcome }, 'webhooks delivered');
      }
      return outcome;
    },
  );
  if (schedule) {
    await boss.schedule(
      QUEUES.webhookTick.name,
      WEBHOOK_TICK_CRON,
      {},
      { singletonKey: WEBHOOK_TICK_KEY },
    );
  }
  const nudge = () =>
    boss
      .send(QUEUES.webhookTick.name, {}, { singletonKey: WEBHOOK_TICK_KEY })
      .catch((err: unknown) => logger.warn({ err }, 'webhook tick not queued'));
  return setInterval(nudge, settings.pollSeconds * 1000);
}

async function registerBilling(
  boss: PgBoss,
  options: WorkerOptions,
  billing: BillingDeps,
  schedule: boolean,
): Promise<void> {
  const { logger } = options;
  const deps = { ...billing, jobs: boss as unknown as JobSender };
  await boss.work<BillingEventJob>(
    QUEUES.billingEvent.name,
    {
      localConcurrency: 2,
      batchSize: 1,
      pollingIntervalSeconds: options.pollingIntervalSeconds,
    },
    async ([job]) => {
      if (!job) return;
      let outcome: Awaited<ReturnType<typeof processBillingEvent>>;
      try {
        outcome = await processBillingEvent(deps, options.db, job.data.eventId);
      } catch (err) {
        // The last try: nothing retries it after this, so someone must look.
        if (job.retryCount >= QUEUES.billingEvent.options.retryLimit) {
          logger.error({ err, eventId: job.data.eventId }, 'billing event failed for good');
          await recordPlatformError(options.db, {
            source: 'billing',
            code: errorCode(err),
            message: 'billing event failed for good',
          });
        }
        throw err;
      }
      logger.info(
        { jobId: job.id, eventId: job.data.eventId, ...outcome },
        'billing event processed',
      );
      return outcome;
    },
  );
  await boss.work(
    QUEUES.billingTick.name,
    { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: options.pollingIntervalSeconds },
    async ([job]) => {
      if (!job) return;
      const outcome = await handleBillingTick(deps, options.db);
      if (Object.values(outcome).some((n) => n > 0)) {
        logger.info({ jobId: job.id, ...outcome }, 'billing tick');
      }
      return outcome;
    },
  );
  if (schedule) await boss.schedule(QUEUES.billingTick.name, BILLING_TICK_CRON);
}
