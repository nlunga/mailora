import { PgBoss } from 'pg-boss';
import type { Queue } from 'pg-boss';

export const PGBOSS_SCHEMA = 'pgboss';

/** Every queue Mailora uses, with its retry and retention policy. */
export const QUEUES = {
  sessionCleanup: {
    name: 'maintenance.session-cleanup',
    options: {
      retryLimit: 3,
      retryDelay: 60,
      retryBackoff: true,
      expireInSeconds: 10 * 60,
      // Only the latest few results are interesting for a maintenance task.
      deleteAfterSeconds: 7 * 24 * 3600,
    },
  },
} as const satisfies Record<string, { name: string; options: Omit<Queue, 'name'> }>;

/** Hourly, at a minute chosen to avoid the top-of-hour cron rush. */
export const SESSION_CLEANUP_CRON = '17 * * * *';

/**
 * A pg-boss instance for the restricted application role. The schema is
 * installed and upgraded by migrations (ADR-0002), so pg-boss must never try
 * DDL itself: migrate, createSchema and reindex are off.
 */
export function createQueueClient(options: {
  connectionString: string;
  max: number;
  instanceName: string;
  schedule: boolean;
  supervise: boolean;
}): PgBoss {
  return new PgBoss({
    connectionString: options.connectionString,
    schema: PGBOSS_SCHEMA,
    max: options.max,
    application_name: `mailora-${options.instanceName}`,
    instanceName: options.instanceName,
    migrate: false,
    createSchema: false,
    reindex: false,
    supervise: options.supervise,
    schedule: options.schedule,
    openTelemetry: { enabled: false },
  });
}

/** Create any missing queues. Idempotent; safe on every worker start. */
export async function ensureQueues(boss: PgBoss): Promise<void> {
  for (const queue of Object.values(QUEUES)) {
    if (!(await boss.getQueue(queue.name))) {
      await boss.createQueue(queue.name, queue.options);
    } else {
      await boss.updateQueue(queue.name, queue.options);
    }
  }
}
