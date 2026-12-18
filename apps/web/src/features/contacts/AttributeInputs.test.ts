import { describe, expect, it } from 'vitest';
import type { CustomFieldSummary } from '@mailora/shared';
import { fromDraft, toDraft } from './AttributeInputs';
import { suggestKey } from './ContactSettingsPage';

const fields: CustomFieldSummary[] = [
  { id: 'a', key: 'company', label: 'Company', type: 'text' },
  { id: 'b', key: 'seats', label: 'Seats', type: 'number' },
  { id: 'c', key: 'active', label: 'Active', type: 'boolean' },
  { id: 'd', key: 'renewal', label: 'Renewal', type: 'date' },
];

describe('attribute drafts', () => {
  it('round-trips typed values and treats blanks as clearing', () => {
    const draft = toDraft(fields, { a: 'Acme', b: 3, c: false });
    expect(draft).toEqual({ a: 'Acme', b: '3', c: 'false', d: '' });
    expect(fromDraft(fields, { ...draft, a: '  ' })).toEqual({ a: null, b: 3, c: false, d: null });
  });

  it('sends unparseable numbers as text so the server can reject them', () => {
    expect(fromDraft(fields, { b: 'ten' }).b).toBe('ten');
  });
});

describe('suggestKey', () => {
  it('makes a valid merge-tag key from a label', () => {
    expect(suggestKey('Company name')).toBe('company_name');
    expect(suggestKey('2024 Plan / Tier!')).toBe('plan_tier');
    expect(suggestKey('Café')).toBe('cafe');
    expect(suggestKey('x'.repeat(60))).toHaveLength(40);
  });
});
