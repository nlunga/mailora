/**
 * Engagement tracking and analytics (slice 15, ADR-0012).
 *
 * Opens are measured with a tracking image and clicks by sending links
 * through Mailora. Both are imperfect: Apple Mail Privacy Protection fetches
 * images for the reader, many clients block images, and security scanners
 * open messages and follow links before anyone reads them. Mailora marks
 * requests that look automated and reports them separately, so "people who
 * opened" is an estimate, and labelled as one.
 */
import { z } from 'zod';

export const ANALYTICS_LIMITS = {
  /** Longest date range on the dashboard and reports. */
  maxRangeDays: 366,
  /** Campaigns compared side by side. */
  compareMax: 4,
  /** Links tracked in one email; any beyond are left as they are. */
  linksPerCampaign: 500,
  /** Opens and clicks recorded per recipient (more are counted as nothing). */
  opensPerRecipient: 50,
  clicksPerRecipient: 100,
  /** The engagement timeline covers this many hours after sending starts. */
  timelineHours: 72,
} as const;

export const EVENT_AGENTS = ['person', 'privacy_proxy', 'scanner'] as const;
export type EventAgent = (typeof EVENT_AGENTS)[number];

export const DEVICE_CLASSES = ['desktop', 'mobile', 'tablet', 'unknown'] as const;
export type DeviceClass = (typeof DEVICE_CLASSES)[number];

export const EMAIL_CLIENTS = [
  'apple_mail',
  'gmail',
  'outlook',
  'yahoo',
  'thunderbird',
  'browser',
  'other',
] as const;
export type EmailClient = (typeof EMAIL_CLIENTS)[number];

export const DEVICE_LABELS: Record<DeviceClass, string> = {
  desktop: 'Desktop',
  mobile: 'Mobile',
  tablet: 'Tablet',
  unknown: 'Unknown (image proxy)',
};

export const CLIENT_LABELS: Record<EmailClient, string> = {
  apple_mail: 'Apple Mail',
  gmail: 'Gmail',
  outlook: 'Outlook',
  yahoo: 'Yahoo Mail',
  thunderbird: 'Thunderbird',
  browser: 'Web browser',
  other: 'Other',
};

export interface CampaignLinkStat {
  idx: number;
  url: string;
  clicks: number;
  uniqueClicks: number;
  /** Unique clickers whose click did not look like a security scanner. */
  humanUniqueClicks: number;
}

export interface CampaignTimelinePoint {
  /** Start of the hour, ISO 8601. */
  hour: string;
  /** People who first opened / clicked in that hour (estimated, automated excluded). */
  opens: number;
  clicks: number;
}

/** A real calendar day (2026-02-31 and 2026-13-01 are refused, not rolled over). */
const isoDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date such as 2026-12-01.')
  .refine((d) => {
    const t = Date.parse(`${d}T00:00:00Z`);
    return (
      !Number.isNaN(t) &&
      new Date(t).toISOString().slice(0, 10) === d &&
      d >= '2000-01-01' &&
      d <= '2100-12-31'
    );
  }, 'Use a real date between 2000 and 2100, such as 2026-12-01.');

/** A date range in whole UTC days, both ends included. */
export const analyticsRangeSchema = z
  .object({ from: isoDay.optional(), to: isoDay.optional() })
  .transform((r, ctx) => {
    const today = new Date().toISOString().slice(0, 10);
    const to = r.to ?? today;
    const from = r.from ?? addDays(to, -29);
    const days = dayDiff(from, to) + 1;
    if (Number.isNaN(days) || days < 1) {
      ctx.addIssue({ code: 'custom', message: 'The start date must not be after the end date.' });
      return z.NEVER;
    }
    if (days > ANALYTICS_LIMITS.maxRangeDays) {
      ctx.addIssue({
        code: 'custom',
        message: `Choose a range of up to ${ANALYTICS_LIMITS.maxRangeDays} days.`,
      });
      return z.NEVER;
    }
    return { from, to, days };
  });
export type AnalyticsRange = z.output<typeof analyticsRangeSchema>;

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function dayDiff(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** The same number of days immediately before a range. */
export function previousRange(range: { from: string; days: number }) {
  const to = addDays(range.from, -1);
  return { from: addDays(to, -(range.days - 1)), to, days: range.days };
}

/** A rate, or null when there is nothing to divide by. */
export const rate = (n: number, of: number): number | null => (of > 0 ? n / of : null);

export const campaignCompareSchema = z.object({
  ids: z
    .string()
    .transform((s) => s.split(',').filter(Boolean))
    .pipe(z.array(z.uuid()).min(1).max(ANALYTICS_LIMITS.compareMax)),
});
