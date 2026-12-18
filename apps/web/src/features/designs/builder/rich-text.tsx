/**
 * Inline editing converts between the structured text model and the DOM of
 * a contentEditable element. Model → DOM goes through React elements (text
 * is always escaped). DOM → model reads only text and a fixed set of marks
 * (bold, italic, underline, strike, safe links) and lists; everything else
 * the browser produces, or that is pasted, is reduced to its text.
 */
import type { ReactNode } from 'react';
import { EMAIL_LIMITS, isSafeHref, type Inline, type TextNode } from '@mailora/shared';

type Marks = Omit<Inline, 'text'>;

const MARK_TAGS: Record<string, keyof Omit<Marks, 'href'>> = {
  B: 'bold',
  STRONG: 'bold',
  I: 'italic',
  EM: 'italic',
  U: 'underline',
  S: 'strike',
  STRIKE: 'strike',
  DEL: 'strike',
};
const BLOCK_TAGS = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE']);
// Control characters are not allowed in the model; non-breaking spaces from
// contentEditable become ordinary spaces.
const CLEAN = /[\p{Cc}\p{Zl}\p{Zp}\u00a0]/gu;

function sameMarks(a: Marks, b: Marks): boolean {
  return (
    !!a.bold === !!b.bold &&
    !!a.italic === !!b.italic &&
    !!a.underline === !!b.underline &&
    !!a.strike === !!b.strike &&
    a.href === b.href
  );
}

function pushInline(out: Inline[], text: string, marks: Marks) {
  if (text === '') return;
  const last = out[out.length - 1];
  if (last && sameMarks(last, marks)) {
    last.text = (last.text + text).slice(0, EMAIL_LIMITS.textLength);
    return;
  }
  if (out.length >= EMAIL_LIMITS.inlinesPerNode) return;
  const inline: Inline = { text: text.slice(0, EMAIL_LIMITS.textLength) };
  if (marks.bold) inline.bold = true;
  if (marks.italic) inline.italic = true;
  if (marks.underline) inline.underline = true;
  if (marks.strike) inline.strike = true;
  if (marks.href !== undefined) inline.href = marks.href;
  out.push(inline);
}

/** Inline content of one node; `onBreak` is called at <br> and nested blocks. */
function collectNode(child: Node, marks: Marks, out: Inline[], onBreak: () => void) {
  if (child.nodeType === Node.TEXT_NODE) {
    pushInline(out, (child.textContent ?? '').replace(CLEAN, ' '), marks);
    return;
  }
  if (!(child instanceof HTMLElement)) return;
  if (child.tagName === 'BR') {
    onBreak();
    return;
  }
  const next = { ...marks };
  const mark = MARK_TAGS[child.tagName];
  if (mark) next[mark] = true;
  if (child.tagName === 'A') {
    const href = (child.getAttribute('href') ?? '').trim();
    if (href !== '' && href.length <= EMAIL_LIMITS.hrefLength && isSafeHref(href)) {
      next.href = href;
    }
  }
  const isBlock = BLOCK_TAGS.has(child.tagName) || child.tagName === 'UL' || child.tagName === 'OL';
  if (isBlock) onBreak();
  collectInlines(child, next, out, onBreak);
  if (isBlock) onBreak();
}

function collectInlines(node: Node, marks: Marks, out: Inline[], onBreak: () => void) {
  for (const child of Array.from(node.childNodes)) collectNode(child, marks, out, onBreak);
}

function trimInlines(list: Inline[]): Inline[] {
  const out = list.map((i) => ({ ...i }));
  if (out[0]) out[0].text = out[0].text.replace(/^\s+/, '');
  const last = out[out.length - 1];
  if (last) last.text = last.text.replace(/\s+$/, '');
  return out.filter((i) => i.text !== '');
}

/** Single-line inline content (headings): line breaks become spaces. */
export function domToInlines(root: HTMLElement): Inline[] {
  const out: Inline[] = [];
  collectInlines(root, {}, out, () => pushInline(out, ' ', {}));
  return trimInlines(out.map((i) => ({ ...i, text: i.text.replace(/ {2,}/g, ' ') })));
}

/** Paragraphs and lists from a text block's editable element. */
export function domToContent(root: HTMLElement): TextNode[] {
  const nodes: TextNode[] = [];
  let current: Inline[] = [];
  const flush = () => {
    const children = trimInlines(current);
    current = [];
    if (children.length > 0 && nodes.length < EMAIL_LIMITS.nodesPerText) {
      nodes.push({ type: 'paragraph', children });
    }
  };
  const breakLine = () => flush();

  for (const child of Array.from(root.childNodes)) {
    if (child instanceof HTMLElement && (child.tagName === 'UL' || child.tagName === 'OL')) {
      flush();
      const items: Inline[][] = [];
      for (const li of Array.from(child.children)) {
        const inl: Inline[] = [];
        collectInlines(li, {}, inl, () => pushInline(inl, ' ', {}));
        const trimmed = trimInlines(inl);
        if (trimmed.length > 0 && items.length < EMAIL_LIMITS.listItems) items.push(trimmed);
      }
      if (items.length > 0 && nodes.length < EMAIL_LIMITS.nodesPerText) {
        nodes.push({ type: 'list', ordered: child.tagName === 'OL', items });
      }
      continue;
    }
    if (child instanceof HTMLElement && BLOCK_TAGS.has(child.tagName)) {
      flush();
      collectInlines(child, {}, current, breakLine);
      flush();
      continue;
    }
    collectNode(child, {}, current, breakLine);
  }
  flush();
  return nodes;
}

/** Plain single-line text (button labels). */
export function domToPlain(root: HTMLElement, max: number): string {
  return (root.textContent ?? '').replace(CLEAN, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

// ---- Model → React -----------------------------------------------------------------

export function InlineView({ inline, linkColor }: { inline: Inline; linkColor?: string }) {
  let node: ReactNode = inline.text;
  if (inline.strike) node = <s>{node}</s>;
  if (inline.underline) node = <u>{node}</u>;
  if (inline.italic) node = <em>{node}</em>;
  if (inline.bold) node = <strong>{node}</strong>;
  if (inline.href !== undefined) {
    // Not a real link in the editor: clicking places the cursor instead of navigating.
    node = (
      <a
        data-href={inline.href}
        href={inline.href}
        style={{ color: linkColor }}
        onClick={(e) => e.preventDefault()}
      >
        {node}
      </a>
    );
  }
  return <>{node}</>;
}

export function InlinesView({ inlines, linkColor }: { inlines: Inline[]; linkColor?: string }) {
  return (
    <>
      {inlines.map((inline, i) => (
        <InlineView key={i} inline={inline} linkColor={linkColor} />
      ))}
    </>
  );
}

export function ContentView({ content, linkColor }: { content: TextNode[]; linkColor?: string }) {
  return (
    <>
      {content.map((node, i) => {
        if (node.type === 'paragraph') {
          return (
            <p key={i} style={{ margin: '0 0 0.75em' }}>
              {node.children.length === 0 ? (
                <br />
              ) : (
                <InlinesView inlines={node.children} linkColor={linkColor} />
              )}
            </p>
          );
        }
        const List = node.ordered ? 'ol' : 'ul';
        return (
          <List
            key={i}
            style={{
              margin: '0 0 0.75em',
              paddingLeft: '1.5em',
              listStyle: node.ordered ? 'decimal' : 'disc',
            }}
          >
            {node.items.map((item, j) => (
              <li key={j}>
                <InlinesView inlines={item} linkColor={linkColor} />
              </li>
            ))}
          </List>
        );
      })}
    </>
  );
}
