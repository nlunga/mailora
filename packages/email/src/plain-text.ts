import type { EmailBlock, EmailDocument, Inline, TextNode } from '@mailora/shared';
import { htmlToText } from './sanitize.js';
import type { RowMarkers, SanitizedHtml } from './to-mjml.js';

const NETWORK_LABELS: Record<string, string> = {
  facebook: 'Facebook',
  x: 'X',
  instagram: 'Instagram',
  linkedin: 'LinkedIn',
  youtube: 'YouTube',
  pinterest: 'Pinterest',
  github: 'GitHub',
  web: 'Website',
};

function inlineText(items: Inline[]): string {
  return items
    .map((i) => (i.href && i.href !== i.text.trim() ? `${i.text} (${i.href})` : i.text))
    .join('');
}

function nodesText(nodes: TextNode[]): string {
  return nodes
    .map((n) =>
      n.type === 'paragraph'
        ? inlineText(n.children)
        : n.items.map((it, i) => `${n.ordered ? `${i + 1}.` : '-'} ${inlineText(it)}`).join('\n'),
    )
    .join('\n\n');
}

function blockText(block: EmailBlock, sanitized: SanitizedHtml): string {
  switch (block.type) {
    case 'heading':
      return inlineText(block.text);
    case 'text':
      return nodesText(block.content);
    case 'image':
      if (!block.src) return '';
      return block.href
        ? `${block.alt || 'Image'}: ${block.href}`
        : block.alt
          ? `[${block.alt}]`
          : '';
    case 'video':
      return block.href ? `${block.alt || 'Watch the video'}: ${block.href}` : '';
    case 'button':
      return block.href ? `${block.label}: ${block.href}` : block.label;
    case 'divider':
      return '----------';
    case 'spacer':
    case 'rss': // Replaced by its posts before rendering (ADR-0029).
      return '';
    case 'social':
      return block.items
        .filter((i) => i.href)
        .map((i) => `${NETWORK_LABELS[i.network] ?? i.network}: ${i.href}`)
        .join('\n');
    case 'menu':
      return block.items
        .filter((i) => i.label)
        .map((i) => (i.href ? `${i.label}: ${i.href}` : i.label))
        .join('\n');
    case 'html':
      return htmlToText(sanitized.get(block.id) ?? '');
  }
}

/**
 * The plain-text alternative, built from the document (not scraped from
 * the HTML); HTML blocks contribute the text of their sanitised markup. Mobile-only rows are left out: they usually repeat
 * desktop content in another layout.
 */
export function documentToText(
  doc: EmailDocument,
  sanitized: SanitizedHtml,
  markers: RowMarkers = new Map(),
): string {
  const parts: string[] = [];
  for (const row of doc.rows) {
    if (row.visibility === 'mobile') continue;
    const own: string[] = [];
    for (const column of row.columns) {
      for (const block of column.blocks) {
        const text = blockText(block, sanitized).trim();
        if (text) own.push(text);
      }
    }
    if (own.length === 0) continue;
    const marker = markers.get(row.id);
    // A conditional row's text is one region, dropped whole for those who do not see it.
    if (marker) parts.push(`${marker.start}${own.join('\n\n')}${marker.end}`);
    else parts.push(...own);
  }
  return parts.join('\n\n').replace(/\n{3,}/g, '\n\n');
}
