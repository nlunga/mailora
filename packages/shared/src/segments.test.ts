import { describe, expect, it } from 'vitest';
import {
  fieldConditionProblem,
  isIsoDate,
  segmentDefinitionSchema,
  segmentProblems,
  segmentReferences,
  type SegmentDefinition,
} from './segments.js';

const A = '11111111-1111-4111-8111-111111111111';
const T = '22222222-2222-4222-8222-222222222222';
const F = '33333333-3333-4333-8333-333333333333';

const definition = (conditions: unknown[]) =>
  segmentDefinitionSchema.parse({ match: 'all', groups: [{ match: 'any', conditions }] });

describe('segment definitions', () => {
  it('accepts every condition kind and defaults the audience state', () => {
    const d = definition([
      { kind: 'email', op: 'ends_with', value: ' @example.com ' },
      { kind: 'first_name', op: 'is_blank' },
      { kind: 'audience', op: 'in', audienceId: A },
      { kind: 'tag', op: 'has_not', tagId: T },
      { kind: 'created', op: 'in_last_days', value: 7 },
      { kind: 'field', fieldId: F, op: 'gt', value: 3.5 },
    ]);
    expect(d.groups[0]!.conditions[0]).toEqual({
      kind: 'email',
      op: 'ends_with',
      value: '@example.com',
    });
    expect(d.groups[0]!.conditions[2]).toMatchObject({ state: 'any' });
  });

  it('rejects values a condition needs but lacks, and unknown kinds', () => {
    for (const c of [
      { kind: 'email', op: 'is_blank' },
      { kind: 'last_name', op: 'contains', value: '  ' },
      { kind: 'created', op: 'before', value: 30 },
      { kind: 'created', op: 'not_in_last_days', value: '2026-01-01' },
      { kind: 'created', op: 'in_last_days', value: 3651 },
      { kind: 'created', op: 'in_last_days', value: 1.5 },
      { kind: 'audience', op: 'not_in', audienceId: A, state: 'subscribed' },
      { kind: 'email_status', op: 'is', value: 'deleted' },
      { kind: 'first_name', op: 'contains', value: 'a\u0000b' },
      { kind: 'raw', op: 'sql', value: 'true' },
    ]) {
      expect(
        segmentDefinitionSchema.safeParse({
          match: 'all',
          groups: [{ match: 'all', conditions: [c] }],
        }).success,
        JSON.stringify(c),
      ).toBe(false);
    }
  });

  it('caps groups and conditions', () => {
    const c = { kind: 'email', op: 'contains', value: 'a' };
    const groups = (n: number, per: number) =>
      Array.from({ length: n }, () => ({ match: 'all', conditions: Array(per).fill(c) }));
    expect(segmentDefinitionSchema.safeParse({ match: 'all', groups: groups(2, 10) }).success).toBe(
      true,
    );
    expect(segmentDefinitionSchema.safeParse({ match: 'all', groups: groups(1, 11) }).success).toBe(
      false,
    );
    expect(segmentDefinitionSchema.safeParse({ match: 'all', groups: groups(6, 1) }).success).toBe(
      false,
    );
    expect(segmentDefinitionSchema.safeParse({ match: 'all', groups: groups(3, 7) }).success).toBe(
      false,
    );
  });

  it('validates real calendar dates', () => {
    expect(isIsoDate('2028-02-29')).toBe(true);
    expect(isIsoDate('2027-02-29')).toBe(false);
    expect(isIsoDate('2027-1-01')).toBe(false);
    expect(isIsoDate('0000-01-01')).toBe(false);
    expect(isIsoDate('0001-01-01')).toBe(true);
  });
});

describe('segment problems', () => {
  const d: SegmentDefinition = definition([
    { kind: 'audience', op: 'not_in', audienceId: A },
    { kind: 'tag', op: 'has', tagId: T },
    { kind: 'field', fieldId: F, op: 'contains', value: 'x' },
  ]);

  it('lists the ids a definition names', () => {
    expect(segmentReferences(d)).toEqual({ audienceIds: [A], tagIds: [T], fieldIds: [F] });
  });

  it('flags deleted references and operators that do not fit the field type', () => {
    const none = { audiences: new Map(), tags: new Map(), fields: new Map() };
    expect(segmentProblems(d, none).map((p) => p.message)).toEqual([
      'This audience was deleted',
      'This tag was deleted',
      'This custom field was deleted',
    ]);
    const all = {
      audiences: new Map([[A, 'News']]),
      tags: new Map([[T, 'VIP']]),
      fields: new Map([[F, { label: 'Seats', type: 'number' as const }]]),
    };
    expect(segmentProblems(d, all)).toEqual([
      {
        group: 0,
        condition: 2,
        message: 'Seats: this comparison does not apply to a number field',
      },
    ]);
  });

  it('checks values against field types', () => {
    expect(fieldConditionProblem('gt', 3, 'number', 'Seats')).toBeNull();
    expect(fieldConditionProblem('gt', '3', 'number', 'Seats')).toBe('Seats: enter a number');
    expect(fieldConditionProblem('before', '2026-13-01', 'date', 'Renewal')).toBe(
      'Renewal: enter a date',
    );
    expect(fieldConditionProblem('is_true', undefined, 'boolean', 'VIP')).toBeNull();
    expect(fieldConditionProblem('equals', '', 'text', 'Plan')).toBe('Plan: enter a value');
    expect(fieldConditionProblem('is_blank', null, 'text', 'Plan')).toBeNull();
  });
});
