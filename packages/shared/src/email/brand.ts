/**
 * Brand kits (brief §9.6): an organisation's colours, fonts, logo and button
 * style. Applying a kit to a design changes the email's settings, buttons and
 * logo in one step; anything else that strays from the kit is reported as a
 * brand consistency warning rather than changed, because a designer may have
 * chosen it on purpose.
 */
import { z } from 'zod';
import { NO_CONTROL_CHARACTERS } from '../schemas/auth.js';
import {
  colourSchema,
  fontSchema,
  imageSrcSchema,
  plainTextSchema,
  EMAIL_FONTS,
  type EmailDocument,
  type EmailFont,
} from './document.js';
import type { EmailIssue } from './lint.js';

export const BRAND_LIMITS = {
  kits: 20,
  name: 60,
  /** Extra approved colours beyond the named ones. */
  palette: 8,
} as const;

export const brandKitSchema = z.object({
  logo: z
    .object({
      src: imageSrcSchema.refine((v) => v !== '', 'Enter the logo’s address'),
      alt: plainTextSchema(300),
      /** Display width in pixels. */
      width: z.number().int().min(16).max(600),
    })
    .optional(),
  colours: z.object({
    primary: colourSchema,
    secondary: colourSchema,
    text: colourSchema,
    link: colourSchema,
    /** Behind the email. */
    background: colourSchema,
    /** Behind the content. */
    contentBackground: colourSchema,
  }),
  palette: z.array(colourSchema).max(BRAND_LIMITS.palette).default([]),
  fonts: z.object({ body: fontSchema, heading: fontSchema }),
  button: z.object({
    backgroundColor: colourSchema,
    textColor: colourSchema,
    borderRadius: z.number().int().min(0).max(100),
    fontWeight: z.union([z.literal(400), z.literal(600), z.literal(700)]),
  }),
});
export type BrandKit = z.output<typeof brandKitSchema>;
export type BrandKitInput = z.input<typeof brandKitSchema>;

export const brandKitNameSchema = z
  .string()
  .trim()
  .min(1, 'Enter a name')
  .max(BRAND_LIMITS.name, `Use at most ${BRAND_LIMITS.name} characters`)
  .regex(NO_CONTROL_CHARACTERS, 'Use letters, numbers and punctuation only');

export const brandKitCreateSchema = z.object({
  name: brandKitNameSchema,
  kit: brandKitSchema,
  isDefault: z.boolean().default(false),
});
export type BrandKitCreateInput = z.input<typeof brandKitCreateSchema>;

export const brandKitUpdateSchema = z
  .object({
    name: brandKitNameSchema.optional(),
    kit: brandKitSchema.optional(),
    /** Only `true` is meaningful: another kit becoming default unsets this one. */
    isDefault: z.literal(true).optional(),
  })
  .refine((v) => v.name !== undefined || v.kit !== undefined || v.isDefault !== undefined, {
    message: 'Nothing to change',
    path: ['name'],
  });
export type BrandKitUpdateInput = z.input<typeof brandKitUpdateSchema>;

/** A neutral kit to start editing from. */
export function defaultBrandKit(): BrandKit {
  return {
    colours: {
      primary: '#3b5bdb',
      secondary: '#1f2933',
      text: '#1f2933',
      link: '#3b5bdb',
      background: '#f4f5f7',
      contentBackground: '#ffffff',
    },
    palette: [],
    fonts: { body: 'arial', heading: 'arial' },
    button: { backgroundColor: '#3b5bdb', textColor: '#ffffff', borderRadius: 4, fontWeight: 600 },
  };
}

/**
 * The kit applied to a design: email settings, every button's style, and the
 * brand logo image (blocks marked `brandLogo`). Pure; the document is not
 * changed.
 */
export function applyBrandKit(doc: EmailDocument, kitId: string, kit: BrandKit): EmailDocument {
  return {
    ...doc,
    settings: {
      ...doc.settings,
      backgroundColor: kit.colours.background,
      contentBackgroundColor: kit.colours.contentBackground,
      textColor: kit.colours.text,
      linkColor: kit.colours.link,
      fontFamily: kit.fonts.body,
      headingFontFamily: kit.fonts.heading,
      brandKitId: kitId,
    },
    rows: doc.rows.map((row) => ({
      ...row,
      columns: row.columns.map((column) => ({
        ...column,
        blocks: column.blocks.map((block) => {
          if (block.type === 'button') {
            return {
              ...block,
              backgroundColor: kit.button.backgroundColor,
              textColor: kit.button.textColor,
              borderRadius: kit.button.borderRadius,
              fontWeight: kit.button.fontWeight,
            };
          }
          if (block.type === 'image' && block.brandLogo && kit.logo) {
            return { ...block, src: kit.logo.src, alt: kit.logo.alt, width: kit.logo.width };
          }
          return block;
        }),
      })),
    })),
  };
}

/** Every colour the kit approves. White and black are always allowed. */
export function brandColours(kit: BrandKit): Set<string> {
  return new Set([
    ...Object.values(kit.colours),
    ...kit.palette,
    kit.button.backgroundColor,
    kit.button.textColor,
    '#ffffff',
    '#000000',
  ]);
}

/**
 * Brand consistency warnings (brief §9.6): colours outside the kit, fonts
 * other than the kit's, and buttons styled differently. Reported per item so
 * the builder can show them on the canvas.
 */
export function brandIssues(doc: EmailDocument, kit: BrandKit, kitName: string): EmailIssue[] {
  const issues: EmailIssue[] = [];
  const colours = brandColours(kit);
  const fonts = new Set<EmailFont>([kit.fonts.body, kit.fonts.heading]);
  const fontName = (f: EmailFont) => EMAIL_FONTS[f].label;
  const where = `the “${kitName}” brand kit`;

  const colour = (
    value: string | undefined,
    what: string,
    at: Omit<EmailIssue, 'severity' | 'code' | 'message'>,
  ) => {
    if (value === undefined || colours.has(value.toLowerCase())) return;
    issues.push({
      severity: 'warning',
      code: 'BRAND_COLOUR',
      message: `${what} ${value} is not in ${where}`,
      ...at,
    });
  };
  const font = (
    value: EmailFont | undefined,
    what: string,
    at: Omit<EmailIssue, 'severity' | 'code' | 'message'>,
  ) => {
    if (value === undefined || fonts.has(value)) return;
    issues.push({
      severity: 'warning',
      code: 'BRAND_FONT',
      message: `${what} uses ${fontName(value)}, which is not in ${where}`,
      ...at,
    });
  };

  const s = doc.settings;
  colour(s.backgroundColor, 'The email background', {});
  colour(s.contentBackgroundColor, 'The content background', {});
  colour(s.textColor, 'The text colour', {});
  colour(s.linkColor, 'The link colour', {});
  font(s.fontFamily, 'The email', {});
  font(s.headingFontFamily, 'Headings', {});

  for (const row of doc.rows) {
    colour(row.backgroundColor, 'This section’s background', { rowId: row.id });
    for (const column of row.columns) {
      colour(column.backgroundColor, 'This column’s background', {
        rowId: row.id,
        columnId: column.id,
      });
      for (const block of column.blocks) {
        const at = { rowId: row.id, columnId: column.id, blockId: block.id };
        switch (block.type) {
          case 'heading':
          case 'text':
            colour(block.color, 'The text colour', at);
            font(block.fontFamily, 'This text', at);
            break;
          case 'button': {
            colour(block.backgroundColor, 'The button colour', at);
            colour(block.textColor, 'The button text colour', at);
            const b = kit.button;
            const styled =
              block.backgroundColor === b.backgroundColor &&
              block.textColor === b.textColor &&
              block.borderRadius === b.borderRadius &&
              block.fontWeight === b.fontWeight;
            if (!styled) {
              issues.push({
                severity: 'info',
                code: 'BRAND_BUTTON',
                message: `This button is styled differently from ${where}`,
                ...at,
              });
            }
            break;
          }
          case 'divider':
            colour(block.color, 'The divider colour', at);
            break;
          case 'menu':
            colour(block.color, 'The menu colour', at);
            break;
          default:
            break;
        }
      }
    }
  }
  return issues;
}
