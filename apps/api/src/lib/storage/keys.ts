/** Storage keys and the store interface (ADR-0022). */
import { randomBytes } from 'node:crypto';
import type { ImageStoredType } from '@mailora/shared';

export const KEY_PATTERN = /^[a-z0-9]{2}\/[A-Za-z0-9]{32}\.(jpg|png|gif)$/;

export const EXTENSIONS: Record<ImageStoredType, 'jpg' | 'png' | 'gif'> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
};

export const CONTENT_TYPES: Record<'jpg' | 'png' | 'gif', ImageStoredType> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
};

/** Stored files never change (a new upload gets a new key): cache them for a year. */
export const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** A new random key: 32 characters from 62 (about 190 bits). */
export function newStorageKey(contentType: ImageStoredType): string {
  // Rejection sampling keeps every character equally likely.
  let name = '';
  while (name.length < 32) {
    for (const byte of randomBytes(48)) {
      if (byte < 248 && name.length < 32) name += ALPHABET[byte % 62];
    }
  }
  return `${name.slice(0, 2).toLowerCase()}/${name}.${EXTENSIONS[contentType]}`;
}

export function assertKey(key: string): void {
  if (!KEY_PATTERN.test(key)) throw new Error('Invalid storage key');
}

export interface ImageStore {
  readonly kind: 'disk' | 's3';
  put(key: string, body: Buffer, contentType: ImageStoredType): Promise<void>;
  /** Deleting a file that is not there succeeds. */
  delete(key: string): Promise<void>;
  publicUrl(key: string): string;
  /**
   * Keys of stored files last written before `olderThan`, for the orphan
   * sweep. Files of another shape are not listed (a disk store removes its
   * own stale temporary files instead).
   */
  list(olderThan: Date): AsyncIterable<string>;
}
