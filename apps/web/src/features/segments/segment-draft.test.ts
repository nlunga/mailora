import { describe, expect, it } from 'vitest';
import type { CustomFieldSummary, SegmentDefinition } from '@mailora/shared';
import {
  emptyDraft,
  fromDefinition,
  newCondition,
  operatorsFor,
  toDefinition,
} from './segment-draft';

const SEATS = '33333333-3333-4333-8333-333333333333';
const TAG = '22222222-2222-4222-8222-222222222222';
const AUD = '11111111-1111-4111-8111-111111111111';
const fields = [
  { id: SEATS, key: 'seats', label: 'Seats', type: 'number' },
] as CustomFieldSummary[];

describe('segment drafts', () => {
  it('round-trips a saved definition', () => {
    const definition: SegmentDefinition = {
      match: 'any',
      groups: [
        {
          match: 'all',
          conditions: [
            { kind: 'email', op: 'ends_with', value: '@example.com' },
            { kind: 'first_name', op: 'is_blank' },
            { kind: 'audience', op: 'in', audienceId: AUD, state: 'subscribed' },
            { kind: 'tag', op: 'has_not', tagId: TAG },
          ],
        },
        {
          match: 'any',
          conditions: [
            { kind: 'created', op: 'in_last_days', value: 30 },
            { kind: 'field', fieldId: SEATS, op: 'gte', value: 2.5 },
            { kind: 'email_status', op: 'is_not', value: 'bounced' },
          ],
        },
      ],
    };
    expect(toDefinition(fromDefinition(definition), fields)).toEqual({ ok: true, definition });
  });

  it('reports incomplete conditions against the right condition', () => {
    const draft = emptyDraft();
    const group = draft.groups[0]!;
    const tag = { ...newCondition('tag'), op: 'has' };
    const days = { ...newCondition('created'), op: 'in_last_days', value: '0' };
    group.conditions = [group.conditions[0]!, tag, days];
    const result = toDefinition(draft, fields);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.get(group.conditions[0]!.key)).toBe('Enter a value');
    expect(result.errors.get(tag.key)).toBe('Choose a tag');
    expect(result.errors.get(days.key)).toBe('Enter a number of days from 1 to 3650');
  });

  it('sends numbers for number fields and offers type-specific operators', () => {
    const draft = emptyDraft();
    draft.groups[0]!.conditions = [{ ...newCondition(`field:${SEATS}`), op: 'gt', value: '10' }];
    const result = toDefinition(draft, fields);
    expect(result.ok && result.definition.groups[0]!.conditions[0]).toEqual({
      kind: 'field',
      fieldId: SEATS,
      op: 'gt',
      value: 10,
    });
    expect(operatorsFor(`field:${SEATS}`, fields)).toContain('gt');
    expect(operatorsFor(`field:${SEATS}`, fields)).not.toContain('contains');
    expect(operatorsFor('email', fields)).not.toContain('is_blank');
  });
});
