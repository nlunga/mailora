/**
 * Campaigns (ADR-0009): a campaign owns a private copy of its email (a design
 * of kind `campaign`, edited in the builder), sender details, a subject and
 * its recipients (one audience, optionally narrowed by a segment, minus
 * exclusions). Delivery itself is the delivery engine's job (roadmap slice
 * 13); this module covers composing, checking, test sends and scheduling.
 */
import { isTimeZone, rssSettingsSchema } from './rss.js';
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

/**
 * Campaign kinds people create: a campaign sent once to an audience, a
 * transactional email sent to one person at a time through the API
 * (ADR-0028), or an RSS campaign that sends a feed's new posts on a schedule
 * (ADR-0029). Automation emails (ADR-0013) are made by automations.
 */
export const CAMPAIGN_KINDS = ['regular', 'transactional', 'rss'] as const;
export type CampaignKind = (typeof CAMPAIGN_KINDS)[number] | 'automation';

/** Pauses that Mailora lifts by itself: the month's emails, a suspension. */
export const AUTO_RESUMED_PAUSE_CAUSES: readonly string[] = ['plan_limit', 'suspended'];

/**
 * Whether a campaign's settings and email can change: a draft, or a
 * transactional email or RSS campaign that is paused (requests and posts wait
 * meanwhile), unless Mailora resumes it by itself, which would skip checking
 * the change.
 */
export const isCampaignChangeable = (
  kind: CampaignKind,
  status: CampaignStatus,
  pauseCause: string | null = null,
) =>
  status === 'draft' ||
  ((kind === 'transactional' || kind === 'rss') &&
    status === 'paused' &&
    !(pauseCause !== null && AUTO_RESUMED_PAUSE_CAUSES.includes(pauseCause)));

/** Transactional emails (ADR-0028). */
export const TRANSACTIONAL_LIMITS = {
  dataFields: 20,
  /** Characters in one data value. */
  value: 2000,
  /** Bytes of all the data together, as stored (the database allows 64 KB). */
  dataBytes: 32_000,
  idempotencyKey: 100,
} as const;

export const dataFieldKeySchema = z
  .string()
  .trim()
  .regex(
    /^[a-z][a-z0-9_]{0,39}$/,
    'Start with a letter; use lower-case letters, digits and underscores (max 40)',
  );

/** The merge tags of a transactional email: the organisation's, and its data fields. */
export function transactionalMergeTags(
  known: Iterable<string>,
  dataFields: Iterable<string>,
): Set<string> {
  const tags = new Set(known);
  for (const k of dataFields) tags.add(`data.${k}`);
  return tags;
}

/** Bytes of a string in UTF-8, as the database stores it. */
function utf8Length(value: string): number {
  let n = 0;
  for (const ch of value) {
    const c = ch.codePointAt(0)!;
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }
  return n;
}

/** Text with line breaks and tabs, but no other control characters. */
const PLAIN_MULTILINE = /^(?:[^\p{Cc}]|[\n\r\t])*$/u;

/** POST /api/v1/transactional/:id/send */
export const transactionalSendSchema = z
  .object({
    to: emailSchema,
    /** Used when the address is not a contact yet. */
    firstName: z.string().trim().max(100).regex(NO_CONTROL_CHARACTERS).optional(),
    lastName: z.string().trim().max(100).regex(NO_CONTROL_CHARACTERS).optional(),
    data: z
      .record(
        dataFieldKeySchema,
        z.union([
          z.string().max(TRANSACTIONAL_LIMITS.value).regex(PLAIN_MULTILINE),
          z.number().finite(),
          z.boolean(),
          z.null(),
        ]),
      )
      .refine((d) => Object.keys(d).length <= TRANSACTIONAL_LIMITS.dataFields, {
        message: `Send at most ${TRANSACTIONAL_LIMITS.dataFields} values`,
      })
      .refine((d) => utf8Length(JSON.stringify(d)) <= TRANSACTIONAL_LIMITS.dataBytes, {
        message: `Send at most ${TRANSACTIONAL_LIMITS.dataBytes / 1000} KB of data`,
      })
      .default({}),
    /** Sending again with the same key returns the first message, and sends nothing. */
    idempotencyKey: z
      .string()
      .min(1)
      .max(TRANSACTIONAL_LIMITS.idempotencyKey)
      .regex(/^[A-Za-z0-9_.:-]+$/, 'Use letters, digits and _ . : -')
      .optional(),
  })
  .strict();
export type TransactionalSendInput = z.input<typeof transactionalSendSchema>;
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
  kind: z.enum(CAMPAIGN_KINDS).default('regular'),
  /** RSS campaigns: the creator's time zone, for the feed's schedule. */
  timeZone: z.string().max(64).refine(isTimeZone, 'Choose a time zone').optional(),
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
    /** RSS campaigns (ADR-0029): the feed and when it is checked. */
    rss: rssSettingsSchema,
    /** Transactional emails: the values each request may fill in, as {{data.<key>}}. */
    dataFields: z
      .array(dataFieldKeySchema)
      .max(TRANSACTIONAL_LIMITS.dataFields, `Use at most ${TRANSACTIONAL_LIMITS.dataFields} fields`)
      .transform((keys) => [...new Set(keys)]),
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
