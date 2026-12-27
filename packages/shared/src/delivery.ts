/**
 * Campaign delivery (ADR-0010): the state of each frozen recipient, which
 * campaign actions apply in which status, and the delivery log query.
 */
import { z } from 'zod';
import type { CampaignStatus } from './campaigns.js';

/**
 * - `pending`: waiting to be sent (or to be retried after a temporary error).
 * - `sending`: claimed by the worker. If the worker stops before it records
 *   the outcome, the recipient becomes `failed` (`unknown_outcome`), never
 *   sent a second time.
 * - `sent`: accepted by the email provider.
 * - `failed`: not sent, or the outcome is unknown (see `failure`).
 * - `skipped`: no longer allowed to receive it when its turn came
 *   (unsubscribed, bounced, suppressed or deleted since the campaign was queued).
 */
export const RECIPIENT_STATUSES = [
  'pending',
  'held',
  'sending',
  'sent',
  'failed',
  'skipped',
] as const;
export type RecipientStatus = (typeof RECIPIENT_STATUSES)[number];

export const RECIPIENT_STATUS_LABELS: Record<RecipientStatus, string> = {
  pending: 'Waiting',
  held: 'Waiting for the test',
  sending: 'Sending',
  sent: 'Sent',
  failed: 'Not sent',
  skipped: 'Skipped',
};

/** Why a recipient was not sent. Codes only: never provider text, which can quote addresses. */
export const RECIPIENT_FAILURES = [
  'rejected',
  'refused_by_provider',
  'gave_up',
  'unknown_outcome',
  'unsubscribed',
  'not_active',
  'suppressed',
  'contact_deleted',
] as const;
export type RecipientFailure = (typeof RECIPIENT_FAILURES)[number];

export const RECIPIENT_FAILURE_LABELS: Record<RecipientFailure, string> = {
  rejected: 'The receiving server rejected the address',
  refused_by_provider: 'The email provider refused this message',
  gave_up: 'Temporary errors on every attempt',
  unknown_outcome: 'Outcome unknown (interrupted mid-send); not retried to avoid a duplicate',
  unsubscribed: 'Unsubscribed before it was sent',
  not_active: 'Bounced or suppressed before it was sent',
  suppressed: 'On the suppression list',
  contact_deleted: 'Contact deleted before it was sent',
};

export const DELIVERY_LIMITS = {
  /**
   * Attempts per recipient for temporary errors (the first send included).
   * Throttling and outages do not count; retries span about 2.5 hours, so a
   * provider wobble does not use them up.
   */
  maxAttempts: 4,
  /** Delay before each retry, in seconds: 5 minutes, 30 minutes, 2 hours. */
  retryDelaysSeconds: [300, 1800, 7200] as readonly number[],
  logPageSize: 50,
} as const;

/** Campaign actions during delivery. */
export const isCampaignPausable = (status: CampaignStatus) =>
  status === 'queued' || status === 'sending';
export const isCampaignResumable = (status: CampaignStatus) => status === 'paused';
export const isCampaignCancellable = (status: CampaignStatus) =>
  status === 'scheduled' || status === 'queued' || status === 'sending' || status === 'paused';

/** The delivery log: one page of recipients, optionally of one status. */
export const recipientLogQuerySchema = z.object({
  status: z.enum([...RECIPIENT_STATUSES, 'bounced', 'complained', 'unsubscribed']).optional(),
  /** The last row's id from the previous page. */
  after: z.coerce.number().int().min(0).optional(),
});
export type RecipientLogQuery = z.input<typeof recipientLogQuerySchema>;
