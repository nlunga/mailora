import { z } from 'zod';
import { NO_CONTROL_CHARACTERS } from './schemas/auth.js';

/**
 * The image library (slice 11b, ADR-0022): uploaded or imported images,
 * optimised for email and served from a public address.
 */

/** What may be uploaded or imported. SVG is refused (scripts; poor email support). */
export const IMAGE_INPUT_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as const;
export type ImageInputType = (typeof IMAGE_INPUT_TYPES)[number];

/** What is stored: formats every email client shows (no WebP: Outlook for Windows). */
export const IMAGE_STORED_TYPES = ['image/jpeg', 'image/png', 'image/gif'] as const;
export type ImageStoredType = (typeof IMAGE_STORED_TYPES)[number];

export const IMAGE_SOURCES = ['upload', 'import'] as const;
export type ImageSource = (typeof IMAGE_SOURCES)[number];

export const IMAGE_LIMITS = {
  /** An upload or imported file, before optimisation. */
  maxInputBytes: 10 * 1024 * 1024,
  /** Wider images are scaled down: twice the 600 px email width, for sharp screens. */
  maxWidth: 1200,
  /** Decoded size refused above this (a 40-megapixel photo), to bound memory. */
  maxInputPixels: 40_000_000,
  /** Animated GIFs: all frames together. */
  maxAnimatedPixels: 60_000_000,
  /** After optimisation. */
  maxStoredBytes: 5 * 1024 * 1024,
  /** Height after scaling to at most maxWidth: taller images are refused (a strip 1 px wide and millions tall would tie up processing). */
  maxHeight: 8000,
  /** Uploads and imports being received or processed at once per API process; more are told to retry. */
  concurrentPerProcess: 4,
  /** Longest time to receive an upload's body. */
  receiveSeconds: 60,
  nameLength: 120,
  altLength: 300,
  pageSize: 60,
  /** Per organisation per hour, uploads and imports together. */
  perHour: 200,
} as const;

/** Plan limits count image storage in megabytes of 1,000,000 bytes. */
export const IMAGE_BYTES_PER_MB = 1_000_000;

export const imageNameSchema = z
  .string()
  .trim()
  .min(1, 'Enter a name')
  .max(IMAGE_LIMITS.nameLength)
  .regex(NO_CONTROL_CHARACTERS, 'Remove control characters');

export const imageAltSchema = z
  .string()
  .trim()
  .max(IMAGE_LIMITS.altLength)
  .regex(NO_CONTROL_CHARACTERS, 'Remove control characters');

export const imageUpdateSchema = z
  .object({ name: imageNameSchema.optional(), alt: imageAltSchema.optional() })
  .refine((v) => v.name !== undefined || v.alt !== undefined, 'Nothing to change');
export type ImageUpdate = z.infer<typeof imageUpdateSchema>;

export const imageImportSchema = z.object({
  url: z
    .string()
    .trim()
    .max(2000)
    .regex(/^https:\/\//i, 'Enter an address starting with https://'),
  name: imageNameSchema.optional(),
});
export type ImageImport = z.input<typeof imageImportSchema>;

/** The file name as sent; shortened to a name (nameLength) by the server. */
export const imageUploadQuerySchema = z.object({
  name: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().max(255).regex(NO_CONTROL_CHARACTERS, 'Remove control characters').optional(),
  ),
});

export const imageListQuerySchema = z.object({
  cursor: z.string().max(200).optional(),
  search: z.string().trim().max(100).optional(),
});

export interface ImageSummary {
  id: string;
  name: string;
  alt: string;
  /** The public address used in emails. */
  url: string;
  contentType: ImageStoredType;
  width: number;
  height: number;
  bytes: number;
  source: ImageSource;
  createdAt: string;
  createdBy: { id: string; name: string } | null;
}

export interface ImageStorageUsage {
  usedBytes: number;
  /** Null: no limit on the plan. */
  limitBytes: number | null;
}

export interface ImagePage {
  items: ImageSummary[];
  nextCursor: string | null;
  storage: ImageStorageUsage;
}

/** Where an image is used: the designs (emails, templates) whose content refers to it. */
export interface ImageUsage {
  designs: Array<{ id: string; name: string; kind: string }>;
  brandKits: Array<{ id: string; name: string }>;
  forms: Array<{ id: string; name: string }>;
}

/** Bytes as people read them: 1.2 MB, 340 KB. */
export function formatBytes(bytes: number): string {
  if (bytes >= IMAGE_BYTES_PER_MB * 1000) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= IMAGE_BYTES_PER_MB) return `${(bytes / IMAGE_BYTES_PER_MB).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1000))} KB`;
}
