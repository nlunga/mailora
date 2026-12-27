import { AppError } from './errors.js';

/**
 * Opaque keyset cursors. The sort key is carried exactly as PostgreSQL printed
 * it (e.g. a timestamptz with microseconds); converting through a JS Date would
 * drop precision and make pages skip or repeat rows.
 */
export function encodeCursor(key: string, id: string): string {
  return Buffer.from(JSON.stringify([key, id]), 'utf8').toString('base64url');
}

export const invalidCursor = () =>
  new AppError(
    400,
    'INVALID_CURSOR',
    'This page link is no longer valid. Start from the first page.',
  );

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** PostgreSQL text can never hold NUL; other control characters never appear in real keys. */
const CONTROL = /[\p{Cc}]/u;

/**
 * A `timestamptz::text` value as PostgreSQL prints it in ISO style,
 * e.g. `2026-12-17 18:49:12.123456+00`. Use as `decodeCursor`'s key pattern so
 * a tampered key is a 400, not a failed cast (AUD-048).
 */
export const TIMESTAMPTZ_TEXT =
  /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01]) ([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{1,6})?[+-]\d{2}(:\d{2}){0,2}$/;

/** A bigint id as text, for tables keyed by identity columns. */
export const BIGINT_ID = /^[1-9]\d{0,18}$/;

export function decodeCursor(
  cursor: string,
  keyPattern?: RegExp,
  idPattern: RegExp = UUID,
): { key: string; id: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw invalidCursor();
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length !== 2 ||
    typeof parsed[0] !== 'string' ||
    parsed[0].length > 200 ||
    CONTROL.test(parsed[0]) ||
    (keyPattern !== undefined && !keyPattern.test(parsed[0])) ||
    typeof parsed[1] !== 'string' ||
    !idPattern.test(parsed[1])
  ) {
    throw invalidCursor();
  }
  return { key: parsed[0], id: parsed[1] };
}

/** Escape LIKE/ILIKE wildcards so user search text matches literally. */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}
