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
  name: 80,
} as const;

/** A design's name: shared so the builder can check it before saving. */
export const designNameSchema = z
  .string()
  .trim()
  .min(1, 'Enter a name')
  .max(DESIGN_LIMITS.name, `Use at most ${DESIGN_LIMITS.name} characters`)
  .regex(NO_CONTROL_CHARACTERS, 'Use letters, numbers and punctuation only');

/** A new design: the starter document unless one is given. */
export const designCreateSchema = z.object({
  name: designNameSchema,
  document: emailDocumentSchema.optional(),
});
export type DesignCreateInput = z.input<typeof designCreateSchema>;

/** A save: a new name, a new document or both, made from `revision`. */
export const designUpdateSchema = z
  .object({
    revision: z.number().int().min(1),
    name: designNameSchema.optional(),
    document: emailDocumentSchema.optional(),
  })
  .refine((v) => v.name !== undefined || v.document !== undefined, {
    message: 'Nothing to save',
    path: ['document'],
  });
export type DesignUpdateInput = z.input<typeof designUpdateSchema>;

export const designDuplicateSchema = z.object({ name: designNameSchema.optional() });

/** The name for a copy, kept within the name limit. */
export function copyName(name: string): string {
  const suffix = ' (copy)';
  return name.slice(0, DESIGN_LIMITS.name - suffix.length).trimEnd() + suffix;
}
