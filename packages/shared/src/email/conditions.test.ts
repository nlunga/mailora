import { describe, expect, it } from 'vitest';
import {
  conditionEnd,
  conditionHolds,
  conditionStart,
  describeCondition,
  resolveConditions,
  rowConditionSchema,
  type RowCondition,
} from './conditions.js';
import { fillMergeFields, mergeToken, restoreMergeTags, type MergeFields } from './merge-tags.js';
import { rowSchema } from './document.js';
import { savedRowSchema } from './sections.js';
import { customFieldKeySchema } from '../schemas/contacts.js';
import { starterDocument } from './starter.js';
import { lintEmailDocument } from './lint.js';
import { knownMergeTags } from './merge-tags.js';

const nonce = '0123456789abcdef';
const pro: RowCondition = {
  match: 'all',
  rules: [{ field: 'contact.plan', op: 'is', value: 'Pro' }],
};

describe('row conditions', () => {
  it('compares without case or surrounding spaces, with each operator', () => {
    const v = { 'contact.plan': ' pro ', 'contact.city': 'Cape Town', 'contact.empty': '' };
    const holds = (field: string, op: string, value = '') =>
      conditionHolds(rowConditionSchema.parse({ rules: [{ field, op, value }] }), v);
    expect(holds('contact.plan', 'is', 'PRO')).toBe(true);
    expect(holds('contact.plan', 'is_not', 'Pro')).toBe(false);
    expect(holds('contact.missing', 'is_not', 'Pro')).toBe(true);
    expect(holds('contact.city', 'contains', 'town')).toBe(true);
    expect(holds('contact.city', 'not_contains', 'town')).toBe(false);
    expect(holds('contact.empty', 'is_set')).toBe(false);
    expect(holds('contact.missing', 'is_not_set')).toBe(true);
    expect(holds('contact.city', 'is_set')).toBe(true);
  });

  it('matches all or any rules', () => {
    const rules = [
      { field: 'contact.plan', op: 'is', value: 'pro' },
      { field: 'contact.city', op: 'is', value: 'Durban' },
    ];
    const v = { 'contact.plan': 'Pro', 'contact.city': 'Cape Town' };
    expect(conditionHolds(rowConditionSchema.parse({ match: 'all', rules }), v)).toBe(false);
    expect(conditionHolds(rowConditionSchema.parse({ match: 'any', rules }), v)).toBe(true);
  });

  it('refuses rules on anything but contact fields, without a needed value, or too many', () => {
    const bad = (rules: unknown[]) => rowConditionSchema.safeParse({ rules }).success;
    expect(bad([{ field: 'organisation.name', op: 'is', value: 'x' }])).toBe(false);
    expect(bad([{ field: 'unsubscribe_url', op: 'is_set' }])).toBe(false);
    // Allowed while drafting; the linter reports it (blocking sending).
    expect(bad([{ field: 'contact.plan', op: 'is', value: '' }])).toBe(true);
    expect(bad([{ field: 'contact.plan', op: 'is', value: 'a\u0000b' }])).toBe(false);
    expect(bad([])).toBe(false);
    expect(bad(Array.from({ length: 6 }, () => ({ field: 'contact.plan', op: 'is_set' })))).toBe(
      false,
    );
    expect(bad([{ field: 'contact.plan', op: 'is_set' }])).toBe(true);
    // On a row, optional.
    const row = starterDocument().rows[0]!;
    expect(rowSchema.safeParse(row).success).toBe(true);
    expect(rowSchema.safeParse({ ...row, showIf: pro }).success).toBe(true);
    expect(rowSchema.safeParse({ ...row, showIf: { rules: [] } }).success).toBe(false);
  });

  it('keeps or drops regions for each recipient, and drops a region with a missing rule', () => {
    const html = `<p>a</p>${conditionStart(nonce, 0)}<p>pro only</p>${conditionEnd(nonce, 0)}${conditionStart(nonce, 1)}<p>lost rule</p>${conditionEnd(nonce, 1)}<p>z</p>`;
    expect(resolveConditions(html, nonce, [pro], { 'contact.plan': 'Pro' })).toBe(
      '<p>a</p><p>pro only</p><p>z</p>',
    );
    expect(resolveConditions(html, nonce, [pro], { 'contact.plan': 'Free' })).toBe(
      '<p>a</p><p>z</p>',
    );
    // Previews and exports keep every row.
    expect(resolveConditions(html, nonce, [pro], null)).toBe(
      '<p>a</p><p>pro only</p><p>lost rule</p><p>z</p>',
    );
    // Markers of another render, or without a partner, are not regions; stray ones go.
    const other = `${conditionStart('ffffffffffffffff', 0)}x${conditionEnd('ffffffffffffffff', 0)}`;
    expect(resolveConditions(other, nonce, [pro], {})).toBe(other);
    expect(resolveConditions(`${conditionStart(nonce, 0)}x`, nonce, [pro], {})).toBe('x');
    expect(() => resolveConditions('', 'nope', [], {})).toThrow();
  });

  it('resolves before values go in, so a contact cannot add or hide a region', () => {
    const merge: MergeFields = {
      nonce,
      fields: [{ name: 'contact.first_name', fallback: null, context: 'text' }],
      conditions: [pro],
    };
    const html = `${mergeToken(nonce, 0)}${conditionStart(nonce, 0)}secret${conditionEnd(nonce, 0)}`;
    // A name that looks like a marker stays literal text, and the region still follows the rule.
    const sneaky = `${conditionEnd(nonce, 0)}${conditionStart(nonce, 0)}`;
    const out = fillMergeFields(
      html,
      merge,
      { 'contact.first_name': sneaky, 'contact.plan': 'Free' },
      'html',
    );
    expect(out).toBe(sneaky);
    expect(out).not.toContain('secret');
    // Plain text: no run of blank lines where a row was.
    const text = `Hello\n\n${conditionStart(nonce, 0)}Pro news${conditionEnd(nonce, 0)}\n\nBye`;
    expect(fillMergeFields(text, merge, {}, 'text')).toBe('Hello\n\nBye');
    // An export keeps every row, without markers.
    expect(restoreMergeTags(html, merge, 'html')).toBe('{{contact.first_name}}secret');
  });

  it('says a rule in words', () => {
    const c = rowConditionSchema.parse({
      match: 'any',
      rules: [
        { field: 'contact.plan', op: 'is', value: 'Pro' },
        { field: 'contact.city', op: 'is_set' },
      ],
    });
    expect(describeCondition(c, (f) => (f === 'contact.plan' ? 'Plan' : 'City'))).toBe(
      'Plan is “Pro” or City has a value',
    );
  });

  it('lints rules on unknown fields and rules missing a value', () => {
    const doc = starterDocument();
    doc.rows[0]!.showIf = {
      match: 'all',
      rules: [
        { field: 'contact.plan', op: 'is', value: '' },
        { field: 'contact.first_name', op: 'is_set', value: '' },
      ],
    };
    const codes = lintEmailDocument(doc, { mergeTags: knownMergeTags([]) })
      .filter((i) => i.rowId === doc.rows[0]!.id && i.code.startsWith('CONDITION_'))
      .map((i) => i.code)
      .sort();
    expect(codes).toEqual(['CONDITION_FIELD_UNKNOWN', 'CONDITION_VALUE_MISSING']);
    // A value of only spaces is no value.
    doc.rows[0]!.showIf.rules = [{ field: 'contact.first_name', op: 'is', value: '   ' }];
    expect(lintEmailDocument(doc, { mergeTags: knownMergeTags([]) }).map((i) => i.code)).toContain(
      'CONDITION_VALUE_MISSING',
    );
  });

  it('wants the unsubscribe link in a section everyone gets, and warns when every section is conditional', () => {
    const tags = { mergeTags: knownMergeTags(['plan']) };
    const codes = (doc: ReturnType<typeof starterDocument>) =>
      lintEmailDocument(doc, tags).map((i) => i.code);
    const doc = starterDocument();
    expect(codes(doc)).not.toContain('UNSUBSCRIBE_MISSING');
    const footer = doc.rows.at(-1)!;
    footer.showIf = pro;
    const issue = lintEmailDocument(doc, tags).find((i) => i.code === 'UNSUBSCRIBE_MISSING');
    expect(issue?.message).toMatch(/section everyone sees/);
    expect(codes(doc)).not.toContain('ALL_SECTIONS_CONDITIONAL');
    for (const row of doc.rows) row.showIf = pro;
    expect(codes(doc)).toContain('ALL_SECTIONS_CONDITIONAL');
  });

  it('keeps rules out of saved sections and the standard keys out of custom fields', () => {
    const row = { ...starterDocument().rows[0]!, showIf: pro };
    expect(savedRowSchema.parse(row)).not.toHaveProperty('showIf');
    for (const key of ['email', 'first_name', 'last_name']) {
      expect(customFieldKeySchema.safeParse(key).success).toBe(false);
    }
    expect(customFieldKeySchema.safeParse('plan').success).toBe(true);
  });
});
