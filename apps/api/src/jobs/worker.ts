import type { Logger } from 'pino';
import type { PgBoss } from 'pg-boss';
import type { Database } from '../db/client.js';
import { QUEUES, SESSION_CLEANUP_CRON, createQueueClient, ensureQueues } from './queue.js';
import { purgeExpiredSessions } from './session-cleanup.js';

export interface WorkerOptions {
  connectionString: string;
  queuePoolMax: number;
  pollingIntervalSeconds: number;
  db: Database;
  logger: Logger;
  /** Register recurring schedules (off in tests that drive jobs directly). */
  schedule?: boolean;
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

  await boss.work(
    QUEUES.sessionCleanup.name,
    { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: options.pollingIntervalSeconds },
    async ([job]) => {
      if (!job) return;
      const result = await purgeExpiredSessions(options.db);
      logger.info({ jobId: job.id, ...result }, 'expired sessions purged');
      return result;
    },
  );

  if (schedule) {
    await boss.schedule(QUEUES.sessionCleanup.name, SESSION_CLEANUP_CRON);
  }

  logger.info({ queues: Object.values(QUEUES).map((q) => q.name) }, 'worker started');

  return {
    boss,
    stop: async (timeoutSeconds) => {
      await boss.stop({ graceful: true, timeout: timeoutSeconds * 1000, close: true });
    },
  };
}
