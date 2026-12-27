import { createRequire } from 'node:module';
import {
  EMAIL_LIMITS,
  emailDocumentSchema,
  lintEmailDocument,
  type EmailDocumentInput,
  type EmailIssue,
  type MergeField,
  type MergeFields,
  documentHasRss,
  expandRssBlocks,
  SAMPLE_RSS_ITEMS,
} from '@mailora/shared';
import { MAX_MERGE_FIELDS, MergeTokeniser, tokeniseDocument } from './merge.js';
import { documentToText } from './plain-text.js';
import { MAX_HTML_DEPTH, MAX_HTML_ELEMENTS, sanitizeHtmlBlock } from './sanitize.js';
import { documentToMjml, type MjmlOptions } from './to-mjml.js';

export interface RenderOptions extends MjmlOptions {
  /** Merge tags the organisation can use; when given, design problems are linted too. */
  mergeTags?: ReadonlySet<string>;
}

export interface RenderResult {
  html: string;
  text: string;
  /** Lint, sanitising and compatibility findings. */
  issues: EmailIssue[];
  /** Size of the HTML in bytes (Gmail clips above EMAIL_LIMITS.clipBytes). */
  sizeBytes: number;
  /** The merge tokens in `html` and `text`; fill them with `fillMergeFields`. */
  merge: MergeFields;
}

// The parts of MJML 5's API used here (it ships no types).
interface MjmlResult {
  html: string;
  errors: { line: number; message: string; tagName: string }[];
}
interface CoreOptions {
  presets: unknown[];
  validationLevel: 'strict' | 'soft' | 'skip';
  minify: boolean;
  keepComments: boolean;
  fonts: Record<string, string>;
  ignoreIncludes: boolean;
}
// MJML is CommonJS; loaded lazily because it costs tens of megabytes.
type Mjml2Html = (source: string, options?: CoreOptions) => MjmlResult | Promise<MjmlResult>;
let mjml: { compile: Mjml2Html; preset: unknown } | undefined;
function loadMjml() {
  if (!mjml) {
    const require = createRequire(import.meta.url);
    const core = require('mjml-core') as { default?: Mjml2Html } & Mjml2Html;
    const preset = require('mjml-preset-core') as { default?: unknown };
    mjml = { compile: core.default ?? core, preset: preset.default ?? preset };
  }
  return mjml;
}

/**
 * Merge tags as they appear after sanitising (entities decoded): unknown
 * names, and leftover braces that would reach recipients as literal text.
 * Issues lint already raised for the raw HTML are not repeated.
 */
function reportHtmlMergeTags(
  issues: EmailIssue[],
  fields: readonly MergeField[],
  html: string,
  known: ReadonlySet<string> | undefined,
  where: { rowId: string; columnId: string; blockId: string },
) {
  const add = (code: string, message: string) => {
    if (
      !issues.some((i) => i.code === code && i.message === message && i.blockId === where.blockId)
    ) {
      issues.push({ severity: 'error', code, message, ...where });
    }
  };
  if (known) {
    for (const f of fields) {
      if (!known.has(f.name)) add('MERGE_TAG_UNKNOWN', `Unknown merge tag {{${f.name}}}`);
    }
  }
  const withoutTokens = html.replace(/\{\{mlr-[0-9a-f]{16}-\d+\}\}/g, '');
  if (/\{\{|\}\}/.test(withoutTokens)) {
    add(
      'MERGE_TAG_MALFORMED',
      'A merge tag is not written correctly; use {{ name }} or {{ name | fallback }}',
    );
  }
}

/**
 * Render a validated document to responsive HTML and plain text. CPU-bound:
 * call it through a `RenderPool` from request handlers, never directly.
 */
export async function renderEmailDocument(
  input: EmailDocumentInput,
  options: RenderOptions = {},
): Promise<RenderResult> {
  // Never trust the caller (or stored JSON) to have validated: every value
  // that reaches markup depends on the schema's constraints.
  const parsed = emailDocumentSchema.parse(input);
  // An RSS campaign's email (ADR-0029) is previewed with sample posts; each
  // issue is sent with its own posts in place of the block.
  const doc = documentHasRss(parsed) ? expandRssBlocks(parsed, SAMPLE_RSS_ITEMS) : parsed;
  const issues: EmailIssue[] = options.mergeTags
    ? lintEmailDocument(doc, {
        mergeTags: options.mergeTags,
        ...(options.title !== undefined ? { subject: options.title } : {}),
      })
    : [];
  const tokens = new MergeTokeniser();

  const sanitized = new Map<string, string>();
  let htmlElements = 0;
  for (const row of doc.rows) {
    for (const column of row.columns) {
      for (const block of column.blocks) {
        if (block.type !== 'html') continue;
        const report = sanitizeHtmlBlock(block.html);
        const where = { rowId: row.id, columnId: column.id, blockId: block.id };
        htmlElements += report.elements;
        if (htmlElements > MAX_HTML_ELEMENTS) {
          sanitized.set(block.id, '');
          issues.push({
            severity: 'error',
            code: 'HTML_TOO_LARGE',
            message: `The HTML blocks in this email have more than ${MAX_HTML_ELEMENTS} elements in all, so this one was left out`,
            ...where,
          });
          continue;
        }
        const before = tokens.fields.length;
        const html = tokens.html(report.html);
        sanitized.set(block.id, html);
        // Lint saw the raw HTML; sanitising decodes entities, so check what will be sent.
        reportHtmlMergeTags(issues, tokens.fields.slice(before), html, options.mergeTags, where);
        if (report.tooDeep) {
          issues.push({
            severity: 'error',
            code: 'HTML_TOO_DEEP',
            message: `This HTML is nested more than ${MAX_HTML_DEPTH} levels deep, so it was left out`,
            ...where,
          });
        }
        if (report.removed.length > 0) {
          issues.push({
            severity: 'warning',
            code: 'HTML_SANITIZED',
            message: `Removed from the HTML because email clients block it or it is unsafe: ${report.removed.join(', ')}`,
            ...where,
          });
        }
        if (report.unsupportedCss.length > 0) {
          issues.push({
            severity: 'warning',
            code: 'HTML_UNSUPPORTED_CSS',
            message: `Removed CSS that many email clients do not support: ${report.unsupportedCss.join(', ')}`,
            ...where,
          });
        }
      }
    }
  }

  const tokenised = tokeniseDocument(doc, tokens);
  const markers = new Map<string, { start: string; end: string }>();
  for (const row of doc.rows) {
    if (row.showIf) markers.set(row.id, tokens.conditional(row.showIf));
  }
  const mjmlOptions = {
    ...options,
    ...(options.title !== undefined ? { title: tokens.text(options.title) } : {}),
  };
  if (tokens.dropped > 0) {
    issues.push({
      severity: 'warning',
      code: 'MERGE_TAG_DROPPED',
      message:
        'Some merge tags were removed: they are only allowed in text, links and image addresses (and at most ' +
        `${MAX_MERGE_FIELDS} per email)`,
    });
  }

  const { compile, preset } = loadMjml();
  const result = await compile(documentToMjml(tokenised, sanitized, mjmlOptions, markers), {
    presets: [preset],
    validationLevel: 'soft',
    minify: true,
    keepComments: false,
    // No web-font <link>s: they slow rendering and leak opens to third parties.
    fonts: {},
    // <mj-include> reads files from disk. MJML 5 ignores it by default and the
    // compiler never emits it; this keeps it off if a default ever changes.
    ignoreIncludes: true,
  });
  for (const e of result.errors) {
    issues.push({
      severity: 'error',
      code: 'RENDER_INVALID',
      message: `The email markup is invalid (${e.tagName}: ${e.message})`,
    });
  }
  const sizeBytes = Buffer.byteLength(result.html, 'utf8');
  if (sizeBytes > EMAIL_LIMITS.clipBytes) {
    issues.push({
      severity: 'warning',
      code: 'SIZE_CLIPPED',
      message: `The email is ${Math.round(sizeBytes / 1024)} KB; Gmail hides everything after ${Math.round(EMAIL_LIMITS.clipBytes / 1024)} KB behind a link`,
    });
  }
  return {
    html: result.html,
    text: documentToText(tokenised, sanitized, markers),
    issues,
    sizeBytes,
    merge: tokens.result(),
  };
}
