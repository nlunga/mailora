/**
 * Image optimisation for email (ADR-0022), within the API's memory budget:
 * one image at a time per process (libvips threads 1, no cache), a pixel
 * limit checked from the header before decoding, and a time limit.
 *
 * The type is what the bytes are (libvips reads the header), never what the
 * request says. Output is JPEG (photos), PNG (transparency, PNG and still GIF
 * input) or GIF (animations), at most 1200 px wide, with metadata (EXIF, GPS,
 * camera) removed and the orientation applied.
 */
import { createHash } from 'node:crypto';
import sharp, { type Metadata, type OutputInfo } from 'sharp';
import { IMAGE_LIMITS, type ImageStoredType } from '@mailora/shared';
import { AppError } from '../../lib/errors.js';

sharp.concurrency(1);
sharp.cache(false);

export interface ProcessedImage {
  data: Buffer;
  contentType: ImageStoredType;
  width: number;
  height: number;
  sha256: string;
}

const READABLE = new Set(['jpeg', 'png', 'gif', 'webp']);
const TIMEOUT_SECONDS = 30;

const notAnImage = () =>
  new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Upload a JPEG, PNG, GIF or WebP image.');
const tooManyPixels = () =>
  new AppError(
    413,
    'IMAGE_TOO_LARGE',
    `The image is too large to process. Use one under ${IMAGE_LIMITS.maxInputPixels / 1_000_000} megapixels.`,
  );

/**
 * One at a time per process; others wait their turn. Work whose request has
 * gone (the signal is aborted) is skipped when its turn comes. How many may
 * wait is bounded by the routes (IMAGE_LIMITS.concurrentPerProcess).
 */
let queue: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const guarded = () => {
    if (signal?.aborted) throw new AppError(499, 'REQUEST_CLOSED', 'The request was closed.');
    return work();
  };
  const run = queue.then(guarded, guarded);
  queue = run.catch(() => undefined);
  return run;
}

export function processImage(input: Buffer, signal?: AbortSignal): Promise<ProcessedImage> {
  return oneAtATime(() => optimise(input), signal);
}

async function optimise(input: Buffer): Promise<ProcessedImage> {
  if (input.length === 0) throw notAnImage();
  if (input.length > IMAGE_LIMITS.maxInputBytes) {
    throw new AppError(
      413,
      'FILE_TOO_LARGE',
      `The file is larger than ${IMAGE_LIMITS.maxInputBytes / 1024 / 1024} MB.`,
    );
  }
  let meta: Metadata;
  try {
    // Only the header: nothing is decoded yet.
    meta = await sharp(input, { limitInputPixels: false }).metadata();
  } catch {
    throw notAnImage();
  }
  if (!meta.format || !READABLE.has(meta.format) || !meta.width || !meta.height) {
    throw notAnImage();
  }
  const pages = meta.pages ?? 1;
  const frameHeight = meta.pageHeight ?? meta.height;
  const animated = pages > 1 && (meta.format === 'gif' || meta.format === 'webp');
  if (meta.width * frameHeight > IMAGE_LIMITS.maxInputPixels) throw tooManyPixels();
  // Height once scaled to the email width (EXIF rotation can swap the sides).
  const quarterTurn = !animated && (meta.orientation ?? 1) >= 5;
  const [w, h] = quarterTurn ? [frameHeight, meta.width] : [meta.width, frameHeight];
  if (h * Math.min(1, IMAGE_LIMITS.maxWidth / w) > IMAGE_LIMITS.maxHeight) {
    throw new AppError(
      413,
      'IMAGE_TOO_LARGE',
      `The image is too tall for an email. Use one under ${IMAGE_LIMITS.maxHeight} px tall at ${IMAGE_LIMITS.maxWidth} px wide.`,
    );
  }
  if (animated && meta.width * frameHeight * pages > IMAGE_LIMITS.maxAnimatedPixels) {
    throw new AppError(
      413,
      'IMAGE_TOO_LARGE',
      'The animation is too large to process. Use fewer frames or a smaller size.',
    );
  }

  let output: { data: Buffer; info: OutputInfo };
  let contentType: ImageStoredType;
  try {
    const pipeline = sharp(input, {
      animated,
      limitInputPixels: animated ? IMAGE_LIMITS.maxAnimatedPixels : IMAGE_LIMITS.maxInputPixels,
      failOn: 'error',
    })
      .timeout({ seconds: TIMEOUT_SECONDS })
      .resize({ width: IMAGE_LIMITS.maxWidth, withoutEnlargement: true });
    if (animated) {
      contentType = 'image/gif';
      output = await pipeline.gif({ effort: 7 }).toBuffer({ resolveWithObject: true });
    } else {
      pipeline.rotate();
      const transparent = meta.hasAlpha === true;
      if (transparent || meta.format === 'png' || meta.format === 'gif') {
        contentType = 'image/png';
        output = await pipeline
          .png({ compressionLevel: 9, adaptiveFiltering: true })
          .toBuffer({ resolveWithObject: true });
      } else {
        contentType = 'image/jpeg';
        output = await pipeline
          .flatten({ background: '#ffffff' })
          .jpeg({ quality: 82, mozjpeg: true })
          .toBuffer({ resolveWithObject: true });
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    if (/pixel limit/i.test(message)) throw tooManyPixels();
    if (/timeout/i.test(message)) {
      throw new AppError(413, 'IMAGE_TOO_LARGE', 'The image took too long to process.');
    }
    throw new AppError(422, 'UNREADABLE_IMAGE', 'The file could not be read as an image.');
  }

  if (output.data.length > IMAGE_LIMITS.maxStoredBytes) {
    throw new AppError(
      413,
      'IMAGE_TOO_LARGE',
      `Even optimised, the image is larger than ${IMAGE_LIMITS.maxStoredBytes / 1024 / 1024} MB. Use a smaller or shorter one.`,
    );
  }
  return {
    data: output.data,
    contentType,
    width: output.info.width,
    height: animated ? (output.info.pageHeight ?? output.info.height) : output.info.height,
    sha256: createHash('sha256').update(output.data).digest('hex'),
  };
}
