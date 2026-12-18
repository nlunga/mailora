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
  platformEmail: {
    name: 'email.platform',
    options: {
      retryLimit: 5,
      retryDelay: 30,
      retryBackoff: true,
      retryDelayMax: 30 * 60,
      expireInSeconds: 2 * 60,
      deleteAfterSeconds: 7 * 24 * 3600,
    },
  },
  contactImport: {
    name: 'contacts.import',
    options: {
      // The handler resumes from the first unprocessed row, so retries are safe.
      retryLimit: 3,
      retryDelay: 30,
      retryBackoff: true,
      // A 100,000-row import takes minutes; an hour leaves room on a slow host.
      expireInSeconds: 60 * 60,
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

/**
 * Platform email jobs. Payloads carry ids only: never addresses, names or
 * tokens. The handler re-reads data and mints any token itself, so no secret
 * or personal data sits in the queue tables.
 */
export type PlatformEmailJob =
  | { kind: 'verify-email'; userId: string }
  | { kind: 'password-reset'; userId: string }
  | { kind: 'password-changed'; userId: string }
  | { kind: 'invitation'; organisationId: string; invitationId: string };

/** The only queue operation the API needs. */
export interface JobSender {
  send(name: string, data: object, options?: { singletonKey?: string }): Promise<string | null>;
}

export function enqueuePlatformEmail(
  jobs: JobSender,
  job: PlatformEmailJob,
): Promise<string | null> {
  return jobs.send(QUEUES.platformEmail.name, job);
}

/**
 * Enqueue an email after the business change has committed. A queue failure
 * must not turn a completed change into an error response, so it is logged
 * (kind only) and swallowed; every flow offers a "send again" action.
 */
export async function enqueuePlatformEmailAfterCommit(
  jobs: JobSender,
  job: PlatformEmailJob,
  log: { error: (obj: object, msg: string) => void },
): Promise<boolean> {
  try {
    await enqueuePlatformEmail(jobs, job);
    return true;
  } catch (err) {
    log.error({ err, kind: job.kind }, 'failed to enqueue platform email');
    return false;
  }
}

/** Contact import jobs carry ids only; the rows stay in the tenant's staging table. */
export interface ContactImportJob {
  organisationId: string;
  importId: string;
}

export function enqueueContactImport(jobs: JobSender, job: ContactImportJob) {
  // A double start is prevented by the import's status check under its row
  // lock, not here: the standard queue policy does not deduplicate jobs.
  return jobs.send(QUEUES.contactImport.name, job);
}
