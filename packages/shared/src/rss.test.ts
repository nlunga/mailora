import { describe, expect, it } from 'vitest';
import { emailDocumentSchema } from './email/document.js';
import { hasMalformedMergeTag } from './email/merge-tags.js';
import { starterDocument } from './email/starter.js';
import {
  cleanFeedLink,
  cleanFeedText,
  DEFAULT_RSS_SETTINGS,
  documentHasRss,
  expandRssBlocks,
  isTimeZone,
  largestRssItems,
  nextRssSlot,
  rssSettingsSchema,
  withRssBlock,
  type RssItem,
  type RssSettings,
} from './rss.js';

const settings = (over: Partial<RssSettings> = {}): RssSettings => ({
  ...DEFAULT_RSS_SETTINGS,
  ...over,
});

describe('nextRssSlot', () => {
  it('finds the next weekly slot in the time zone', () => {
    // Wednesday 2027-01-06 10:00 UTC = 12:00 in Johannesburg (UTC+2).
    const after = new Date('2027-01-06T10:00:00Z');
    const s = settings({
      frequency: 'weekly',
      weekday: 1,
      hour: 9,
      timeZone: 'Africa/Johannesburg',
    });
    expect(nextRssSlot(after, s).toISOString()).toBe('2027-01-11T07:00:00.000Z');
  });

  it('is strictly after the given time', () => {
    const s = settings({ frequency: 'daily', hour: 9, timeZone: 'UTC' });
    expect(nextRssSlot(new Date('2027-01-06T09:00:00Z'), s).toISOString()).toBe(
      '2027-01-07T09:00:00.000Z',
    );
    expect(nextRssSlot(new Date('2027-01-06T08:59:59Z'), s).toISOString()).toBe(
      '2027-01-06T09:00:00.000Z',
    );
  });

  it('keeps the local hour across a daylight-saving change', () => {
    // London moves to UTC+1 on 2027-03-28.
    const s = settings({ frequency: 'daily', hour: 9, timeZone: 'Europe/London' });
    expect(nextRssSlot(new Date('2027-03-27T12:00:00Z'), s).toISOString()).toBe(
      '2027-03-28T08:00:00.000Z',
    );
    expect(nextRssSlot(new Date('2027-03-26T12:00:00Z'), s).toISOString()).toBe(
      '2027-03-27T09:00:00.000Z',
    );
  });

  it('keeps a weekly slot at its local hour across a daylight-saving change', () => {
    // New York moves to UTC-4 on Sunday 2027-03-14; Mondays at 09:00 before and after.
    const s = settings({ frequency: 'weekly', weekday: 1, hour: 9, timeZone: 'America/New_York' });
    const first = nextRssSlot(new Date('2027-03-09T00:00:00Z'), s);
    expect(first.toISOString()).toBe('2027-03-15T13:00:00.000Z');
    expect(nextRssSlot(new Date('2027-03-02T00:00:00Z'), s).toISOString()).toBe(
      '2027-03-08T14:00:00.000Z',
    );
  });

  it('moves an hour that does not exist that day to a real time', () => {
    // 01:00 does not happen in London on 2027-03-28 (clocks go from 01:00 to 02:00).
    const s = settings({ frequency: 'daily', hour: 1, timeZone: 'Europe/London' });
    const at = nextRssSlot(new Date('2027-03-27T12:00:00Z'), s);
    expect(at.getTime()).toBeGreaterThan(Date.parse('2027-03-27T12:00:00Z'));
    expect(at.getTime()).toBeLessThan(Date.parse('2027-03-28T02:00:00Z'));
  });
});

describe('rss settings', () => {
  it('needs an https feed and a known time zone', () => {
    expect(
      rssSettingsSchema.safeParse(settings({ feedUrl: 'https://a.example/feed' })).success,
    ).toBe(true);
    expect(
      rssSettingsSchema.safeParse(settings({ feedUrl: 'http://a.example/feed' })).success,
    ).toBe(false);
    expect(rssSettingsSchema.safeParse(settings({ timeZone: 'Mars/Olympus' })).success).toBe(false);
    expect(isTimeZone('Africa/Johannesburg')).toBe(true);
    expect(rssSettingsSchema.safeParse(settings({ maxItems: 11 })).success).toBe(false);
  });
});

describe('feed text', () => {
  it('drops markup and control characters and never forms a merge tag', () => {
    expect(cleanFeedText('<p>Hello <b>world</b></p>\n\tagain', 100)).toBe('Hello world again');
    const text = cleanFeedText('Win {{unsubscribe_url}} now }}', 100);
    expect(text).not.toContain('{{');
    expect(text).not.toContain('}}');
  });

  it('leaves no brace run that reads as a malformed merge tag', () => {
    for (const raw of ['Using {{{triple}}} stash', '{{{{', '}}}}x', '{ {{a}} }']) {
      const text = cleanFeedText(raw, 100);
      expect(hasMalformedMergeTag(text), text).toBe(false);
    }
  });

  it('never splits a character when cutting', () => {
    const text = cleanFeedText('😀'.repeat(400), 300);
    expect(Array.from(text)).toHaveLength(300);
    expect(JSON.stringify(text)).not.toMatch(/\\ud83d"/);
    expect(text.endsWith('😀…')).toBe(true);
  });

  it('cuts long text at a word', () => {
    const text = cleanFeedText('word '.repeat(100), 30);
    expect(text.length).toBeLessThanOrEqual(30);
    expect(text.endsWith('…')).toBe(true);
    expect(text).not.toContain('wor…');
  });

  it('keeps only plain http(s) links', () => {
    expect(cleanFeedLink(' https://blog.example/post?a=1 ')).toBe('https://blog.example/post?a=1');
    expect(cleanFeedLink('javascript:alert(1)')).toBeNull();
    expect(cleanFeedLink('https://blog.example/"><script>')).toBeNull();
    expect(cleanFeedLink('https://blog.example/{{unsubscribe_url}}')).toBeNull();
    expect(cleanFeedLink(undefined)).toBeNull();
    // A host without a dot would fail the issue's checks.
    expect(cleanFeedLink('https://intranet/post')).toBeNull();
  });
});

describe('the RSS posts block', () => {
  const items: RssItem[] = [
    {
      id: 'a',
      title: 'First post',
      summary: 'About it',
      link: 'https://b.example/1',
      publishedAt: null,
    },
    { id: 'b', title: 'Second post', summary: '', link: null, publishedAt: null },
  ];

  it('is added once to an email after its first row', () => {
    const doc = withRssBlock(starterDocument());
    expect(documentHasRss(doc)).toBe(true);
    expect(doc.rows[1]!.columns[0]!.blocks[0]!.type).toBe('rss');
    expect(withRssBlock(doc)).toBe(doc);
    expect(emailDocumentSchema.safeParse(doc).success).toBe(true);
  });

  it('becomes a heading, summary and button per post, with dividers between', () => {
    const out = expandRssBlocks(withRssBlock(starterDocument()), items);
    expect(documentHasRss(out)).toBe(false);
    const blocks = out.rows[1]!.columns[0]!.blocks;
    expect(blocks.map((b) => b.type)).toEqual(['heading', 'text', 'button', 'divider', 'heading']);
    expect(JSON.stringify(blocks[0])).toContain('https://b.example/1');
    // A post with no link has no button and an unlinked title.
    expect(JSON.stringify(blocks[4])).not.toContain('href');
    const ids = out.rows.flatMap((r) => r.columns.flatMap((c) => c.blocks.map((b) => b.id)));
    expect(new Set(ids).size).toBe(ids.length);
    expect(emailDocumentSchema.safeParse(out).success).toBe(true);
  });

  it('fits the largest posts into a plain email', () => {
    const out = expandRssBlocks(withRssBlock(starterDocument()), largestRssItems(10));
    expect(emailDocumentSchema.safeParse(out).success).toBe(true);
  });

  it('leaves out summaries and buttons when turned off', () => {
    const doc = withRssBlock(starterDocument());
    const block = doc.rows[1]!.columns[0]!.blocks[0]!;
    if (block.type !== 'rss') throw new Error('not rss');
    block.showSummary = false;
    block.buttonLabel = '';
    const out = expandRssBlocks(doc, items.slice(0, 1));
    expect(out.rows[1]!.columns[0]!.blocks.map((b) => b.type)).toEqual(['heading']);
  });
});
