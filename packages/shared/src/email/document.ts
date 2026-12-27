/**
 * The email document model (brief §9.8): the source of truth for every email
 * design. The builder edits it, the renderer turns it into MJML and HTML.
 *
 * Every value that reaches markup is constrained here: colours are hex,
 * fonts come from a fixed list, sizes are bounded integers, links have a safe
 * scheme and text is plain (marked up only by structured inline marks). The
 * only free-form markup is the HTML block, which the renderer sanitises.
 *
 * Drafts may be incomplete (an empty button link, an image without a
 * source): the schema accepts them, and `lintEmailDocument` reports them.
 */
import { z } from 'zod';
import { NO_CONTROL_CHARACTERS } from '../schemas/auth.js';
import { rowConditionSchema } from './conditions.js';
import { findMergeTags, isSafeAbsoluteUrl, isWholeMergeTag } from './merge-tags.js';

export const EMAIL_DOCUMENT_VERSION = 1;

export const EMAIL_LIMITS = {
  rows: 100,
  columnsPerRow: 4,
  blocksPerColumn: 50,
  blocks: 500,
  inlinesPerNode: 200,
  nodesPerText: 100,
  listItems: 50,
  textLength: 5000,
  htmlLength: 20_000,
  hrefLength: 2000,
  socialItems: 10,
  menuItems: 10,
  /** Gmail clips messages larger than this (bytes of HTML). */
  clipBytes: 102 * 1024,
  /**
   * The saved document as JSON (UTF-8 bytes). Below the API's 256 KiB body
   * limit with room for the rest of a request, so a valid design can always be
   * saved, copied and previewed.
   */
  documentBytes: 200 * 1024,
} as const;

/** Web-safe font stacks: email clients cannot load arbitrary fonts reliably. */
export const EMAIL_FONTS = {
  arial: { label: 'Arial', stack: 'Arial, Helvetica, sans-serif' },
  helvetica: { label: 'Helvetica', stack: "'Helvetica Neue', Helvetica, Arial, sans-serif" },
  verdana: { label: 'Verdana', stack: 'Verdana, Geneva, sans-serif' },
  tahoma: { label: 'Tahoma', stack: 'Tahoma, Verdana, sans-serif' },
  trebuchet: { label: 'Trebuchet MS', stack: "'Trebuchet MS', Helvetica, sans-serif" },
  georgia: { label: 'Georgia', stack: 'Georgia, Times, serif' },
  times: { label: 'Times New Roman', stack: "'Times New Roman', Times, serif" },
  courier: { label: 'Courier New', stack: "'Courier New', Courier, monospace" },
  system: {
    label: 'System UI',
    stack: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif",
  },
} as const;
export type EmailFont = keyof typeof EMAIL_FONTS;
const fontKeys = Object.keys(EMAIL_FONTS) as [EmailFont, ...EmailFont[]];
export const fontSchema = z.enum(fontKeys);

/** Social networks with icons built into the renderer. */
export const SOCIAL_NETWORKS = [
  'facebook',
  'x',
  'instagram',
  'linkedin',
  'youtube',
  'pinterest',
  'github',
  'web',
] as const;
export type SocialNetwork = (typeof SOCIAL_NETWORKS)[number];

const id = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/, 'Invalid id');
export const colourSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Use a hex colour such as #1a2b3c')
  .transform((v) => v.toLowerCase());
const int = (min: number, max: number) => z.number().int().min(min).max(max);
const align = z.enum(['left', 'center', 'right']);
export type EmailAlign = z.infer<typeof align>;

const plain = (max: number) =>
  z
    .string()
    .max(max, `Use at most ${max} characters`)
    .regex(NO_CONTROL_CHARACTERS, 'Use letters, numbers and punctuation only');

/**
 * A link target. Empty while drafting; otherwise it starts with http(s)://,
 * mailto: or tel: (merge tags may follow, and are percent-encoded when
 * filled in), or it is exactly one merge tag such as {{unsubscribe_url}},
 * whose value must be a safe link when sent and whose fallback must be one
 * now. Quotes, angle brackets, spaces and control characters are never
 * allowed, so a link cannot break out of an attribute even before escaping.
 */
export function isSafeHref(value: string): boolean {
  if (value === '') return true;
  if (/[\s"'<>`\\]/.test(value) || !NO_CONTROL_CHARACTERS.test(value)) return false;
  if (/^(https?:\/\/|mailto:|tel:)/i.test(value)) return true;
  if (!isWholeMergeTag(value)) return false;
  const fallback = findMergeTags(value)[0]!.fallback;
  return fallback === null || isSafeAbsoluteUrl(fallback);
}
const href = z
  .string()
  .trim()
  .max(EMAIL_LIMITS.hrefLength)
  .refine(isSafeHref, 'Use a web address (https://…), mailto:, tel: or a merge tag');
/** Image sources: empty while drafting, otherwise http(s) only. */
const imageSrc = z
  .string()
  .trim()
  .max(EMAIL_LIMITS.hrefLength)
  .refine(
    (v) => v === '' || (isSafeHref(v) && /^https?:\/\//i.test(v)),
    'Use an image address starting with https://',
  );

/** Shared with brand kits and saved sections, so their values meet the same rules. */
export const plainTextSchema = plain;
export const imageSrcSchema = imageSrc;

export const boxSchema = z.object({
  top: int(0, 120),
  right: int(0, 120),
  bottom: int(0, 120),
  left: int(0, 120),
});
export type Box = z.infer<typeof boxSchema>;

// ---- Rich text ----------------------------------------------------------------

export const inlineSchema = z.object({
  text: plain(EMAIL_LIMITS.textLength),
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  underline: z.boolean().optional(),
  strike: z.boolean().optional(),
  href: href.optional(),
});
export type Inline = z.infer<typeof inlineSchema>;

const inlines = z.array(inlineSchema).max(EMAIL_LIMITS.inlinesPerNode);

export const textNodeSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('paragraph'), children: inlines }),
  z.object({
    type: z.literal('list'),
    ordered: z.boolean(),
    items: z.array(inlines).min(1).max(EMAIL_LIMITS.listItems),
  }),
]);
export type TextNode = z.infer<typeof textNodeSchema>;

// ---- Blocks -------------------------------------------------------------------

const textStyle = {
  align: align.default('left'),
  color: colourSchema.optional(),
  fontFamily: z.enum(fontKeys).optional(),
  fontSize: int(10, 72).optional(),
  lineHeight: z.number().min(1).max(3).optional(),
  letterSpacing: z.number().min(-2).max(10).optional(),
};
const blockBase = { id, padding: boxSchema };

export const headingBlockSchema = z.object({
  ...blockBase,
  type: z.literal('heading'),
  level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  text: inlines,
  fontWeight: z.union([z.literal(400), z.literal(600), z.literal(700), z.literal(800)]).optional(),
  ...textStyle,
});

export const textBlockSchema = z.object({
  ...blockBase,
  type: z.literal('text'),
  content: z.array(textNodeSchema).max(EMAIL_LIMITS.nodesPerText),
  ...textStyle,
});

export const imageBlockSchema = z.object({
  ...blockBase,
  type: z.literal('image'),
  src: imageSrc,
  alt: plain(300),
  href: href.optional(),
  /** Pixels; omitted means the column's full width. */
  width: int(16, 800).optional(),
  align: align.default('center'),
  borderRadius: int(0, 100).default(0),
  /** The brand logo: applying a brand kit replaces its image. */
  brandLogo: z.boolean().optional(),
});

export const buttonBlockSchema = z.object({
  ...blockBase,
  type: z.literal('button'),
  label: plain(100),
  href,
  align: align.default('center'),
  backgroundColor: colourSchema,
  textColor: colourSchema,
  borderRadius: int(0, 100).default(4),
  fontSize: int(10, 36).default(16),
  fontWeight: z.union([z.literal(400), z.literal(600), z.literal(700)]).default(600),
  paddingX: int(4, 80).default(24),
  paddingY: int(4, 40).default(12),
  fullWidth: z.boolean().default(false),
});

export const dividerBlockSchema = z.object({
  ...blockBase,
  type: z.literal('divider'),
  color: colourSchema,
  thickness: int(1, 10).default(1),
  style: z.enum(['solid', 'dashed', 'dotted']).default('solid'),
  /** Percentage of the column. */
  width: int(10, 100).default(100),
  align: align.default('center'),
});

export const spacerBlockSchema = z.object({
  ...blockBase,
  type: z.literal('spacer'),
  height: int(4, 200),
});

export const socialBlockSchema = z.object({
  ...blockBase,
  type: z.literal('social'),
  items: z
    .array(z.object({ network: z.enum(SOCIAL_NETWORKS), href }))
    .max(EMAIL_LIMITS.socialItems),
  align: align.default('center'),
  iconSize: int(16, 48).default(24),
});

export const menuBlockSchema = z.object({
  ...blockBase,
  type: z.literal('menu'),
  items: z.array(z.object({ label: plain(60), href })).max(EMAIL_LIMITS.menuItems),
  align: align.default('center'),
  color: colourSchema.optional(),
  fontSize: int(10, 24).optional(),
});

export const videoBlockSchema = z.object({
  ...blockBase,
  type: z.literal('video'),
  /** Email clients cannot play video: a linked thumbnail stands in for it. */
  thumbnailSrc: imageSrc,
  href,
  alt: plain(300),
  width: int(16, 800).optional(),
  align: align.default('center'),
});

export const htmlBlockSchema = z.object({
  ...blockBase,
  type: z.literal('html'),
  /** Sanitised by the renderer; never trusted as written. */
  html: z.string().max(EMAIL_LIMITS.htmlLength),
});

/**
 * The latest posts of an RSS campaign's feed (ADR-0029). Only RSS campaigns
 * use it: each issue replaces it with a heading, a summary and a button per
 * post, so the renderer only ever sends ordinary blocks.
 */
export const rssBlockSchema = z.object({
  ...blockBase,
  type: z.literal('rss'),
  showSummary: z.boolean().default(true),
  /** Empty: no button, the title links to the post. */
  buttonLabel: plain(40).default('Read more'),
  buttonColor: colourSchema.default('#2563eb'),
  buttonTextColor: colourSchema.default('#ffffff'),
});

export const emailBlockSchema = z.discriminatedUnion('type', [
  headingBlockSchema,
  textBlockSchema,
  imageBlockSchema,
  buttonBlockSchema,
  dividerBlockSchema,
  spacerBlockSchema,
  socialBlockSchema,
  menuBlockSchema,
  videoBlockSchema,
  htmlBlockSchema,
  rssBlockSchema,
]);
export type EmailBlock = z.infer<typeof emailBlockSchema>;
export type EmailBlockType = EmailBlock['type'];
export const EMAIL_BLOCK_TYPES = emailBlockSchema.options.map(
  (o) => o.shape.type.value,
) as EmailBlockType[];

// ---- Layout -------------------------------------------------------------------

export const columnSchema = z.object({
  id,
  /** Percentage of the row; either every column in a row has one or none does. */
  width: int(10, 100).optional(),
  backgroundColor: colourSchema.optional(),
  padding: boxSchema,
  verticalAlign: z.enum(['top', 'middle', 'bottom']).default('top'),
  blocks: z.array(emailBlockSchema).max(EMAIL_LIMITS.blocksPerColumn),
});
export type EmailColumn = z.infer<typeof columnSchema>;

export const rowSchema = z
  .object({
    id,
    name: plain(60).optional(),
    columns: z.array(columnSchema).min(1).max(EMAIL_LIMITS.columnsPerRow),
    backgroundColor: colourSchema.optional(),
    /** The background spans the whole email width, not just the content area. */
    fullWidth: z.boolean().default(false),
    padding: boxSchema,
    /** Columns stack vertically on narrow screens (the usual behaviour). */
    stackOnMobile: z.boolean().default(true),
    visibility: z.enum(['all', 'desktop', 'mobile']).default('all'),
    /** Shown only to contacts whose fields match (ADR-0026); everyone when absent. */
    showIf: rowConditionSchema.optional(),
    /**
     * The saved section (and version) this row was copied from. The row is a
     * copy: changing the saved section never changes it unless someone
     * updates it here.
     */
    savedSection: z.object({ id: z.uuid(), version: int(1, 1_000_000) }).optional(),
  })
  .superRefine((row, ctx) => {
    const widths = row.columns.map((c) => c.width);
    const set = widths.filter((w) => w !== undefined);
    if (set.length === 0) return;
    if (set.length !== widths.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['columns'],
        message: 'Give every column a width, or none',
      });
    } else if (set.reduce((a, b) => a + b, 0) !== 100) {
      ctx.addIssue({
        code: 'custom',
        path: ['columns'],
        message: 'Column widths must add up to 100%',
      });
    }
  });
export type EmailRow = z.infer<typeof rowSchema>;

export const emailSettingsSchema = z.object({
  /** Content width in pixels. */
  width: int(480, 800).default(600),
  backgroundColor: colourSchema.default('#f4f5f7'),
  contentBackgroundColor: colourSchema.default('#ffffff'),
  fontFamily: z.enum(fontKeys).default('arial'),
  headingFontFamily: z.enum(fontKeys).optional(),
  fontSize: int(12, 24).default(16),
  lineHeight: z.number().min(1).max(3).default(1.5),
  textColor: colourSchema.default('#1f2933'),
  linkColor: colourSchema.default('#3b5bdb'),
  /** Hidden preview text shown after the subject in most inboxes. */
  preheader: plain(200).default(''),
  /** The brand kit last applied, used for brand consistency checks. */
  brandKitId: z.uuid().optional(),
});
export type EmailSettings = z.infer<typeof emailSettingsSchema>;

/** UTF-8 byte length without TextEncoder (keeps this module free of DOM and Node types). */
export function utf8Length(value: string): number {
  let bytes = 0;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < value.length) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

export const emailDocumentSchema = z
  .object({
    version: z.literal(EMAIL_DOCUMENT_VERSION),
    settings: emailSettingsSchema,
    rows: z.array(rowSchema).max(EMAIL_LIMITS.rows),
  })
  .superRefine((doc, ctx) => {
    const seen = new Set<string>();
    let blocks = 0;
    const unique = (value: string, path: PropertyKey[]) => {
      if (seen.has(value)) ctx.addIssue({ code: 'custom', path, message: 'Ids must be unique' });
      seen.add(value);
    };
    doc.rows.forEach((r, ri) => {
      unique(r.id, ['rows', ri, 'id']);
      r.columns.forEach((c, ci) => {
        unique(c.id, ['rows', ri, 'columns', ci, 'id']);
        c.blocks.forEach((b, bi) => {
          blocks += 1;
          unique(b.id, ['rows', ri, 'columns', ci, 'blocks', bi, 'id']);
        });
      });
    });
    if (utf8Length(JSON.stringify(doc)) > EMAIL_LIMITS.documentBytes) {
      ctx.addIssue({
        code: 'custom',
        path: [],
        message: `This design is too large (over ${EMAIL_LIMITS.documentBytes / 1024} KB). Remove some content, such as long HTML blocks.`,
      });
    }
    if (blocks > EMAIL_LIMITS.blocks) {
      ctx.addIssue({
        code: 'custom',
        path: ['rows'],
        message: `An email can have at most ${EMAIL_LIMITS.blocks} blocks`,
      });
    }
  });
export type EmailDocument = z.output<typeof emailDocumentSchema>;
export type EmailDocumentInput = z.input<typeof emailDocumentSchema>;
