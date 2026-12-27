/**
 * Campaigns (ADR-0009): a campaign owns a private copy of its email (a design
 * of kind `campaign`, edited in the builder), sender details, a subject and
 * its recipients (one audience, optionally narrowed by a segment, minus
 * exclusions). Delivery itself is the delivery engine's job (roadmap slice
 * 13); this module covers composing, checking, test sends and scheduling.
 */
import { z } from 'zod';
import { emailSchema, NO_CONTROL_CHARACTERS } from './schemas/auth.js';

export const CAMPAIGN_LIMITS = {
  /** Campaigns per organisation, archived ones included. */
  campaigns: 2000,
  name: 120,
  fromName: 80,
  subject: 200,
  /** Longer subjects are cut off in most inboxes (warning only). */
  subjectComfortable: 80,
  exclusions: 5,
  testRecipients: 5,
  /** Test emails per organisation per hour (each recipient counts). */
  testEmailsPerHour: 30,
  /** How far ahead a campaign can be scheduled. */
  scheduleMaxDays: 365,
} as const;

/** Brief §11. `sending`, `paused` and `completed` are reached through the delivery engine. */
export const CAMPAIGN_STATUSES = [
  'draft',
  'scheduled',
  'queued',
  'sending',
  'completed',
  'paused',
  'cancelled',
  'failed',
] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

export const CAMPAIGN_STATUS_LABELS: Record<CampaignStatus, string> = {
  draft: 'Draft',
  scheduled: 'Scheduled',
  queued: 'Queued',
  sending: 'Sending',
  completed: 'Sent',
  paused: 'Paused',
  cancelled: 'Cancelled',
  failed: 'Not sent',
};

/** Only drafts can be changed; unschedule a scheduled campaign to edit it. */
export const isCampaignEditable = (status: CampaignStatus) => status === 'draft';
/** Campaigns that may be deleted: nothing was (or will be) delivered. */
export const isCampaignDeletable = (status: CampaignStatus) =>
  status === 'draft' || status === 'cancelled' || status === 'failed';
/** Campaigns that may be archived: not waiting for or in delivery. */
export const isCampaignArchivable = (status: CampaignStatus) =>
  status === 'draft' || status === 'completed' || status === 'cancelled' || status === 'failed';

const plainText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Use at most ${max} characters`)
    .regex(NO_CONTROL_CHARACTERS, 'Use letters, numbers and punctuation only');

/**
 * A/B tests (ADR-0027): a random sample of the recipients is split between
 * versions of the subject line and sender name; after the wait, the version
 * with the best rate goes to everyone else.
 */
export const AB_LIMITS = {
  /** Versions, A included. */
  versions: 3,
  /** Share of the recipients in the test sample, in per cent. */
  minPercent: 10,
  maxPercent: 50,
  minHours: 1,
  maxHours: 72,
  /** Fewer recipients per version than this says nothing. */
  minPerVersion: 25,
} as const;

export const AB_METRICS = ['opens', 'clicks'] as const;
export type AbMetric = (typeof AB_METRICS)[number];
export const AB_METRIC_LABELS: Record<AbMetric, string> = {
  opens: 'Open rate',
  clicks: 'Click rate',
};
export const AB_VERSION_NAMES = ['A', 'B', 'C'] as const;

/** A version after A: an empty sender name means the campaign's own. */
export const abVersionSchema = z.object({
  subject: plainText(CAMPAIGN_LIMITS.subject),
  fromName: plainText(CAMPAIGN_LIMITS.fromName).default(''),
});

export const abTestSchema = z.object({
  /** B and, optionally, C. A is the campaign's own subject and sender name. */
  versions: z
    .array(abVersionSchema)
    .min(1, 'Add version B')
    .max(AB_LIMITS.versions - 1, `Test at most ${AB_LIMITS.versions} versions`),
  testPercent: z.number().int().min(AB_LIMITS.minPercent).max(AB_LIMITS.maxPercent),
  metric: z.enum(AB_METRICS),
  waitHours: z.number().int().min(AB_LIMITS.minHours).max(AB_LIMITS.maxHours),
});
export type AbTestSettings = z.output<typeof abTestSchema>;
export type AbTestInput = z.input<typeof abTestSchema>;

/** The version a person chooses to send to everyone else. */
export const abWinnerSchema = z.object({
  version: z
    .number()
    .int()
    .min(0)
    .max(AB_LIMITS.versions - 1),
});

/** How many of the recipients go into the test sample. */
export function abSampleSize(recipients: number, testPercent: number): number {
  return Math.ceil((recipients * testPercent) / 100);
}

export const campaignNameSchema = plainText(CAMPAIGN_LIMITS.name).min(1, 'Enter a name');

/** An address field that may be left empty while the campaign is a draft. */
const optionalEmail = z.union([z.literal(''), emailSchema]);

const idList = z
  .array(z.uuid())
  .max(CAMPAIGN_LIMITS.exclusions, `Choose at most ${CAMPAIGN_LIMITS.exclusions}`)
  .transform((ids) => [...new Set(ids)]);

/** Start from a saved design or template (copied), a built-in template, or blank. */
export const campaignCreateSchema = z.object({
  name: campaignNameSchema,
  source: z
    .discriminatedUnion('type', [
      z.object({ type: z.literal('blank') }),
      z.object({ type: z.literal('design'), id: z.uuid() }),
      z.object({ type: z.literal('library'), key: z.string().regex(/^[a-z0-9-]{1,60}$/) }),
    ])
    .default({ type: 'blank' }),
});
export type CampaignCreateInput = z.input<typeof campaignCreateSchema>;

/**
 * Settings changes. Every field is optional; only the fields sent change. A
 * draft may be incomplete: the checks say what is missing before sending.
 */
export const campaignUpdateSchema = z
  .object({
    name: campaignNameSchema,
    fromName: plainText(CAMPAIGN_LIMITS.fromName),
    fromEmail: optionalEmail,
    replyTo: optionalEmail,
    subject: plainText(CAMPAIGN_LIMITS.subject),
    /** Written into the email's preview text (the document is the one source). */
    preheader: plainText(200),
    audienceId: z.uuid().nullable(),
    segmentId: z.uuid().nullable(),
    excludeAudienceIds: idList,
    excludeSegmentIds: idList,
    /** Engagement tracking (ADR-0012). */
    trackOpens: z.boolean(),
    trackClicks: z.boolean(),
    abTest: abTestSchema.nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Change at least one setting');
export type CampaignUpdateInput = z.input<typeof campaignUpdateSchema>;

/** Send now, or at a time within the scheduling window. */
export const campaignScheduleSchema = z.object({
  sendAt: z.union([z.literal('now'), z.iso.datetime({ offset: true })]),
  /** The number of recipients the person confirmed; refused if it has changed since. */
  confirmRecipients: z.number().int().min(1),
});
export type CampaignScheduleInput = z.input<typeof campaignScheduleSchema>;

export const campaignTestSchema = z.object({
  /** Members of the organisation (user ids). */
  userIds: z
    .array(z.uuid())
    .min(1, 'Choose who should receive the test')
    .max(CAMPAIGN_LIMITS.testRecipients, `Choose at most ${CAMPAIGN_LIMITS.testRecipients}`)
    .transform((ids) => [...new Set(ids)]),
});

export const campaignListQuerySchema = z.object({
  archived: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

/**
 * Free mail providers publish strict DMARC policies, so mail claiming to be
 * from their domains but sent by another service is rejected or junked.
 */
export const FREE_MAIL_DOMAINS: ReadonlySet<string> = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'yahoo.co.uk',
  'ymail.com',
  'outlook.com',
  'hotmail.com',
  'hotmail.co.uk',
  'live.com',
  'msn.com',
  'aol.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'gmx.com',
  'gmx.de',
  'web.de',
  'mail.com',
  'yandex.com',
  'yandex.ru',
  'proton.me',
  'protonmail.com',
  'zoho.com',
]);

/** A free-mail provider's domain, or a subdomain of one (`mail.gmail.com`). */
export function isFreeMailDomain(domain: string): boolean {
  const parts = domain.toLowerCase().split('.');
  for (let i = 0; i < parts.length - 1; i++) {
    if (FREE_MAIL_DOMAINS.has(parts.slice(i).join('.'))) return true;
  }
  return false;
}

export const emailDomain = (address: string) => address.slice(address.lastIndexOf('@') + 1);
