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
  dataExport: {
    name: 'exports.build',
    options: {
      // Not retried: a failure is recorded on the export, and its owner can ask again.
      retryLimit: 0,
      // A million contacts take minutes; the database stops builds stuck for 2 hours.
      expireInSeconds: 60 * 60,
      deleteAfterSeconds: 7 * 24 * 3600,
    },
  },
  campaignDispatch: {
    name: 'campaigns.dispatch',
    options: {
      // Freezing recipients is one INSERT … SELECT: safe to retry (the
      // campaign's status is checked under its row lock).
      retryLimit: 3,
      retryDelay: 30,
      retryBackoff: true,
      expireInSeconds: 15 * 60,
      deleteAfterSeconds: 30 * 24 * 3600,
    },
  },
  campaignDelivery: {
    name: 'campaigns.deliver',
    options: {
      // One job per campaign at a time (singletonKey = campaign id): at most
      // one waiting and one running. Each run sends for a slice of time and
      // queues the next, so campaigns take turns.
      policy: 'stately',
      // A failed run leaves its claimed recipients to the at-most-once
      // recovery; retrying the job is safe.
      retryLimit: 5,
      retryDelay: 30,
      retryBackoff: true,
      retryDelayMax: 10 * 60,
      expireInSeconds: 15 * 60,
      deleteAfterSeconds: 7 * 24 * 3600,
    },
  },
  campaignTestEmail: {
    name: 'campaigns.test-email',
    options: {
      retryLimit: 3,
      retryDelay: 30,
      retryBackoff: true,
      expireInSeconds: 2 * 60,
      deleteAfterSeconds: 7 * 24 * 3600,
    },
  },
  analyticsRollup: {
    name: 'analytics.rollup',
    options: {
      // Scheduled every 5 minutes; one run at a time is enough.
      policy: 'singleton',
      retryLimit: 1,
      retryDelay: 60,
      expireInSeconds: 10 * 60,
      deleteAfterSeconds: 24 * 3600,
    },
  },
  storageCleanup: {
    name: 'maintenance.storage-cleanup',
    options: {
      // Deletes files of deleted images every minute (ADR-0022); one at a
      // time. The queue is in storage_deletions, so a missed run only waits.
      policy: 'singleton',
      retryLimit: 0,
      expireInSeconds: 10 * 60,
      deleteAfterSeconds: 3600,
    },
  },
  storageSweep: {
    name: 'maintenance.storage-sweep',
    options: {
      // Daily: files with no image row are queued for deletion (ADR-0022, AUD-426).
      policy: 'singleton',
      retryLimit: 0,
      expireInSeconds: 30 * 60,
      deleteAfterSeconds: 7 * 24 * 3600,
    },
  },
  bounceMailbox: {
    name: 'delivery.bounce-mailbox',
    options: {
      // Bounce reports read from the bounce mailbox (ADR-0031), every 5
      // minutes; one at a time. A report is deleted once applied, and applying
      // one twice changes nothing.
      policy: 'singleton',
      retryLimit: 0,
      expireInSeconds: 10 * 60,
      deleteAfterSeconds: 24 * 3600,
    },
  },
  reseal: {
    name: 'maintenance.reseal',
    options: {
      // Data key rotation (ADR-0034): seals stored secrets again under the
      // current key, while a previous key is configured. One at a time; a run
      // that stops early leaves the rest for the next.
      policy: 'singleton',
      retryLimit: 0,
      expireInSeconds: 10 * 60,
      deleteAfterSeconds: 7 * 24 * 3600,
    },
  },
  rssTick: {
    name: 'campaigns.rss-tick',
    options: {
      // RSS feeds due a check (ADR-0029), every 5 minutes; one at a time. Each
      // campaign is leased before its feed is read, so an expired or retried
      // tick never makes two issues.
      policy: 'singleton',
      retryLimit: 0,
      expireInSeconds: 10 * 60,
      deleteAfterSeconds: 24 * 3600,
    },
  },
  exportCleanup: {
    name: 'maintenance.export-cleanup',
    options: {
      // Hourly: expired export files deleted, old rows purged, strays swept (ADR-0025).
      policy: 'singleton',
      retryLimit: 0,
      expireInSeconds: 30 * 60,
      deleteAfterSeconds: 7 * 24 * 3600,
    },
  },
  audienceCounts: {
    name: 'maintenance.audience-counts',
    options: {
      // Folds audience count changes into the totals every minute (ADR-0021);
      // one at a time. A missed run only leaves more for the next: the
      // audience list adds unfolded changes itself.
      policy: 'singleton',
      retryLimit: 0,
      expireInSeconds: 10 * 60,
      deleteAfterSeconds: 3600,
    },
  },
  automationTick: {
    name: 'automations.tick',
    options: {
      // Runs due steps (ADR-0013). Sent every few seconds by each worker and
      // every minute by cron; one waiting and one running at a time (fixed
      // singletonKey). The state is in automation_runs, so a lost tick only
      // delays work until the next.
      policy: 'stately',
      retryLimit: 0,
      expireInSeconds: 5 * 60,
      deleteAfterSeconds: 3600,
    },
  },
  automationSweep: {
    name: 'automations.sweep',
    options: {
      // Date and campaign-activity triggers, every minute; one at a time.
      policy: 'singleton',
      retryLimit: 1,
      retryDelay: 60,
      expireInSeconds: 10 * 60,
      deleteAfterSeconds: 24 * 3600,
    },
  },
  webhookTick: {
    name: 'webhooks.tick',
    options: {
      // Sends due outbound webhook deliveries (ADR-0015). Like automation
      // ticks: nudged every few seconds, one waiting and one running; the
      // state is in webhook_deliveries, so a lost tick only delays sending.
      policy: 'stately',
      retryLimit: 0,
      expireInSeconds: 5 * 60,
      deleteAfterSeconds: 3600,
    },
  },
  domainCheck: {
    name: 'domains.check',
    options: {
      // One check per domain at a time (singletonKey = domain id). DNS
      // lookups and the provider sync are read-mostly and safe to repeat.
      policy: 'stately',
      retryLimit: 2,
      retryDelay: 60,
      expireInSeconds: 5 * 60,
      deleteAfterSeconds: 7 * 24 * 3600,
    },
  },
  domainRemove: {
    name: 'domains.remove',
    options: {
      // Removes a deleted domain's registration at the provider (SES).
      retryLimit: 5,
      retryDelay: 60,
      retryBackoff: true,
      expireInSeconds: 5 * 60,
      deleteAfterSeconds: 7 * 24 * 3600,
    },
  },
  billingEvent: {
    name: 'billing.event',
    options: {
      // One stored payment-provider webhook (ADR-0016). Processing re-reads
      // the provider's API and is idempotent, so retries are safe; a
      // provider outage is ridden out with backoff for about a day.
      retryLimit: 10,
      retryDelay: 60,
      retryBackoff: true,
      retryDelayMax: 4 * 3600,
      expireInSeconds: 5 * 60,
      deleteAfterSeconds: 7 * 24 * 3600,
    },
  },
  billingTick: {
    name: 'billing.tick',
    options: {
      // Time-based billing work (ADR-0016): cancellations and downgrades that
      // are due, ended grace periods, missed renewals, campaigns paused at
      // the monthly email limit, usage warnings and event cleanup.
      policy: 'stately',
      retryLimit: 0,
      expireInSeconds: 10 * 60,
      deleteAfterSeconds: 3600,
    },
  },
  platformMonitor: {
    name: 'platform.monitor',
    options: {
      // Resource warnings and platform clean-up (ADR-0017).
      policy: 'stately',
      retryLimit: 0,
      expireInSeconds: 2 * 60,
      deleteAfterSeconds: 3600,
    },
  },
} as const satisfies Record<string, { name: string; options: Omit<Queue, 'name'> }>;

/** Resource monitoring (ADR-0017): every 5 minutes. */
export const PLATFORM_MONITOR_CRON = '*/5 * * * *';

/** Billing (ADR-0016): every 5 minutes. */
export const BILLING_TICK_CRON = '*/5 * * * *';

export interface BillingEventJob {
  eventId: number;
}

/** Outbound webhooks (ADR-0015): a floor under the workers' nudges. */
export const WEBHOOK_TICK_CRON = '* * * * *';
export const WEBHOOK_TICK_KEY = 'webhooks';

/** Every 5 minutes (ADR-0012). */
export const ANALYTICS_ROLLUP_CRON = '*/5 * * * *';

/** Automations (ADR-0013): a tick every minute as a floor under the workers' own nudges. */
export const AUTOMATION_TICK_CRON = '* * * * *';
export const AUTOMATION_SWEEP_CRON = '* * * * *';
export const AUTOMATION_TICK_KEY = 'automations';

/** Files of deleted images removed every minute (ADR-0022). */
export const STORAGE_CLEANUP_CRON = '* * * * *';

/** Files with no image row looked for daily at 03:41 (ADR-0022). */
export const STORAGE_SWEEP_CRON = '41 3 * * *';
export const EXPORT_CLEANUP_CRON = '23 * * * *';

/** The bounce mailbox read every 5 minutes, off the RSS tick's minute (ADR-0031). */
export const BOUNCE_MAILBOX_CRON = '2-59/5 * * * *';
/** Hourly while a previous data key is configured (ADR-0034). */
export const RESEAL_CRON = '41 * * * *';

/** RSS campaigns' feeds checked every 5 minutes (ADR-0029). */
export const RSS_TICK_CRON = '*/5 * * * *';

/** Audience count changes folded every minute (ADR-0021). */
export const AUDIENCE_COUNTS_CRON = '* * * * *';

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
    const existing = await boss.getQueue(queue.name);
    if (!existing) {
      await boss.createQueue(queue.name, queue.options);
      continue;
    }
    // pg-boss cannot change a queue's policy; a mismatch would silently drop
    // the deduplication delivery relies on, so refuse to start instead.
    const { policy, ...updatable } = queue.options as Omit<Queue, 'name'>;
    if ((existing.policy ?? 'standard') !== (policy ?? 'standard')) {
      throw new Error(
        `Queue ${queue.name} has policy ${existing.policy ?? 'standard'}, expected ${policy ?? 'standard'}`,
      );
    }
    await boss.updateQueue(queue.name, updatable);
  }
}

/**
 * Platform email jobs. Payloads carry ids only: never addresses, names or
 * tokens. The handler re-reads data and mints any token itself, so no secret
 * or personal data sits in the queue tables.
 */
export type MfaChange =
  | 'enabled'
  | 'disabled'
  | 'reset-by-admin'
  | 'recovery-used'
  | 'recovery-regenerated'
  | 'throttled';

export type PlatformEmailJob =
  | { kind: 'verify-email'; userId: string }
  | { kind: 'password-reset'; userId: string }
  /** `others`: changed while signed in, so that session stays (slice 22a). */
  | { kind: 'password-changed'; userId: string; signedOut?: 'all' | 'others' }
  /** The link to confirm `users.pending_email`, minted at send time (slice 22a). */
  | { kind: 'email-change'; userId: string }
  /** To the current address when a change is requested, while it can be stopped. */
  | { kind: 'email-change-requested'; userId: string }
  /**
   * Notice to the address the account just left. The one job that carries an
   * address: once the change commits, the database no longer has it.
   */
  | {
      kind: 'email-changed';
      userId: string;
      previousEmail: string;
      /** When the change was confirmed: dates the undo link (AUD-387). */
      changedAt?: string;
    }
  /** Two-factor sign-in notices (slice 22b). */
  | { kind: 'mfa-changed'; userId: string; change: MfaChange }
  | { kind: 'invitation'; organisationId: string; invitationId: string }
  | { kind: 'form-confirmation'; organisationId: string; confirmationId: string }
  /**
   * Billing (ADR-0016): to the owners and the billing address. Without a
   * recipient the job fans out into one job per recipient, so a retry never
   * sends to someone twice.
   */
  | {
      kind: 'billing-receipt';
      organisationId: string;
      invoiceId: string;
      recipient?: BillingRecipient;
    }
  | {
      kind: 'billing-notice';
      organisationId: string;
      notice: BillingNotice;
      recipient?: BillingRecipient;
    }
  /** A background export is ready (slice B): to the person who asked for it. */
  | { kind: 'export-ready'; userId: string; organisationId: string; exportId: string }
  /**
   * Resource warnings (ADR-0017). Without `userId` it fans out to each active
   * administrator. The messages hold counts and queue names, nothing personal.
   */
  | {
      kind: 'platform-alert';
      alerts: { key: string; level: 'warning' | 'critical'; message: string }[];
      userId?: string;
    };

/** An owner by id, or the organisation's billing address: never the address itself. */
export type BillingRecipient = { userId: string } | { billingAddress: true };

export type BillingNotice =
  | 'payment_failed'
  | 'cancelled'
  | 'ended'
  | 'plan_changed'
  | 'downgrade_scheduled'
  | `usage:${'contacts' | 'monthlyEmails'}:${80 | 100}`;

/** Runs a query on the caller's connection: lets a job be enqueued inside a transaction. */
export interface QueueExecutor {
  executeSql(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

/** The only queue operation the API needs. */
export interface JobSender {
  send(
    name: string,
    data: object,
    options?: { singletonKey?: string; startAfter?: Date; db?: QueueExecutor },
  ): Promise<string | null>;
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
/** Ids only: what to export is read from the row, under its requester's context. */
export interface DataExportJob {
  organisationId: string;
  exportId: string;
  userId: string;
}

export interface ContactImportJob {
  organisationId: string;
  importId: string;
}

export function enqueueContactImport(jobs: JobSender, job: ContactImportJob) {
  // A double start is prevented by the import's status check under its row
  // lock, not here: the standard queue policy does not deduplicate jobs.
  return jobs.send(QUEUES.contactImport.name, job);
}

/**
 * Campaign jobs carry ids only. A dispatch job queues the campaign at its
 * scheduled time; it does nothing unless the campaign is still scheduled for
 * exactly `scheduledAt` (unscheduling or rescheduling leaves stale jobs inert).
 */
export interface CampaignDispatchJob {
  organisationId: string;
  campaignId: string;
  scheduledAt: string;
}

export type { CampaignDeliveryJob } from './delivery.js';

export interface CampaignTestEmailJob {
  organisationId: string;
  testSendId: string;
}

/** Check a sending domain's DNS records (and register it with the provider). Ids only. */
export interface DomainCheckJob {
  organisationId: string;
  domainId: string;
}

/**
 * Remove a deleted domain's provider registration. The row is gone, so the
 * job carries the domain name and selector (public DNS facts, not personal data).
 */
export interface DomainRemoveJob {
  domain: string;
  selector: string;
  /** A rotation's next and previous selectors (ADR-0035); absent in older jobs. */
  otherSelectors?: string[];
}
