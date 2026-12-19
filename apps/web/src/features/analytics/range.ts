import { addDays, ANALYTICS_LIMITS, dayDiff } from '@mailora/shared';

export interface DateRange {
  from: string;
  to: string;
}

export const PRESETS = [
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 90 days' },
  { value: '365', label: 'Last 12 months' },
  { value: 'custom', label: 'Custom range' },
] as const;

/** Days are UTC days, as the server counts them. */
export const todayUtc = (now = new Date()) => now.toISOString().slice(0, 10);

export function presetRange(days: number, now = new Date()): DateRange {
  const to = todayUtc(now);
  return { from: addDays(to, -(days - 1)), to };
}

/** A problem with a custom range, or null when it can be asked for. */
export function rangeProblem(r: DateRange): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(r.from) || !/^\d{4}-\d{2}-\d{2}$/.test(r.to)) {
    return 'Choose a start and an end date.';
  }
  if (r.from > r.to) return 'The start date must be before the end date.';
  if (dayDiff(r.from, r.to) + 1 > ANALYTICS_LIMITS.maxRangeDays) {
    return `Choose at most ${ANALYTICS_LIMITS.maxRangeDays} days.`;
  }
  return null;
}

const dayFormat = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});
const fullFormat = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
export const dayLabel = (day: string) => dayFormat.format(new Date(`${day}T00:00:00Z`));
export const rangeLabel = (r: DateRange) =>
  `${fullFormat.format(new Date(`${r.from}T00:00:00Z`))} – ${fullFormat.format(
    new Date(`${r.to}T00:00:00Z`),
  )}`;
