/**
 * RSS campaigns (ADR-0029): a feed checked on a schedule; each time it has
 * new posts, an issue (an ordinary campaign) is sent with them.
 */
import { z } from 'zod';
import type { EmailBlock, EmailDocument } from './email/document.js';
import { isSafeAbsoluteUrl } from './email/merge-tags.js';

export const RSS_LIMITS = {
  feedUrl: 2048,
  maxItems: 10,
  /** Post ids remembered, to tell new posts from ones already sent. */
  seen: 500,
  title: 200,
  summary: 300,
  /** Bytes of a feed read. */
  feedBytes: 2 * 1024 * 1024,
} as const;

export const RSS_FREQUENCIES = ['daily', 'weekly'] as const;
export type RssFrequency = (typeof RSS_FREQUENCIES)[number];

/** Whether a name is an IANA time zone the runtime knows. */
export function isTimeZone(name: string): boolean {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

export const rssSettingsSchema = z.object({
  feedUrl: z
    .string()
    .trim()
    .max(RSS_LIMITS.feedUrl)
    .refine((v) => v === '' || /^https:\/\/[^\s"'<>`\\]+$/i.test(v), {
      message: 'Use the feed’s https:// address',
    }),
  frequency: z.enum(RSS_FREQUENCIES),
  /** 0 = Sunday … 6 = Saturday; weekly only. */
  weekday: z.number().int().min(0).max(6),
  hour: z.number().int().min(0).max(23),
  timeZone: z.string().max(64).refine(isTimeZone, { message: 'Choose a time zone' }),
  maxItems: z.number().int().min(1).max(RSS_LIMITS.maxItems),
});
export type RssSettings = z.infer<typeof rssSettingsSchema>;

export const DEFAULT_RSS_SETTINGS: RssSettings = {
  feedUrl: '',
  frequency: 'weekly',
  weekday: 1,
  hour: 9,
  timeZone: 'UTC',
  maxItems: 5,
};

export const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

/** The wall-clock parts of an instant in a time zone. */
function zonedParts(at: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    hour: Number(get('hour')),
    minute: Number(get('minute')),
    second: Number(get('second')),
    weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday')),
  };
}

/** The instant a wall-clock time in a time zone happens (the later one in a DST gap). */
function zonedInstant(y: number, m: number, d: number, h: number, timeZone: string): Date {
  const wall = Date.UTC(y, m - 1, d, h);
  let guess = wall;
  for (let i = 0; i < 3; i += 1) {
    const p = zonedParts(new Date(guess), timeZone);
    const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const next = guess + (wall - shown);
    if (next === guess) break;
    guess = next;
  }
  return new Date(guess);
}

/** The next time the feed is checked, strictly after `after`. */
export function nextRssSlot(after: Date, settings: RssSettings): Date {
  const local = zonedParts(after, settings.timeZone);
  for (let offset = 0; offset <= 8; offset += 1) {
    const day = new Date(Date.UTC(local.year, local.month - 1, local.day + offset));
    const weekday = day.getUTCDay();
    if (settings.frequency === 'weekly' && weekday !== settings.weekday) continue;
    const at = zonedInstant(
      day.getUTCFullYear(),
      day.getUTCMonth() + 1,
      day.getUTCDate(),
      settings.hour,
      settings.timeZone,
    );
    if (at.getTime() > after.getTime()) return at;
  }
  // Unreachable for valid settings; a day later keeps the schedule moving.
  return new Date(after.getTime() + 24 * 3600 * 1000);
}

/** One post, as cleaned from the feed: plain text and a safe link only. */
export interface RssItem {
  id: string;
  title: string;
  summary: string;
  link: string | null;
  publishedAt: string | null;
}

const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]+/gu;

/**
 * Feed text as plain text: tags removed (the caller decodes entities first),
 * control characters and runs of whitespace collapsed, and every pair of
 * adjacent braces split by a space, so a post can never be read as a merge
 * tag, nor as a malformed one (which would stop its issue). Cut at a word
 * boundary, by whole characters.
 */
export function cleanFeedText(value: string, max: number): string {
  const text = value
    .replace(/<[^>]*>/g, ' ')
    .replace(CONTROL, ' ')
    .replace(/([{}])(?=[{}])/g, '$1 ')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  const cut = chars.slice(0, max - 1).join('');
  const space = cut.lastIndexOf(' ');
  return `${(space > cut.length * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/**
 * A post's link if it is a plain http(s) address that is safe in an email
 * and that the checks accept (a host with a dot, as for any link).
 */
export function cleanFeedLink(value: string | undefined): string | null {
  if (!value) return null;
  const raw = value.trim();
  // No braces: a link must never be read as a merge tag.
  if (!/^https?:\/\//i.test(raw) || /[{}]/.test(raw) || !isSafeAbsoluteUrl(raw)) return null;
  const host = /^https?:\/\/([^/?#:@]+)/i.exec(raw)?.[1] ?? '';
  if (!host.includes('.')) return null;
  return raw;
}

export function documentHasRss(doc: EmailDocument): boolean {
  return doc.rows.some((r) => r.columns.some((c) => c.blocks.some((b) => b.type === 'rss')));
}

/**
 * The email for one issue: each RSS block becomes, per post, a heading (the
 * title, linked), a summary, a button and a divider between posts.
 */
export function expandRssBlocks(doc: EmailDocument, items: RssItem[]): EmailDocument {
  let n = 0;
  const uid = (base: string) => `${base.slice(0, 32)}-r${(n += 1)}`;
  return {
    ...doc,
    rows: doc.rows.map((row) => ({
      ...row,
      columns: row.columns.map((col) => ({
        ...col,
        blocks: col.blocks.flatMap((block): EmailBlock[] => {
          if (block.type !== 'rss') return [block];
          return items.flatMap((item, i): EmailBlock[] => {
            const out: EmailBlock[] = [];
            if (i > 0) {
              out.push({
                id: uid(block.id),
                type: 'divider',
                padding: { top: 8, right: 0, bottom: 8, left: 0 },
                color: '#e5e7eb',
                thickness: 1,
                style: 'solid',
                width: 100,
                align: 'center',
              });
            }
            out.push({
              id: uid(block.id),
              type: 'heading',
              level: 2,
              text: [{ text: item.title, ...(item.link ? { href: item.link } : {}) }],
              padding: { ...block.padding, bottom: 4 },
              align: 'left',
            });
            if (block.showSummary && item.summary) {
              out.push({
                id: uid(block.id),
                type: 'text',
                content: [{ type: 'paragraph', children: [{ text: item.summary }] }],
                padding: { ...block.padding, top: 0, bottom: 8 },
                align: 'left',
              });
            }
            if (block.buttonLabel && item.link) {
              out.push({
                id: uid(block.id),
                type: 'button',
                label: block.buttonLabel,
                href: item.link,
                align: 'left',
                backgroundColor: block.buttonColor,
                textColor: block.buttonTextColor,
                borderRadius: 4,
                fontSize: 16,
                fontWeight: 600,
                paddingX: 24,
                paddingY: 12,
                fullWidth: false,
                padding: { ...block.padding, top: 0 },
              });
            }
            return out;
          });
        }),
      })),
    })),
  };
}

/** The email with an RSS posts block after its first row, unless it has one. */
export function withRssBlock(doc: EmailDocument): EmailDocument {
  if (documentHasRss(doc)) return doc;
  const ids = new Set<string>();
  for (const r of doc.rows) {
    ids.add(r.id);
    for (const c of r.columns) {
      ids.add(c.id);
      for (const b of c.blocks) ids.add(b.id);
    }
  }
  const fresh = (base: string) => {
    let n = 1;
    while (ids.has(`${base}${n}`)) n += 1;
    ids.add(`${base}${n}`);
    return `${base}${n}`;
  };
  const row = {
    id: fresh('rss-row'),
    padding: { top: 10, right: 0, bottom: 10, left: 0 },
    fullWidth: false,
    stackOnMobile: true,
    visibility: 'all' as const,
    columns: [
      {
        id: fresh('rss-col'),
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
        verticalAlign: 'top' as const,
        blocks: [
          {
            id: fresh('rss-posts'),
            type: 'rss' as const,
            showSummary: true,
            buttonLabel: 'Read more',
            buttonColor: doc.settings.linkColor,
            buttonTextColor: '#ffffff',
            padding: { top: 10, right: 25, bottom: 10, left: 25 },
          },
        ],
      },
    ],
  };
  const at = Math.min(1, doc.rows.length);
  return { ...doc, rows: [...doc.rows.slice(0, at), row, ...doc.rows.slice(at)] };
}

/** Sample posts for previews of the RSS block. */
export const SAMPLE_RSS_ITEMS: RssItem[] = [
  {
    id: 'sample-1',
    title: 'Your newest post appears here',
    summary: 'The first lines of each new post are shown under its title, with a link to read it.',
    link: 'https://example.com/post-1',
    publishedAt: null,
  },
  {
    id: 'sample-2',
    title: 'And the one before it',
    summary: 'Each email has the posts published since the last one, newest first.',
    link: 'https://example.com/post-2',
    publishedAt: null,
  },
];

/**
 * The largest posts a feed can give (every title, summary and link at its
 * limit): an email that still fits once expanded with these always fits.
 */
export function largestRssItems(count: number): RssItem[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `largest-${i}`,
    title: 'W'.repeat(RSS_LIMITS.title),
    summary: 'W'.repeat(RSS_LIMITS.summary),
    link: `https://example.com/${'p'.repeat(1900)}`,
    publishedAt: null,
  }));
}
