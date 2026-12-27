import { CONDITION_NEEDS_VALUE } from './conditions.js';
import type { EmailBlock, EmailDocument, Inline, TextNode } from './document.js';
import {
  findMergeTags,
  hasMalformedMergeTag,
  isWholeMergeTag,
  URL_MERGE_TAGS,
} from './merge-tags.js';

// WHATWG URL exists in browsers and Node; this package compiles without DOM or Node types.
declare const URL: new (input: string) => { hostname: string };

export type EmailIssueSeverity = 'error' | 'warning' | 'info';

export interface EmailIssue {
  severity: EmailIssueSeverity;
  code: string;
  message: string;
  /** Where the problem is; absent for whole-email issues. */
  rowId?: string;
  columnId?: string;
  blockId?: string;
}

export interface LintOptions {
  /** Merge tags this organisation can use (see `knownMergeTags`). */
  mergeTags: ReadonlySet<string>;
  /** The subject line, when known: its merge tags are checked too. */
  subject?: string;
}

/** WCAG relative luminance of a #rrggbb colour. */
function luminance(hex: string): number {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** WCAG contrast ratio between two #rrggbb colours (1 to 21). */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

function inlinesOf(nodes: TextNode[]): Inline[] {
  return nodes.flatMap((n) => (n.type === 'paragraph' ? n.children : n.items.flat()));
}

/**
 * Problems a person can fix in the design: missing links and images,
 * inaccessible choices and merge tags the organisation does not have.
 * Errors would send a broken email; warnings are worth a look.
 */
export function lintEmailDocument(doc: EmailDocument, options: LintOptions): EmailIssue[] {
  const issues: EmailIssue[] = [];
  const s = doc.settings;

  const checkText = (value: string, where: Omit<EmailIssue, 'severity' | 'code' | 'message'>) => {
    for (const tag of findMergeTags(value)) {
      if (!options.mergeTags.has(tag.name)) {
        issues.push({
          severity: 'error',
          code: 'MERGE_TAG_UNKNOWN',
          message: `Unknown merge tag {{${tag.name}}}`,
          ...where,
        });
      }
    }
    if (hasMalformedMergeTag(value)) {
      issues.push({
        severity: 'error',
        code: 'MERGE_TAG_MALFORMED',
        message: 'A merge tag is not written correctly; use {{ name }} or {{ name | fallback }}',
        ...where,
      });
    }
  };

  const checkHref = (
    value: string | undefined,
    where: Omit<EmailIssue, 'severity' | 'code' | 'message'>,
    required: string | null,
  ) => {
    if (value === undefined || value === '') {
      if (required)
        issues.push({ severity: 'error', code: 'LINK_MISSING', message: required, ...where });
      return;
    }
    checkText(value, where);
    if (findMergeTags(value).some((t) => t.name === 'unsubscribe_url')) foundUnsubscribe();
    if (/^https?:\/\/[^/?#]*\{\{/i.test(value)) {
      issues.push({
        severity: 'warning',
        code: 'LINK_HOST_MERGE_TAG',
        message: 'A merge tag in the web address lets each contact choose the site this link opens',
        ...where,
      });
    }
    if (/^https?:\/\//i.test(value)) {
      // Merge tags inside a URL (e.g. ?email={{contact.email}}) are filled in later.
      const probe = value.replace(/\{\{[^}]*\}\}/g, 'merge.example');
      let ok = true;
      try {
        const url = new URL(probe);
        ok = url.hostname.includes('.') || url.hostname === 'localhost';
      } catch {
        ok = false;
      }
      if (!ok) {
        issues.push({
          severity: 'error',
          code: 'LINK_INVALID',
          message: `This link is not a valid web address: ${value}`,
          ...where,
        });
      }
    } else if (isWholeMergeTag(value)) {
      const tags = findMergeTags(value);
      if (!URL_MERGE_TAGS.has(tags[0]!.name)) {
        issues.push({
          severity: 'warning',
          code: 'LINK_MERGE_TAG',
          message: `{{${tags[0]!.name}}} is not a link Mailora makes: it is only used when the contact's value is a web, mailto or tel address`,
          ...where,
        });
      }
    }
  };

  const checkContrast = (
    fg: string,
    bg: string,
    large: boolean,
    where: Omit<EmailIssue, 'severity' | 'code' | 'message'>,
    what: string,
  ) => {
    const ratio = contrastRatio(fg, bg);
    const needed = large ? 3 : 4.5;
    if (ratio < needed) {
      issues.push({
        severity: 'warning',
        code: 'LOW_CONTRAST',
        message: `${what} is hard to read on its background (contrast ${ratio.toFixed(1)}:1, aim for ${needed}:1)`,
        ...where,
      });
    }
  };

  checkText(s.preheader, {});
  if (options.subject !== undefined) checkText(options.subject, {});
  let hasUnsubscribe = false;
  /** An unsubscribe link only in rows some contacts never get (ADR-0026). */
  let conditionalUnsubscribe = false;
  let inConditionalRow = false;
  let blocksForEveryone = 0;
  const foundUnsubscribe = () => {
    if (inConditionalRow) conditionalUnsubscribe = true;
    else hasUnsubscribe = true;
  };
  if (s.preheader.trim() === '') {
    issues.push({
      severity: 'info',
      code: 'PREHEADER_MISSING',
      message: 'Add preview text: inboxes show it next to the subject',
    });
  }

  let blockCount = 0;
  for (const row of doc.rows) {
    inConditionalRow = row.showIf !== undefined;
    // A rule on a field the organisation does not have would hide the row from everyone.
    for (const rule of row.showIf?.rules ?? []) {
      if (CONDITION_NEEDS_VALUE.has(rule.op) && rule.value.trim() === '') {
        issues.push({
          severity: 'error',
          code: 'CONDITION_VALUE_MISSING',
          message: `This row's "Show to" rule needs a value to compare with`,
          rowId: row.id,
        });
      }
      if (!options.mergeTags.has(rule.field)) {
        issues.push({
          severity: 'error',
          code: 'CONDITION_FIELD_UNKNOWN',
          message: `This row's "Show to" rule uses a field that does not exist: ${rule.field.replace(/^contact\./, '')}`,
          rowId: row.id,
        });
      }
    }
    for (const column of row.columns) {
      const background = column.backgroundColor ?? row.backgroundColor ?? s.contentBackgroundColor;
      for (const block of column.blocks) {
        blockCount += 1;
        if (!inConditionalRow) blocksForEveryone += 1;
        const where = { rowId: row.id, columnId: column.id, blockId: block.id };
        lintBlock(block, where, background);
      }
    }
  }
  if (blockCount > 0 && !hasUnsubscribe) {
    issues.push({
      severity: 'warning',
      code: 'UNSUBSCRIBE_MISSING',
      message: conditionalUnsubscribe
        ? 'Put the unsubscribe link ({{unsubscribe_url}}) in a section everyone sees: it is only in sections shown to some contacts'
        : 'Add an unsubscribe link ({{unsubscribe_url}}): marketing email must let people opt out',
    });
  }
  if (blockCount > 0 && blocksForEveryone === 0) {
    issues.push({
      severity: 'warning',
      code: 'ALL_SECTIONS_CONDITIONAL',
      message:
        'Every section is shown only to some contacts: anyone who matches none of them gets an empty email',
    });
  }
  if (blockCount === 0) {
    issues.push({ severity: 'warning', code: 'EMPTY', message: 'This email has no content yet' });
  }
  return issues;

  function lintBlock(
    block: EmailBlock,
    where: { rowId: string; columnId: string; blockId: string },
    background: string,
  ) {
    switch (block.type) {
      case 'heading':
      case 'text': {
        const inl = block.type === 'heading' ? block.text : inlinesOf(block.content);
        if (inl.every((i) => i.text.trim() === '')) {
          issues.push({
            severity: 'warning',
            code: 'TEXT_EMPTY',
            message: `This ${block.type} is empty`,
            ...where,
          });
        }
        for (const i of inl) {
          checkText(i.text, where);
          if (i.href !== undefined) checkHref(i.href, where, 'A text link has no address');
        }
        const size =
          block.fontSize ?? (block.type === 'heading' ? [0, 32, 24, 20][block.level]! : s.fontSize);
        const bold = block.type === 'heading' && (block.fontWeight ?? 700) >= 700;
        checkContrast(
          block.color ?? s.textColor,
          background,
          size >= 24 || (bold && size >= 19),
          where,
          'Text',
        );
        if (inl.some((i) => i.href)) {
          checkContrast(s.linkColor, background, false, where, 'Link text');
        }
        break;
      }
      case 'image':
        if (block.src === '') {
          issues.push({
            severity: 'error',
            code: 'IMAGE_MISSING',
            message: 'Choose an image',
            ...where,
          });
        } else if (block.src.startsWith('http://')) {
          issues.push({
            severity: 'warning',
            code: 'IMAGE_INSECURE',
            message: 'Some inboxes block images not served over https',
            ...where,
          });
        }
        checkText(block.alt, where);
        checkText(block.src, where);
        if (block.alt.trim() === '') {
          issues.push({
            severity: 'warning',
            code: 'IMAGE_NO_ALT',
            message:
              'Add alternative text for people who cannot see the image (or whose inbox blocks images)',
            ...where,
          });
        }
        checkHref(block.href, where, null);
        break;
      case 'video':
        if (block.thumbnailSrc === '') {
          issues.push({
            severity: 'error',
            code: 'IMAGE_MISSING',
            message: 'Choose a thumbnail image for the video',
            ...where,
          });
        }
        checkText(block.alt, where);
        checkText(block.thumbnailSrc, where);
        if (block.alt.trim() === '') {
          issues.push({
            severity: 'warning',
            code: 'IMAGE_NO_ALT',
            message: 'Describe the video for people who cannot see the thumbnail',
            ...where,
          });
        }
        checkHref(block.href, where, 'Add the address of the video');
        break;
      case 'button':
        if (block.label.trim() === '') {
          issues.push({
            severity: 'error',
            code: 'BUTTON_EMPTY',
            message: 'Give the button a label',
            ...where,
          });
        }
        checkText(block.label, where);
        checkHref(block.href, where, 'Add the address the button opens');
        checkContrast(
          block.textColor,
          block.backgroundColor,
          block.fontSize >= 19 && block.fontWeight >= 700,
          where,
          'Button text',
        );
        break;
      case 'social':
        if (block.items.length === 0) {
          issues.push({
            severity: 'warning',
            code: 'SOCIAL_EMPTY',
            message: 'Add at least one social profile',
            ...where,
          });
        }
        for (const item of block.items)
          checkHref(item.href, where, `Add the address of your ${item.network} profile`);
        break;
      case 'menu':
        if (block.items.length === 0) {
          issues.push({
            severity: 'warning',
            code: 'MENU_EMPTY',
            message: 'Add at least one menu link',
            ...where,
          });
        }
        for (const item of block.items) {
          checkText(item.label, where);
          checkHref(item.href, where, `Add the address for “${item.label || 'menu item'}”`);
        }
        checkContrast(block.color ?? s.linkColor, background, false, where, 'Menu text');
        break;
      case 'html':
        checkText(block.html, where);
        if (/href\s*=\s*["']?\s*\{\{\s*unsubscribe_url/i.test(block.html)) foundUnsubscribe();
        if (block.html.trim() === '') {
          issues.push({
            severity: 'warning',
            code: 'TEXT_EMPTY',
            message: 'This HTML block is empty',
            ...where,
          });
        }
        break;
      case 'divider':
      case 'spacer':
        break;
    }
  }
}
