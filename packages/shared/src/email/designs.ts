/**
 * Saved email designs: a named email document the builder autosaves. Each
 * save names the revision it was made from, so two editors (or two tabs)
 * cannot silently overwrite each other's work.
 */
import { z } from 'zod';
import { NO_CONTROL_CHARACTERS } from '../schemas/auth.js';
import { emailDocumentSchema } from './document.js';

export const DESIGN_LIMITS = {
  /** Designs per organisation. */
  designs: 500,
  /** Saved templates per organisation (built-in templates do not count). */
  templates: 200,
  name: 80,
  description: 300,
  /** Automatic snapshots kept per design; older ones are pruned. */
  autoVersions: 25,
  /** Named versions per design; the oldest must be deleted to name more. */
  namedVersions: 25,
  /** At most one automatic snapshot per design in this window. */
  autoVersionIntervalMs: 10 * 60 * 1000,
  versionLabel: 80,
} as const;

/** A design is an email; a template is a starting point for new emails. */
export const DESIGN_KINDS = ['design', 'template'] as const;
export type DesignKind = (typeof DESIGN_KINDS)[number];
/** Kinds stored in `email_designs`: a campaign's own email is created only through the campaign. */
export type StoredDesignKind = DesignKind | 'campaign';

/** Template categories (brief §10). */
export const TEMPLATE_CATEGORIES = {
  newsletter: 'Newsletters',
  announcement: 'Announcements',
  promotion: 'Promotions',
  product_launch: 'Product launches',
  welcome: 'Welcome emails',
  event: 'Events',
  ecommerce: 'E-commerce',
  abandoned_cart: 'Abandoned carts',
  transactional: 'Transactional emails',
  seasonal: 'Seasonal campaigns',
} as const;
export type TemplateCategory = keyof typeof TEMPLATE_CATEGORIES;
export const templateCategorySchema = z.enum(
  Object.keys(TEMPLATE_CATEGORIES) as [TemplateCategory, ...TemplateCategory[]],
);

/** Line breaks and tabs become spaces: a description is shown as one paragraph. */
export const normaliseDescription = (value: string) => value.replace(/[\r\n\t]+/g, ' ');

const descriptionSchema = z.preprocess(
  (value) => (typeof value === 'string' ? normaliseDescription(value) : value),
  z
    .string()
    .trim()
    .max(DESIGN_LIMITS.description, `Use at most ${DESIGN_LIMITS.description} characters`)
    .regex(NO_CONTROL_CHARACTERS, 'Use letters, numbers and punctuation only'),
);

/** A design's name: shared so the builder can check it before saving. */
export const designNameSchema = z
  .string()
  .trim()
  .min(1, 'Enter a name')
  .max(DESIGN_LIMITS.name, `Use at most ${DESIGN_LIMITS.name} characters`)
  .regex(NO_CONTROL_CHARACTERS, 'Use letters, numbers and punctuation only');

/**
 * A new design or template: the starter document (with the organisation's
 * default brand kit) unless one is given.
 */
export const designCreateSchema = z.object({
  name: designNameSchema,
  kind: z.enum(DESIGN_KINDS).default('design'),
  category: templateCategorySchema.nullable().optional(),
  description: descriptionSchema.optional(),
  document: emailDocumentSchema.optional(),
});
export type DesignCreateInput = z.input<typeof designCreateSchema>;

/** A save: a new name, a new document or both, made from `revision`. */
export const designUpdateSchema = z
  .object({
    revision: z.number().int().min(1),
    name: designNameSchema.optional(),
    category: templateCategorySchema.nullable().optional(),
    description: descriptionSchema.optional(),
    document: emailDocumentSchema.optional(),
  })
  .refine(
    (v) =>
      v.name !== undefined ||
      v.document !== undefined ||
      v.category !== undefined ||
      v.description !== undefined,
    {
      message: 'Nothing to save',
      path: ['document'],
    },
  );
export type DesignUpdateInput = z.input<typeof designUpdateSchema>;

/** Copy a design or template; `kind` makes a template from a design or the reverse. */
export const designDuplicateSchema = z.object({
  name: designNameSchema.optional(),
  kind: z.enum(DESIGN_KINDS).optional(),
  category: templateCategorySchema.nullable().optional(),
});
export type DesignDuplicateInput = z.input<typeof designDuplicateSchema>;

export const versionLabelSchema = z
  .string()
  .trim()
  .min(1, 'Enter a name')
  .max(DESIGN_LIMITS.versionLabel, `Use at most ${DESIGN_LIMITS.versionLabel} characters`)
  .regex(NO_CONTROL_CHARACTERS, 'Use letters, numbers and punctuation only');

/** Name the design as it is saved now (the builder saves pending changes first). */
export const designVersionCreateSchema = z.object({ label: versionLabelSchema });

/** Restore a version, made from the design's current `revision`. */
export const designRestoreSchema = z.object({ revision: z.number().int().min(1) });

/** The name for a copy, kept within the name limit. */
export function copyName(name: string): string {
  const suffix = ' (copy)';
  return name.slice(0, DESIGN_LIMITS.name - suffix.length).trimEnd() + suffix;
}
