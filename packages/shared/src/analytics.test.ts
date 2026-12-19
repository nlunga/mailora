import { describe, expect, it } from 'vitest';
import {
  addDays,
  analyticsRangeSchema,
  campaignCompareSchema,
  dayDiff,
  previousRange,
  rate,
} from './analytics.js';

describe('analytics ranges', () => {
  it('defaults to the last 30 days, ending today (UTC)', () => {
    const r = analyticsRangeSchema.parse({});
    expect(r.days).toBe(30);
    expect(r.to).toBe(new Date().toISOString().slice(0, 10));
    expect(dayDiff(r.from, r.to)).toBe(29);
  });

  it('accepts a range up to a year and refuses reversed, long or impossible dates', () => {
    expect(analyticsRangeSchema.parse({ from: '2026-01-01', to: '2026-12-31' }).days).toBe(365);
    expect(analyticsRangeSchema.safeParse({ from: '2026-12-10', to: '2026-12-01' }).success).toBe(
      false,
    );
    expect(analyticsRangeSchema.safeParse({ from: '2024-01-01', to: '2026-12-01' }).success).toBe(
      false,
    );
    for (const bad of [
      '2026-02-31',
      '2026-13-01',
      '2026-00-10',
      '26-1-1',
      'today',
      '1999-12-31',
      '0001-01-01',
      '2101-01-01',
    ]) {
      expect(analyticsRangeSchema.safeParse({ to: bad }).success, bad).toBe(false);
    }
    expect(analyticsRangeSchema.parse({ from: '2024-02-29', to: '2024-02-29' }).days).toBe(1);
  });

  it('finds the period before, across month and year ends', () => {
    expect(previousRange({ from: '2026-01-01', days: 31 })).toEqual({
      from: '2025-12-01',
      to: '2025-12-31',
      days: 31,
    });
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29');
  });

  it('divides safely and validates comparisons', () => {
    expect(rate(1, 4)).toBe(0.25);
    expect(rate(0, 0)).toBeNull();
    const id = '11111111-1111-4111-8111-111111111111';
    expect(campaignCompareSchema.parse({ ids: `${id},` }).ids).toEqual([id]);
    expect(campaignCompareSchema.safeParse({ ids: '' }).success).toBe(false);
    expect(campaignCompareSchema.safeParse({ ids: Array(5).fill(id).join(',') }).success).toBe(
      false,
    );
    expect(campaignCompareSchema.safeParse({ ids: 'x' }).success).toBe(false);
  });
});
