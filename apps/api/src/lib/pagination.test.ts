import { describe, expect, it } from 'vitest';
import { decodeCursor, encodeCursor, escapeLike } from './pagination.js';

describe('keyset cursors', () => {
  it('round-trips the exact sort key and id', () => {
    const id = '0b0f6f8e-6f2b-4b7a-9c39-2d1f1b7c9a10';
    const key = '2026-12-17 10:11:12.123456+00';
    expect(decodeCursor(encodeCursor(key, id))).toEqual({ key, id });
  });

  it.each([
    '',
    'not-base64!',
    Buffer.from('{"a":1}').toString('base64url'),
    Buffer.from('["x","not-a-uuid"]').toString('base64url'),
  ])('rejects malformed cursor %#', (cursor) => {
    expect(() => decodeCursor(cursor)).toThrow(/no longer valid/);
  });
});

describe('escapeLike', () => {
  it('escapes wildcards and the escape character', () => {
    expect(escapeLike('50%_off\\')).toBe('50\\%\\_off\\\\');
  });
});
