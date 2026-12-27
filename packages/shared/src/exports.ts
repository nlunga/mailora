import { z } from 'zod';
import { auditFiltersSchema } from './audit.js';
import { contactListQuerySchema } from './schemas/contacts.js';

/**
 * Background exports (slice B, ADR-0025): a CSV built by the worker, kept
 * privately for a few days, downloaded only by the person who asked for it.
 */
export const EXPORT_LIMITS = {
  /** Days a finished file can be downloaded. */
  keepDays: 7,
  /** Exports one person may have waiting or being built at once. */
  maxUnfinishedPerUser: 3,
  /** Exports one person may keep at once (waiting, being built or ready). */
  maxKeptPerUser: 10,
  /** Largest file, in megabytes: past it the export fails, asking for filters. */
  maxMegabytes: 512,
  /** Days a finished, failed or expired export stays in the list. */
  listDays: 30,
} as const;

export const EXPORT_KINDS = ['contacts', 'campaign_activity', 'audit'] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

export const EXPORT_KIND_LABELS: Record<ExportKind, string> = {
  contacts: 'Contacts',
  campaign_activity: 'Campaign recipient activity',
  audit: 'Audit log',
};

export const EXPORT_STATUSES = ['queued', 'running', 'ready', 'failed', 'expired'] as const;
export type ExportStatus = (typeof EXPORT_STATUSES)[number];

/** The contact list's filters (as the list and its direct export take them). */
export const contactExportFiltersSchema = contactListQuerySchema
  .pick({ search: true, audienceId: true, tagId: true, segmentId: true, state: true })
  .strict();
export type ContactExportFilters = z.infer<typeof contactExportFiltersSchema>;

export const createExportSchema = z.discriminatedUnion('kind', [
  z
    .object({ kind: z.literal('contacts'), filters: contactExportFiltersSchema.default({}) })
    .strict(),
  z.object({ kind: z.literal('campaign_activity'), campaignId: z.uuid() }).strict(),
  z.object({ kind: z.literal('audit'), filters: auditFiltersSchema.default({}) }).strict(),
]);
export type CreateExportInput = z.input<typeof createExportSchema>;
export type ExportRequest = z.output<typeof createExportSchema>;

export interface ExportSummary {
  id: string;
  kind: ExportKind;
  label: string;
  /** What was exported, in words (an audience, a campaign, filters). */
  description: string;
  status: ExportStatus;
  fileName: string;
  rows: number | null;
  bytes: number | null;
  /** Why it failed, in words. */
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
  /** When a ready file stops being downloadable. */
  expiresAt: string | null;
}
