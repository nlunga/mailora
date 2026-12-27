import { randomBytes } from 'node:crypto';
import {
  MERGE_TAG_PATTERN,
  conditionEnd,
  conditionStart,
  isWholeMergeTag,
  mergeToken,
  type EmailBlock,
  type EmailDocument,
  type Inline,
  type MergeContext,
  type MergeField,
  type MergeFields,
  type RowCondition,
} from '@mailora/shared';

/** Most merge fields one email may use; further tags are dropped and reported. */
export const MAX_MERGE_FIELDS = 2000;

/** Decode the entities sanitize-html and the compiler emit, in one pass. */
export function decodeEntities(value: string): string {
  return value.replace(
    /&(#\d{1,7}|#x[0-9a-f]{1,6}|amp|lt|gt|quot|apos|nbsp);/gi,
    (m, e: string) => {
      const lower = e.toLowerCase();
      if (lower.startsWith('#x')) return safeCodePoint(parseInt(lower.slice(2), 16), m);
      if (lower.startsWith('#')) return safeCodePoint(parseInt(lower.slice(1), 10), m);
      return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' }[lower] ?? m;
    },
  );
}
function safeCodePoint(code: number, original: string): string {
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : original;
}

const attrEscape = (v: string) =>
  v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Replaces the author's merge tags with opaque tokens for one render and
 * records each tag's context (see `fillMergeFields`). The nonce is random per
 * render, so text an author types cannot imitate a token.
 */
export class MergeTokeniser {
  readonly nonce = randomBytes(8).toString('hex');
  readonly fields: MergeField[] = [];
  /** Rules of conditional rows, by index (see `conditional`). */
  readonly conditions: RowCondition[] = [];
  /** Set when tags had to be dropped (limit reached, or a tag in an attribute that cannot hold one). */
  dropped = 0;

  private token(name: string, fallback: string | undefined, context: MergeContext): string {
    if (this.fields.length >= MAX_MERGE_FIELDS) {
      this.dropped += 1;
      return '';
    }
    this.fields.push({ name, fallback: fallback ?? null, context });
    return mergeToken(this.nonce, this.fields.length - 1);
  }

  /** Plain text (before HTML escaping). */
  text(value: string): string {
    return value.replace(MERGE_TAG_PATTERN, (_m, name: string, fb?: string) =>
      this.token(name, fb, 'text'),
    );
  }

  /** A link: one whole tag is a URL value; tags after a scheme are URL parts. */
  href(value: string): string {
    if (isWholeMergeTag(value)) {
      return value.replace(MERGE_TAG_PATTERN, (_m, name: string, fb?: string) =>
        this.token(name, fb, 'url'),
      );
    }
    if (/^(https?:\/\/|mailto:|tel:)/i.test(value)) return this.urlParts(value);
    // Never produced by a validated document: drop any tags rather than guess.
    return this.strip(value);
  }

  /** An image source: tags only after http(s)://, as URL parts. */
  src(value: string): string {
    return /^https?:\/\//i.test(value) ? this.urlParts(value) : this.strip(value);
  }

  private urlParts(value: string): string {
    return value.replace(MERGE_TAG_PATTERN, (_m, name: string, fb?: string) =>
      this.token(name, fb, 'url-part'),
    );
  }

  private strip(value: string): string {
    if (!value.includes('{{')) return value;
    this.dropped += 1;
    return value.replace(MERGE_TAG_PATTERN, '').replace(/\{\{|\}\}/g, '');
  }

  /**
   * Sanitised HTML (well-formed, attributes double-quoted, `<` `>` `"`
   * escaped): tags in text become text tokens; in `href` they follow the link
   * rules; in `src` only URL parts; in any other attribute they are removed.
   */
  html(html: string): string {
    return html
      .split(/(<[^>]*>)/)
      .map((part) => {
        if (!part.startsWith('<')) {
          return part.replace(MERGE_TAG_PATTERN, (_m, name: string, fb?: string) =>
            this.token(name, fb === undefined ? undefined : decodeEntities(fb), 'text'),
          );
        }
        if (!part.includes('{{') && !part.includes('}}')) return part;
        return part.replace(
          /(\s)([a-z][a-z0-9-]*)="([^"]*)"/gi,
          (m, space: string, name: string, raw: string) => {
            if (!raw.includes('{{') && !raw.includes('}}')) return m;
            const value = decodeEntities(raw);
            const lower = name.toLowerCase();
            if (lower === 'href') return `${space}${name}="${attrEscape(this.href(value))}"`;
            // Tags only after http(s)://; otherwise src() removes them (and reports it).
            if (lower === 'src') return `${space}${name}="${attrEscape(this.src(value))}"`;
            return `${space}${name}="${attrEscape(this.strip(value))}"`;
          },
        );
      })
      .join('');
  }

  /**
   * Markers around a row shown only to some contacts (ADR-0026): the region
   * between them is kept or dropped for each recipient by `fillMergeFields`.
   */
  conditional(condition: RowCondition): { start: string; end: string } {
    const index = this.conditions.push(condition) - 1;
    return { start: conditionStart(this.nonce, index), end: conditionEnd(this.nonce, index) };
  }

  result(): MergeFields {
    return {
      nonce: this.nonce,
      fields: this.fields,
      ...(this.conditions.length > 0 ? { conditions: this.conditions } : {}),
    };
  }
}

function inlines(items: Inline[], t: MergeTokeniser): Inline[] {
  return items.map((i) => ({
    ...i,
    text: t.text(i.text),
    ...(i.href !== undefined ? { href: t.href(i.href) } : {}),
  }));
}

function block(b: EmailBlock, t: MergeTokeniser): EmailBlock {
  switch (b.type) {
    case 'heading':
      return { ...b, text: inlines(b.text, t) };
    case 'text':
      return {
        ...b,
        content: b.content.map((n) =>
          n.type === 'paragraph'
            ? { ...n, children: inlines(n.children, t) }
            : { ...n, items: n.items.map((it) => inlines(it, t)) },
        ),
      };
    case 'image':
      return {
        ...b,
        src: t.src(b.src),
        alt: t.text(b.alt),
        ...(b.href !== undefined ? { href: t.href(b.href) } : {}),
      };
    case 'video':
      return {
        ...b,
        thumbnailSrc: t.src(b.thumbnailSrc),
        alt: t.text(b.alt),
        href: t.href(b.href),
      };
    case 'button':
      return { ...b, label: t.text(b.label), href: t.href(b.href) };
    case 'social':
      return { ...b, items: b.items.map((i) => ({ ...i, href: t.href(i.href) })) };
    case 'menu':
      return {
        ...b,
        items: b.items.map((i) => ({ label: t.text(i.label), href: t.href(i.href) })),
      };
    case 'html': // Tokenised after sanitising (see `MergeTokeniser.html`).
    case 'divider':
    case 'spacer':
    case 'rss':
      return b;
  }
}

/** The document with every merge tag in text, links and sources replaced by a token. */
export function tokeniseDocument(doc: EmailDocument, t: MergeTokeniser): EmailDocument {
  return {
    ...doc,
    settings: { ...doc.settings, preheader: t.text(doc.settings.preheader) },
    rows: doc.rows.map((r) => ({
      ...r,
      columns: r.columns.map((c) => ({ ...c, blocks: c.blocks.map((b) => block(b, t)) })),
    })),
  };
}
