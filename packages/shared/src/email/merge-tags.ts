/**
 * Merge tags: `{{ name }}` or `{{ name | fallback }}` in text, links and
 * subjects. Names are lower-case paths such as `contact.first_name`. The
 * fallback is used when the contact has no value.
 *
 * Rendered HTML never carries the author's tags. The renderer replaces each
 * tag with an opaque token (`{{mlr-<nonce>-<n>}}`) and records where it sits:
 * in text, as a whole link, or inside a URL. `fillMergeFields` then inserts
 * each value escaped or validated for that place. A tag can never span markup,
 * and a value can never become markup or a `javascript:` link.
 */

import { resolveConditions, type RowCondition } from './conditions.js';

/** Fallbacks cannot contain characters that matter in markup or the tag grammar. */
export const MERGE_TAG_PATTERN =
  /\{\{\s*([a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)?)\s*(?:\|\s*([^{}|<>"`\\]{0,100}?)\s*)?\}\}/g;

/** Tags every organisation has; `contact.<custom field key>` are added per organisation. */
export const STANDARD_MERGE_TAGS = [
  'contact.email',
  'contact.first_name',
  'contact.last_name',
  'organisation.name',
  'unsubscribe_url',
] as const;

/** Tags whose value is a URL produced by Mailora, used in links. */
export const URL_MERGE_TAGS: ReadonlySet<string> = new Set(['unsubscribe_url']);

export interface MergeTagUse {
  name: string;
  fallback: string | null;
}

/** Every well-formed merge tag in a string. */
export function findMergeTags(value: string): MergeTagUse[] {
  return [...value.matchAll(MERGE_TAG_PATTERN)].map((m) => ({
    name: m[1]!,
    fallback: m[2] === undefined ? null : m[2],
  }));
}

/** `{{` or `}}` that is not part of a well-formed tag (a typo the reader would see). */
export function hasMalformedMergeTag(value: string): boolean {
  return /\{\{|\}\}/.test(value.replace(MERGE_TAG_PATTERN, ''));
}

/** The whole value is exactly one well-formed tag. */
export function isWholeMergeTag(value: string): boolean {
  const tags = findMergeTags(value);
  return tags.length === 1 && value.replace(MERGE_TAG_PATTERN, '') === '';
}

/** The tags known for an organisation, given its custom field keys. */
export function knownMergeTags(customFieldKeys: Iterable<string>): Set<string> {
  const known = new Set<string>(STANDARD_MERGE_TAGS);
  for (const key of customFieldKeys) known.add(`contact.${key}`);
  return known;
}

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]!);
}

/** Same characters as NO_CONTROL_CHARACTERS rejects in schemas. */
const CONTROL_CHARACTERS = /[\p{Cc}\p{Zl}\p{Zp}]/gu;

/**
 * An absolute link Mailora will put in an href: http(s) with a host, mailto
 * or tel, without quotes, spaces, angle brackets or control characters.
 */
export function isSafeAbsoluteUrl(value: string): boolean {
  if (value.length > 2000 || /[\s"'<>`\\]/.test(value)) return false;
  if (value.replace(CONTROL_CHARACTERS, '') !== value) return false;
  if (/^(mailto|tel):./i.test(value)) return true;
  return /^https?:\/\/[^/?#:@]+/i.test(value);
}

/** Where a merge tag sits in the rendered email; decides how its value is inserted. */
export type MergeContext = 'text' | 'url' | 'url-part';

export interface MergeField {
  name: string;
  fallback: string | null;
  context: MergeContext;
}

/** The merge fields of one render: tokens are `{{mlr-<nonce>-<index>}}`. */
export interface MergeFields {
  nonce: string;
  fields: MergeField[];
  /**
   * Rules of the conditional rows, by index: regions between
   * `{{mlr-<nonce>-if<n>}}` and `{{mlr-<nonce>-fi<n>}}` (ADR-0026). Absent in
   * renders from before conditional content.
   */
  conditions?: RowCondition[];
}

export function mergeToken(nonce: string, index: number): string {
  return `{{mlr-${nonce}-${index}}}`;
}

export type MergeValues = Readonly<Record<string, string | null | undefined>>;

function valueFor(field: MergeField, values: MergeValues): string {
  const v = values[field.name];
  return v !== undefined && v !== null && v !== '' ? v : (field.fallback ?? '');
}

/**
 * Insert values into rendered output (HTML or plain text). Text is
 * HTML-escaped (in HTML) or stripped of control characters (in text). A
 * whole link must be a safe absolute URL, or it becomes empty. A value inside
 * a URL is percent-encoded.
 *
 * Single pass: inserted values are never scanned again, so a value that
 * looks like a token stays literal. Fill each rendered output once; never
 * fill output that has already been filled.
 */
export function fillMergeFields(
  content: string,
  merge: MergeFields,
  values: MergeValues,
  format: 'html' | 'text',
): string {
  if (!/^[0-9a-f]{16}$/.test(merge.nonce)) throw new Error('Invalid merge nonce');
  // Conditional rows first, on the render as it was: values are inserted
  // afterwards and never scanned for markers.
  let resolved = resolveConditions(content, merge.nonce, merge.conditions, values);
  // A dropped row leaves its blank lines behind in plain text.
  if (format === 'text' && merge.conditions?.length) {
    resolved = resolved.replace(/\n{3,}/g, '\n\n').trim();
  }
  const token = new RegExp(`\\{\\{mlr-${merge.nonce}-(\\d{1,5})\\}\\}`, 'g');
  return resolved.replace(token, (_m, index: string) => {
    const field = merge.fields[Number(index)];
    if (!field) return '';
    const raw = valueFor(field, values);
    let out: string;
    if (field.context === 'url') {
      const fallback = field.fallback ?? '';
      out = isSafeAbsoluteUrl(raw) ? raw : isSafeAbsoluteUrl(fallback) ? fallback : '';
    } else if (field.context === 'url-part') {
      out = encodeURIComponent(raw);
    } else {
      out = raw.replace(CONTROL_CHARACTERS, ' ');
    }
    return format === 'html' ? escapeHtml(out) : out;
  });
}

/**
 * Personalise a plain-text value such as a subject line. Control characters
 * (including line breaks, which would split a mail header) become spaces.
 */
export function personaliseText(value: string, values: MergeValues): string {
  return value
    .replace(MERGE_TAG_PATTERN, (_m, name: string, fallback?: string) =>
      valueFor({ name, fallback: fallback ?? null, context: 'text' }, values),
    )
    .replace(CONTROL_CHARACTERS, ' ');
}

/**
 * Turn rendered output back into a template with ordinary merge tags
 * (`{{contact.first_name|there}}`), for export to other tools. Names and
 * fallbacks come from the render's own record and are restricted by the tag
 * grammar; fallbacks are still HTML-escaped in HTML output.
 */
export function restoreMergeTags(
  content: string,
  merge: MergeFields,
  format: 'html' | 'text',
): string {
  if (!/^[0-9a-f]{16}$/.test(merge.nonce)) throw new Error('Invalid merge nonce');
  // Other tools cannot carry the rules: every conditional row is kept.
  const resolved = resolveConditions(content, merge.nonce, merge.conditions, null);
  const token = new RegExp(`\\{\\{mlr-${merge.nonce}-(\\d{1,5})\\}\\}`, 'g');
  return resolved.replace(token, (_m, index: string) => {
    const field = merge.fields[Number(index)];
    if (!field || !/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)?$/.test(field.name)) return '';
    if (field.fallback === null) return `{{${field.name}}}`;
    const fallback = field.fallback.replace(/[{}|]/g, '').replace(CONTROL_CHARACTERS, ' ');
    return `{{${field.name}|${format === 'html' ? escapeHtml(fallback) : fallback}}}`;
  });
}
