import {
  EMAIL_FONTS,
  escapeHtml,
  type Box,
  type EmailBlock,
  type EmailColumn,
  type EmailDocument,
  type EmailFont,
  type EmailRow,
  type Inline,
  type TextNode,
} from '@mailora/shared';

export interface MjmlOptions {
  /** The <title> of the HTML document (the subject, when known). */
  title?: string;
  lang?: string;
  /**
   * Where social icons are served from (`<base><network>.png`). Defaults to
   * MJML's icons on Mailjet's CDN.
   */
  socialIconBaseUrl?: string;
}

/** Sanitised HTML for each HTML block, keyed by block id. */
export type SanitizedHtml = ReadonlyMap<string, string>;

/** Markers around conditional rows, keyed by row id (see `MergeTokeniser.conditional`). */
export type RowMarkers = ReadonlyMap<string, { start: string; end: string }>;

const HEADING_SIZES = { 1: 32, 2: 24, 3: 20 } as const;
const MOBILE_BREAKPOINT = 480;

/**
 * Escaping for double-quoted attribute values. Single quotes are left as
 * they are: they are harmless inside double quotes, and font stacks such as
 * 'Helvetica Neue' must reach the CSS minifier as quotes, not &#39;.
 */
function attr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Colours go into CSS unquoted: insist on #rrggbb even though the schema already did. */
function hex(value: string): string {
  if (!/^#[0-9a-f]{6}$/i.test(value)) throw new Error('Invalid colour');
  return value;
}

/** One attribute, value escaped; omitted when undefined. */
function a(name: string, value: string | number | undefined | null): string {
  return value === undefined || value === null ? '' : ` ${name}="${attr(String(value))}"`;
}
const pad = (b: Box) => `${b.top}px ${b.right}px ${b.bottom}px ${b.left}px`;
const font = (key: EmailFont | undefined) => (key ? EMAIL_FONTS[key].stack : undefined);

function inlineHtml(items: Inline[], linkColor: string): string {
  return items
    .map((i) => {
      let html = escapeHtml(i.text);
      if (i.bold) html = `<strong>${html}</strong>`;
      if (i.italic) html = `<em>${html}</em>`;
      if (i.underline) html = `<u>${html}</u>`;
      if (i.strike) html = `<s>${html}</s>`;
      if (i.href) {
        html = `<a href="${attr(i.href)}" target="_blank" style="color:${hex(linkColor)};text-decoration:underline;">${html}</a>`;
      }
      return html;
    })
    .join('');
}

function richTextHtml(nodes: TextNode[], linkColor: string, gap: number): string {
  return nodes
    .map((n, idx) => {
      const margin = `margin:0 0 ${idx === nodes.length - 1 ? 0 : gap}px 0;`;
      if (n.type === 'paragraph') {
        const inner = inlineHtml(n.children, linkColor);
        return `<p style="${margin}">${inner === '' ? '&nbsp;' : inner}</p>`;
      }
      const tag = n.ordered ? 'ol' : 'ul';
      const items = n.items.map((it) => `<li>${inlineHtml(it, linkColor)}</li>`).join('');
      return `<${tag} style="${margin}padding-left:24px;">${items}</${tag}>`;
    })
    .join('');
}

export function blockToMjml(
  block: EmailBlock,
  doc: EmailDocument,
  sanitized: SanitizedHtml,
  options: MjmlOptions,
): string {
  const s = doc.settings;
  const padding = a('padding', pad(block.padding));
  switch (block.type) {
    case 'heading': {
      const size = block.fontSize ?? HEADING_SIZES[block.level];
      const color = block.color ?? s.textColor;
      const family = font(block.fontFamily ?? s.headingFontFamily ?? s.fontFamily);
      const style = [
        'margin:0',
        `font-size:${size}px`,
        `font-weight:${block.fontWeight ?? 700}`,
        `line-height:${block.lineHeight ?? 1.25}`,
        `color:${hex(color)}`,
        `font-family:${family}`,
        block.letterSpacing !== undefined ? `letter-spacing:${block.letterSpacing}px` : '',
      ]
        .filter(Boolean)
        .join(';');
      const tag = `h${block.level}`;
      return `<mj-text${a('align', block.align)}${a('color', color)}${a('font-family', family)}${padding}><${tag} style="${attr(style)}">${inlineHtml(block.text, s.linkColor) || '&nbsp;'}</${tag}></mj-text>`;
    }
    case 'text': {
      const size = block.fontSize ?? s.fontSize;
      return `<mj-text${a('align', block.align)}${a('color', block.color)}${a('font-family', font(block.fontFamily))}${a('font-size', `${size}px`)}${a('line-height', block.lineHeight)}${a('letter-spacing', block.letterSpacing !== undefined ? `${block.letterSpacing}px` : undefined)}${padding}>${richTextHtml(block.content, s.linkColor, Math.round(size * 0.75))}</mj-text>`;
    }
    case 'image':
      // An image without a source is a draft problem (reported by lint), not markup.
      if (!block.src) return '';
      return `<mj-image${a('src', block.src)}${a('alt', block.alt)}${a('href', block.href || undefined)}${a('width', block.width ? `${block.width}px` : undefined)}${a('fluid-on-mobile', block.width ? undefined : 'true')}${a('align', block.align)}${a('border-radius', block.borderRadius ? `${block.borderRadius}px` : undefined)}${padding} />`;
    case 'video':
      if (!block.thumbnailSrc) return '';
      return `<mj-image${a('src', block.thumbnailSrc)}${a('alt', block.alt)}${a('href', block.href || undefined)}${a('width', block.width ? `${block.width}px` : undefined)}${a('fluid-on-mobile', block.width ? undefined : 'true')}${a('align', block.align)}${padding} />`;
    case 'button':
      return `<mj-button${a('href', block.href || undefined)}${a('align', block.align)}${a('background-color', block.backgroundColor)}${a('color', block.textColor)}${a('border-radius', `${block.borderRadius}px`)}${a('font-size', `${block.fontSize}px`)}${a('font-weight', block.fontWeight)}${a('font-family', font(s.fontFamily))}${a('inner-padding', `${block.paddingY}px ${block.paddingX}px`)}${a('width', block.fullWidth ? '100%' : undefined)}${padding}>${escapeHtml(block.label)}</mj-button>`;
    case 'divider':
      return `<mj-divider${a('border-color', block.color)}${a('border-width', `${block.thickness}px`)}${a('border-style', block.style)}${a('width', `${block.width}%`)}${a('align', block.align)}${padding} />`;
    case 'rss': // Replaced by its posts before rendering (ADR-0029).
      return '';
    case 'spacer':
      return `<mj-spacer${a('height', `${block.height}px`)}${padding} />`;
    case 'social': {
      const items = block.items
        .filter((i) => i.href)
        .map(
          (i) =>
            `<mj-social-element${a('name', `${i.network}-noshare`)}${a('href', i.href)}${a('alt', i.network)}${a('src', options.socialIconBaseUrl ? `${options.socialIconBaseUrl}${i.network}.png` : undefined)} />`,
        )
        .join('');
      if (!items) return '';
      return `<mj-social${a('align', block.align)}${a('icon-size', `${block.iconSize}px`)} mode="horizontal"${padding}>${items}</mj-social>`;
    }
    case 'menu': {
      const color = block.color ?? s.linkColor;
      const links = block.items
        .filter((i) => i.label)
        .map((i) =>
          i.href
            ? `<a href="${attr(i.href)}" target="_blank" style="color:${hex(color)};text-decoration:none;">${escapeHtml(i.label)}</a>`
            : `<span style="color:${hex(color)};">${escapeHtml(i.label)}</span>`,
        )
        .join(`<span style="color:${hex(color)};padding:0 8px;">|</span>`);
      if (!links) return '';
      return `<mj-text${a('align', block.align)}${a('font-size', block.fontSize ? `${block.fontSize}px` : undefined)}${padding}>${links}</mj-text>`;
    }
    case 'html': {
      const html = sanitized.get(block.id) ?? '';
      if (!html.trim()) return '';
      return `<mj-text${padding}>${html}</mj-text>`;
    }
  }
}

function columnToMjml(
  column: EmailColumn,
  doc: EmailDocument,
  sanitized: SanitizedHtml,
  options: MjmlOptions,
  equalWidth: string,
): string {
  const blocks = column.blocks.map((b) => blockToMjml(b, doc, sanitized, options)).join('');
  return `<mj-column${a('width', column.width ? `${column.width}%` : equalWidth)}${a('background-color', column.backgroundColor)}${a('padding', pad(column.padding))}${a('vertical-align', column.verticalAlign)}>${blocks}</mj-column>`;
}

function rowToMjml(
  row: EmailRow,
  doc: EmailDocument,
  sanitized: SanitizedHtml,
  options: MjmlOptions,
): string {
  const equal = `${(100 / row.columns.length).toFixed(4).replace(/\.?0+$/, '')}%`;
  let columns = row.columns.map((c) => columnToMjml(c, doc, sanitized, options, equal)).join('');
  // A group keeps its columns side by side on narrow screens.
  if (!row.stackOnMobile && row.columns.length > 1) columns = `<mj-group>${columns}</mj-group>`;
  const cssClass =
    row.visibility === 'desktop'
      ? 'mlr-hide-mobile'
      : row.visibility === 'mobile'
        ? 'mlr-hide-desktop'
        : undefined;
  return `<mj-section${a('background-color', row.backgroundColor ?? doc.settings.contentBackgroundColor)}${a('full-width', row.fullWidth ? 'full-width' : undefined)}${a('padding', pad(row.padding))}${a('css-class', cssClass)}>${columns}</mj-section>`;
}

/**
 * A conditional row between its markers. The markers are Mailora's own text
 * (a random nonce and a number), never the author's, so mj-raw is safe here.
 */
function marked(section: string, marker: { start: string; end: string } | undefined): string {
  if (!marker) return section;
  return `<mj-raw>${marker.start}</mj-raw>${section}<mj-raw>${marker.end}</mj-raw>`;
}

/** The MJML source for a validated document. */
export function documentToMjml(
  doc: EmailDocument,
  sanitized: SanitizedHtml,
  options: MjmlOptions = {},
  markers: RowMarkers = new Map(),
): string {
  const s = doc.settings;
  const head = [
    options.title ? `<mj-title>${escapeHtml(options.title)}</mj-title>` : '',
    s.preheader ? `<mj-preview>${escapeHtml(s.preheader)}</mj-preview>` : '',
    `<mj-breakpoint width="${MOBILE_BREAKPOINT}px" />`,
    '<mj-attributes>',
    `<mj-all${a('font-family', font(s.fontFamily))} />`,
    `<mj-text${a('color', s.textColor)}${a('font-size', `${s.fontSize}px`)}${a('line-height', s.lineHeight)} />`,
    '</mj-attributes>',
    // Rows shown on one kind of screen only. Best effort: Outlook for Windows
    // ignores media queries and shows mobile-only rows hidden by default.
    `<mj-style>a { color: ${hex(s.linkColor)}; } .mlr-hide-desktop { display: none; mso-hide: all; max-height: 0; overflow: hidden; } @media only screen and (max-width: ${MOBILE_BREAKPOINT}px) { .mlr-hide-mobile { display: none !important; } .mlr-hide-desktop { display: block !important; max-height: none !important; overflow: visible !important; } }</mj-style>`,
  ].join('');
  const body = doc.rows
    .map((r) => marked(rowToMjml(r, doc, sanitized, options), markers.get(r.id)))
    .join('');
  return `<mjml${a('lang', options.lang ?? 'en')}><mj-head>${head}</mj-head><mj-body${a('width', `${s.width}px`)}${a('background-color', s.backgroundColor)}>${body}</mj-body></mjml>`;
}
