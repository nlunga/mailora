import sanitizeHtml from 'sanitize-html';
import { Parser } from 'htmlparser2';
import { decodeEntities } from './merge.js';

/**
 * Sanitising for the HTML block: the only free-form markup in a design.
 * Scripts, forms, embedded content, event handlers, style sheets and
 * non-email CSS are removed. What was removed is reported so the author
 * can see why their markup changed.
 */

const TAGS = [
  'a',
  'abbr',
  'b',
  'big',
  'blockquote',
  'br',
  'center',
  'code',
  'del',
  'div',
  'em',
  'font',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'i',
  'img',
  'ins',
  'li',
  'ol',
  'p',
  'pre',
  's',
  'small',
  'span',
  'strike',
  'strong',
  'sub',
  'sup',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'u',
  'ul',
];

const COMMON_ATTRS = [
  'style',
  'align',
  'valign',
  'width',
  'height',
  'bgcolor',
  'dir',
  'title',
  'lang',
];
const ATTRS: Record<string, string[]> = {
  '*': COMMON_ATTRS,
  a: ['href', 'target', 'name', 'rel'],
  img: ['src', 'alt', 'border'],
  td: ['colspan', 'rowspan'],
  th: ['colspan', 'rowspan', 'scope'],
  table: ['border', 'cellpadding', 'cellspacing', 'role'],
  font: ['color', 'face', 'size'],
  ol: ['start', 'type'],
};

/** CSS properties that render reliably across major email clients. */
const CSS_PROPERTIES = [
  'background-color',
  'border',
  'border-bottom',
  'border-collapse',
  'border-color',
  'border-left',
  'border-radius',
  'border-right',
  'border-spacing',
  'border-style',
  'border-top',
  'border-width',
  'color',
  'direction',
  'display',
  'font',
  'font-family',
  'font-size',
  'font-style',
  'font-weight',
  'height',
  'letter-spacing',
  'line-height',
  'list-style-type',
  'margin',
  'margin-bottom',
  'margin-left',
  'margin-right',
  'margin-top',
  'max-width',
  'min-width',
  'padding',
  'padding-bottom',
  'padding-left',
  'padding-right',
  'padding-top',
  'table-layout',
  'text-align',
  'text-decoration',
  'text-indent',
  'text-transform',
  'vertical-align',
  'white-space',
  'width',
  'word-break',
];
/** Values may not load resources or run expressions. */
const SAFE_VALUE = /^(?![\s\S]*(?:url\s*\(|expression\s*\(|javascript:|@import|\\|<|>))[^;{}]*$/i;
const STYLES = Object.fromEntries(CSS_PROPERTIES.map((p) => [p, [SAFE_VALUE]]));

const allowedTags = new Set(TAGS);
const allowedCss = new Set(CSS_PROPERTIES);

export interface SanitizeReport {
  html: string;
  /** Tags and attributes removed, e.g. "<script>", "onclick". */
  removed: string[];
  /** CSS properties removed because email clients do not support them (or they are unsafe). */
  unsupportedCss: string[];
  /** Nested deeper than MAX_HTML_DEPTH: nothing is kept. */
  tooDeep: boolean;
  /** Elements in the source (counted before sanitising). */
  elements: number;
}

function attributeAllowed(tag: string, name: string): boolean {
  return ATTRS['*']!.includes(name) || (ATTRS[tag]?.includes(name) ?? false);
}

/** What sanitising will remove, for the author's benefit (not the security boundary). */
/** Deeper nesting is refused: it adds rendering cost and no email needs it. */
export const MAX_HTML_DEPTH = 32;
/** Elements allowed across all HTML blocks of one email: bounds the minifier's cost. */
export const MAX_HTML_ELEMENTS = 1500;

function inspect(html: string): {
  removed: Set<string>;
  css: Set<string>;
  tooDeep: boolean;
  elements: number;
} {
  const removed = new Set<string>();
  const css = new Set<string>();
  let depth = 0;
  let tooDeep = false;
  let elements = 0;
  const parser = new Parser(
    {
      onclosetag() {
        depth -= 1;
      },
      onopentag(name, attrs) {
        depth += 1;
        elements += 1;
        if (depth > MAX_HTML_DEPTH) tooDeep = true;
        if (!allowedTags.has(name)) {
          removed.add(`<${name}>`);
          return;
        }
        for (const [attr, value] of Object.entries(attrs)) {
          if (!attributeAllowed(name, attr)) removed.add(attr);
          if (attr === 'style') {
            for (const decl of value.split(';')) {
              const [prop, ...rest] = decl.split(':');
              const p = prop?.trim().toLowerCase();
              if (!p) continue;
              if (!allowedCss.has(p) || !SAFE_VALUE.test(rest.join(':').trim())) css.add(p);
            }
          }
          if (
            (attr === 'href' || attr === 'src') &&
            /^\s*(javascript|data|vbscript):/i.test(value)
          ) {
            removed.add(`${attr}="${value.split(':')[0]}:…"`);
          }
        }
      },
      oncomment() {
        removed.add('comments');
      },
    },
    { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true },
  );
  parser.write(html);
  parser.end();
  return { removed, css, tooDeep, elements };
}

/** A bounded pixel size, or nothing. */
function dimension(value: string | undefined, max: number): string | undefined {
  if (value === undefined || !/^\d{1,5}%?$/.test(value.trim())) return undefined;
  const v = value.trim();
  return v.endsWith('%')
    ? `${Math.min(parseInt(v, 10), 100)}%`
    : String(Math.min(parseInt(v, 10), max));
}

export function sanitizeHtmlBlock(html: string): SanitizeReport {
  const { removed, css, tooDeep, elements } = inspect(html);
  if (tooDeep) {
    return { html: '', removed: [...removed], unsupportedCss: [...css], tooDeep: true, elements };
  }
  const clean = sanitizeHtml(html, {
    allowedTags: TAGS,
    allowedAttributes: ATTRS,
    allowedSchemes: ['http', 'https', 'mailto', 'tel'],
    allowedSchemesByTag: { img: ['http', 'https'] },
    allowProtocolRelative: false,
    allowedStyles: { '*': STYLES },
    disallowedTagsMode: 'discard',
    // Links open outside the email client's frame and do not leak the opener.
    transformTags: {
      a: (tagName, attribs) => ({
        tagName,
        attribs: { ...attribs, ...(attribs.target ? { rel: 'noopener noreferrer' } : {}) },
      }),
      img: (tagName, attribs) => {
        const { width, height, ...rest } = attribs;
        const w = dimension(width, 800);
        const h = dimension(height, 2000);
        return {
          tagName,
          attribs: { ...rest, ...(w ? { width: w } : {}), ...(h ? { height: h } : {}) },
        };
      },
    },
  });
  return { html: clean, removed: [...removed], unsupportedCss: [...css], tooDeep: false, elements };
}

/** Text content of sanitised HTML, for the plain-text version. */
export function htmlToText(html: string): string {
  const withBreaks = html.replace(/<\s*(br|\/p|\/div|\/h[1-6]|\/li|\/tr)\b[^>]*>/gi, '$&\n');
  const text = sanitizeHtml(withBreaks, { allowedTags: [], allowedAttributes: {} });
  return decodeEntities(text)
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
