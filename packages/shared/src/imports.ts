/**
 * CSV contact import: vocabulary, column-mapping suggestions and the row
 * validator. The API's import job and the web preview use the same validator,
 * so the preview shows exactly what the import will do with each value.
 */
import { z } from 'zod';
import type { CustomFieldType } from './contacts.js';
import { NO_CONTROL_CHARACTERS, emailSchema } from './schemas/auth.js';

export const IMPORT_STATUSES = [
  'uploading',
  'uploaded',
  'queued',
  'processing',
  'completed',
  'failed',
  'cancelled',
] as const;
export type ImportStatus = (typeof IMPORT_STATUSES)[number];

export const IMPORT_STATUS_LABELS: Record<ImportStatus, string> = {
  uploading: 'Uploading',
  uploaded: 'Waiting for column mapping',
  queued: 'Queued',
  processing: 'Importing',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

/** Statuses in which an import still holds work (counted against the per-organisation cap). */
export const OPEN_IMPORT_STATUSES = ['uploading', 'uploaded', 'queued', 'processing'] as const;

/**
 * What happened to each data row. `unchanged` is an existing contact whose
 * fields were not changed (it may still have been added to the audience or tagged).
 */
export const IMPORT_ROW_OUTCOMES = [
  'created',
  'updated',
  'unchanged',
  'skipped',
  'failed',
] as const;
export type ImportRowOutcome = (typeof IMPORT_ROW_OUTCOMES)[number];

export const IMPORT_LIMITS = {
  /** Columns per file. */
  maxColumns: 100,
  /** Characters per cell; longer cells make the upload fail (protects the staging table). */
  maxCellLength: 2_000,
  /** Characters per header cell. */
  maxHeaderLength: 200,
  /** Unfinished imports (uploaded, queued or processing) per organisation. */
  maxOpenImports: 5,
  /** Tags an import may apply. */
  maxTags: 20,
  /** Rows shown in the mapping preview. */
  previewRows: 5,
  /** Days the row data (for the error report) is kept after an import ends. */
  rowRetentionDays: 7,
  /** Hours an upload may wait for its column mapping before it is discarded. */
  unstartedRetentionHours: 24,
} as const;

/** A column's destination: a contact property, a custom field, or nothing (null). */
export type ImportTarget = 'email' | 'firstName' | 'lastName' | `field:${string}`;

export const importTargetSchema = z.union([
  z.enum(['email', 'firstName', 'lastName']),
  z.templateLiteral(['field:', z.uuid()]),
]);

export const importStartSchema = z
  .object({
    /** One entry per CSV column, in order: where its values go, or null to ignore it. */
    columns: z.array(importTargetSchema.nullable()).min(1).max(IMPORT_LIMITS.maxColumns),
    audienceId: z.uuid().nullable().default(null),
    /** Status for people newly added to the audience. Existing memberships are never changed. */
    status: z.enum(['subscribed', 'pending']).default('pending'),
    consentAttested: z.boolean().default(false),
    tagIds: z
      .array(z.uuid())
      .max(IMPORT_LIMITS.maxTags)
      .default([])
      .transform((ids) => [...new Set(ids)]),
    /** Overwrite names and custom fields of contacts that already exist (blank cells never clear). */
    updateExisting: z.boolean().default(false),
  })
  .superRefine((v, ctx) => {
    const used = v.columns.filter((c): c is ImportTarget => c !== null);
    if (!used.includes('email')) {
      ctx.addIssue({ code: 'custom', path: ['columns'], message: 'Choose the email column' });
    }
    if (new Set(used).size !== used.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['columns'],
        message: 'Map each contact property to one column only',
      });
    }
    if (v.audienceId && v.status === 'subscribed' && !v.consentAttested) {
      ctx.addIssue({
        code: 'custom',
        path: ['consentAttested'],
        message: 'Confirm you have permission to email these people',
      });
    }
  });
export type ImportStartInput = z.input<typeof importStartSchema>;

// ---- Mapping suggestions -----------------------------------------------------

const normaliseHeader = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, '');

const HEADER_ALIASES: Record<'email' | 'firstName' | 'lastName', string[]> = {
  email: ['email', 'emailaddress', 'mail', 'emailid', 'e'],
  firstName: ['firstname', 'first', 'givenname', 'fname', 'forename'],
  lastName: ['lastname', 'last', 'surname', 'familyname', 'lname'],
};

/**
 * Guess a target for each header: built-in properties by common names, custom
 * fields by key or label. Never maps two columns to the same target.
 */
export function suggestMapping(
  headers: readonly string[],
  fields: ReadonlyArray<{ id: string; key: string; label: string }>,
): Array<ImportTarget | null> {
  const taken = new Set<ImportTarget>();
  return headers.map((header) => {
    const h = normaliseHeader(header);
    if (!h) return null;
    let target: ImportTarget | null = null;
    for (const [property, aliases] of Object.entries(HEADER_ALIASES)) {
      if (aliases.includes(h)) target = property as ImportTarget;
    }
    if (!target) {
      const field = fields.find(
        (f) => normaliseHeader(f.key) === h || normaliseHeader(f.label) === h,
      );
      if (field) target = `field:${field.id}`;
    }
    if (!target || taken.has(target)) return null;
    taken.add(target);
    return target;
  });
}

// ---- Row validation ----------------------------------------------------------

// No year 0000 (PostgreSQL has no year 0), as `isIsoDate`.
const DATE = /^(?!0000)\d{4}-\d{2}-\d{2}$/;
const NUMBER = /^[+-]?(\d+(\.\d+)?|\.\d+)$/;
const TRUE_WORDS = new Set(['true', 'yes', 'y', '1']);
const FALSE_WORDS = new Set(['false', 'no', 'n', '0']);

/**
 * A CSV cell as a custom field value. Strict on purpose: dates must be
 * YYYY-MM-DD (03/04/2025 is ambiguous), numbers plain digits with an optional
 * decimal point (no thousands separators).
 */
export function parseFieldValue(
  type: CustomFieldType,
  raw: string,
): { ok: true; value: string | number | boolean } | { ok: false } {
  const v = raw.trim();
  switch (type) {
    case 'text':
      return v.length <= 500 && NO_CONTROL_CHARACTERS.test(v)
        ? { ok: true, value: v }
        : { ok: false };
    case 'number': {
      if (!NUMBER.test(v)) return { ok: false };
      const n = Number(v);
      return Number.isFinite(n) ? { ok: true, value: n } : { ok: false };
    }
    case 'boolean': {
      const w = v.toLowerCase();
      if (TRUE_WORDS.has(w)) return { ok: true, value: true };
      if (FALSE_WORDS.has(w)) return { ok: true, value: false };
      return { ok: false };
    }
    case 'date': {
      if (!DATE.test(v)) return { ok: false };
      const d = new Date(`${v}T00:00:00Z`);
      return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v)
        ? { ok: true, value: v }
        : { ok: false };
    }
  }
}

export interface ImportFieldDefinition {
  id: string;
  label: string;
  type: CustomFieldType;
}

export interface ValidImportRow {
  ok: true;
  email: string;
  /** Present only when the column is mapped and the cell is not blank. */
  firstName?: string;
  lastName?: string;
  /** Custom field values keyed by field id; blank cells are left out. */
  attributes: Record<string, string | number | boolean>;
}
export type ImportRowResult = ValidImportRow | { ok: false; error: string };

const NAME_MAX = 100;

/**
 * Turn one CSV row into contact values using the column mapping. Blank cells
 * are left out (an import never clears existing data). Columns mapped to a
 * field that no longer exists are ignored. Returns the first problem found.
 */
export function validateImportRow(
  values: readonly string[],
  columns: ReadonlyArray<ImportTarget | null>,
  fields: ReadonlyMap<string, ImportFieldDefinition>,
): ImportRowResult {
  let email: string | undefined;
  const row: Omit<ValidImportRow, 'ok' | 'email'> = { attributes: {} };
  for (let i = 0; i < columns.length; i += 1) {
    const target = columns[i];
    if (!target) continue;
    // Undo the apostrophe csvCell adds to formula-like cells, so a corrected
    // problem report can be imported without changing values like +44 7700….
    const cell = (values[i] ?? '').trim().replace(/^'(?=[=+\-@\t\r])/, '');
    if (target === 'email') {
      if (!cell) return { ok: false, error: 'Email address is missing' };
      const parsed = emailSchema.safeParse(cell);
      if (!parsed.success) return { ok: false, error: 'Email address is not valid' };
      email = parsed.data;
      continue;
    }
    if (!cell) continue;
    if (target === 'firstName' || target === 'lastName') {
      const label = target === 'firstName' ? 'First name' : 'Last name';
      if (cell.length > NAME_MAX)
        return { ok: false, error: `${label} is longer than ${NAME_MAX} characters` };
      if (!NO_CONTROL_CHARACTERS.test(cell))
        return { ok: false, error: `${label} contains control characters` };
      row[target] = cell;
      continue;
    }
    const field = fields.get(target.slice('field:'.length));
    if (!field) continue;
    const parsed = parseFieldValue(field.type, cell);
    if (!parsed.ok) return { ok: false, error: `${field.label}: ${FIELD_HINTS[field.type]}` };
    row.attributes[field.id] = parsed.value;
  }
  if (email === undefined) return { ok: false, error: 'Email address is missing' };
  return { ok: true, email, ...row };
}

const FIELD_HINTS: Record<CustomFieldType, string> = {
  text: 'use at most 500 characters, without control characters',
  number: 'enter a plain number, such as 42 or 3.5',
  boolean: 'enter yes or no (or true/false, 1/0)',
  date: 'enter a date as YYYY-MM-DD',
};

// ---- CSV output --------------------------------------------------------------

/**
 * One CSV cell, quoted as RFC 4180 requires, with spreadsheet formula
 * injection neutralised: a cell starting with = + - @ tab or carriage return
 * gets a leading apostrophe so Excel and Sheets show it as text (OWASP CSV
 * injection guidance).
 */
export function csvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '';
  let s = String(value);
  // Also after leading spaces, which some spreadsheet apps skip before a formula.
  if (typeof value === 'string' && /^(?:\s*[=+\-@]|[\t\r])/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}

export function csvLine(
  cells: ReadonlyArray<string | number | boolean | null | undefined>,
): string {
  return `${cells.map(csvCell).join(',')}\r\n`;
}
