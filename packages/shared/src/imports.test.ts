import { describe, expect, it } from 'vitest';
import {
  csvCell,
  csvLine,
  importStartSchema,
  parseFieldValue,
  suggestMapping,
  validateImportRow,
  type ImportFieldDefinition,
} from './imports.js';

const PLAN = '6f1c2a3e-1b2c-4d5e-8f90-123456789abc';
const SEATS = '7a1c2a3e-1b2c-4d5e-8f90-123456789abc';
const fields = new Map<string, ImportFieldDefinition>([
  [PLAN, { id: PLAN, label: 'Plan', type: 'text' }],
  [SEATS, { id: SEATS, label: 'Seats', type: 'number' }],
]);

describe('suggestMapping', () => {
  it('maps common header names and custom fields, never twice', () => {
    expect(
      suggestMapping(
        ['E-mail Address', 'First Name', 'Surname', 'plan', 'SEATS', 'Email', 'Phone', ''],
        [
          { id: PLAN, key: 'plan', label: 'Plan' },
          { id: SEATS, key: 'seat_count', label: 'Seats' },
        ],
      ),
    ).toEqual([
      'email',
      'firstName',
      'lastName',
      `field:${PLAN}`,
      `field:${SEATS}`,
      null,
      null,
      null,
    ]);
  });
});

describe('parseFieldValue', () => {
  it('parses numbers strictly', () => {
    expect(parseFieldValue('number', ' 42 ')).toEqual({ ok: true, value: 42 });
    expect(parseFieldValue('number', '-3.5')).toEqual({ ok: true, value: -3.5 });
    for (const bad of ['1,000', '1e5', 'abc', '', '0x10', 'Infinity']) {
      expect(parseFieldValue('number', bad).ok, bad).toBe(false);
    }
  });
  it('parses booleans and ISO dates', () => {
    expect(parseFieldValue('boolean', 'Yes')).toEqual({ ok: true, value: true });
    expect(parseFieldValue('boolean', '0')).toEqual({ ok: true, value: false });
    expect(parseFieldValue('boolean', 'maybe').ok).toBe(false);
    expect(parseFieldValue('date', '2024-02-29')).toEqual({ ok: true, value: '2024-02-29' });
    expect(parseFieldValue('date', '2023-02-29').ok).toBe(false);
    expect(parseFieldValue('date', '03/04/2025').ok).toBe(false);
    expect(parseFieldValue('date', '0000-05-01').ok).toBe(false);
    expect(parseFieldValue('date', '0001-05-01').ok).toBe(true);
  });
  it('limits text', () => {
    expect(parseFieldValue('text', 'x'.repeat(500)).ok).toBe(true);
    expect(parseFieldValue('text', 'x'.repeat(501)).ok).toBe(false);
    expect(parseFieldValue('text', 'a\u0000b').ok).toBe(false);
  });
});

describe('validateImportRow', () => {
  const columns = ['email', 'firstName', null, `field:${PLAN}`, `field:${SEATS}`] as const;
  it('normalises the email and leaves blank cells out', () => {
    expect(
      validateImportRow([' Ann@Example.COM ', 'Ann', 'ignored', '', ' 3 '], columns, fields),
    ).toEqual({
      ok: true,
      email: 'ann@example.com',
      firstName: 'Ann',
      attributes: { [SEATS]: 3 },
    });
  });
  it('reports the first problem in words', () => {
    expect(validateImportRow(['', 'Ann'], columns, fields)).toEqual({
      ok: false,
      error: 'Email address is missing',
    });
    expect(validateImportRow(['nope'], columns, fields)).toEqual({
      ok: false,
      error: 'Email address is not valid',
    });
    expect(validateImportRow(['a@b.co', 'x'.repeat(101)], columns, fields)).toMatchObject({
      ok: false,
    });
    expect(validateImportRow(['a@b.co', '', '', '', 'many'], columns, fields)).toEqual({
      ok: false,
      error: 'Seats: enter a plain number, such as 42 or 3.5',
    });
  });
  it('undoes the apostrophe the problem report adds to formula-like cells', () => {
    expect(
      validateImportRow(
        ['a@b.co', "'+44 7700", '', "'=1"],
        ['email', 'firstName', null, `field:${PLAN}`],
        fields,
      ),
    ).toEqual({ ok: true, email: 'a@b.co', firstName: '+44 7700', attributes: { [PLAN]: '=1' } });
    expect(validateImportRow(['a@b.co', "'quoted"], ['email', 'firstName'], fields)).toMatchObject({
      firstName: "'quoted",
    });
  });

  it('ignores columns mapped to fields that no longer exist', () => {
    const gone = ['email', `field:${'8'.repeat(8)}-1b2c-4d5e-8f90-123456789abc`] as const;
    expect(validateImportRow(['a@b.co', 'x'], gone, fields)).toEqual({
      ok: true,
      email: 'a@b.co',
      attributes: {},
    });
  });
});

describe('importStartSchema', () => {
  it('requires one email column, unique targets and consent for subscribed', () => {
    expect(importStartSchema.safeParse({ columns: ['email', null] }).success).toBe(true);
    expect(importStartSchema.safeParse({ columns: ['firstName'] }).success).toBe(false);
    expect(importStartSchema.safeParse({ columns: ['email', 'email'] }).success).toBe(false);
    expect(importStartSchema.safeParse({ columns: ['email', 'phone'] }).success).toBe(false);
    const audienceId = PLAN;
    expect(
      importStartSchema.safeParse({ columns: ['email'], audienceId, status: 'subscribed' }).success,
    ).toBe(false);
    expect(
      importStartSchema.safeParse({
        columns: ['email'],
        audienceId,
        status: 'subscribed',
        consentAttested: true,
      }).success,
    ).toBe(true);
  });
});

describe('csvCell', () => {
  it('quotes when needed and neutralises formulas', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('two\nlines')).toBe('"two\nlines"');
    expect(csvCell(' padded')).toBe('" padded"');
    expect(csvCell('  =HYPERLINK("x")')).toBe(`"'  =HYPERLINK(""x"")"`);
    for (const f of ['=1+1', '+1', '-1', '@SUM(A1)', '\tx', '\rx', ' =1', '\n+1'])
      expect(csvCell(f).includes(`'`), f).toBe(true);
    expect(csvCell(-5)).toBe('-5');
    expect(csvCell(null)).toBe('');
    expect(csvLine(['a', 1, true, null])).toBe('a,1,true,\r\n');
  });
});
