/**
 * Saved sections (brief §9.7): one row of an email, saved for reuse. Each
 * change publishes a new, immutable version. Inserting a saved section copies
 * the row into the design and records which version it came from, so a
 * change to the saved section never alters an existing email (or anything
 * already sent) unless someone updates that copy.
 */
import { z } from 'zod';
import { NO_CONTROL_CHARACTERS } from '../schemas/auth.js';
import { rowSchema, utf8Length, type EmailRow } from './document.js';

export const SECTION_LIMITS = {
  /** The builder loads every section with its row: 100 × 50 KB bounds that response. */
  sections: 100,
  name: 60,
  /** Versions kept per section; older ones are pruned (copies keep working). */
  versionsKept: 30,
  /** A saved row as JSON (UTF-8 bytes). */
  rowBytes: 50 * 1024,
} as const;

export const SECTION_CATEGORIES = {
  header: 'Headers',
  footer: 'Footers',
  navigation: 'Navigation',
  product: 'Products',
  promotion: 'Promotions',
  cta: 'Calls to action',
  testimonial: 'Testimonials',
  layout: 'Layouts',
  other: 'Other',
} as const;
export type SectionCategory = keyof typeof SECTION_CATEGORIES;
export const sectionCategorySchema = z.enum(
  Object.keys(SECTION_CATEGORIES) as [SectionCategory, ...SectionCategory[]],
);

export const sectionNameSchema = z
  .string()
  .trim()
  .min(1, 'Enter a name')
  .max(SECTION_LIMITS.name, `Use at most ${SECTION_LIMITS.name} characters`)
  .regex(NO_CONTROL_CHARACTERS, 'Use letters, numbers and punctuation only');

/**
 * The stored row: its link to a saved section is not part of the content, nor
 * is a "Show to" rule, which belongs to where the row is used (ADR-0026).
 */
export const savedRowSchema = rowSchema
  .transform(({ savedSection: _link, showIf: _rule, ...row }): EmailRow => row)
  .refine((row) => utf8Length(JSON.stringify(row)) <= SECTION_LIMITS.rowBytes, {
    message: `This section is too large to save (over ${SECTION_LIMITS.rowBytes / 1024} KB).`,
  });

export const sectionCreateSchema = z.object({
  name: sectionNameSchema,
  category: sectionCategorySchema.default('other'),
  row: savedRowSchema,
});
export type SectionCreateInput = z.input<typeof sectionCreateSchema>;

export const sectionUpdateSchema = z
  .object({ name: sectionNameSchema.optional(), category: sectionCategorySchema.optional() })
  .refine((v) => v.name !== undefined || v.category !== undefined, {
    message: 'Nothing to change',
    path: ['name'],
  });
export type SectionUpdateInput = z.input<typeof sectionUpdateSchema>;

/**
 * Publish a new version. `basedOn` is the version the edited copy came from:
 * publishing over a newer version would silently drop someone else's change,
 * so it is refused.
 */
export const sectionPublishSchema = z.object({
  basedOn: z.number().int().min(1),
  row: savedRowSchema,
});
export type SectionPublishInput = z.input<typeof sectionPublishSchema>;
