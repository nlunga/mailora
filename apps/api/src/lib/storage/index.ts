/**
 * Where image files live (ADR-0022): a directory (a Docker volume in
 * production) or an S3-compatible bucket. Keys are random and unguessable,
 * `ab/<32 letters and digits>.jpg`, and checked against KEY_PATTERN before
 * any file system or bucket call, so no caller can reach another path.
 */
import type { ImageStore } from './keys.js';
import { DiskImageStore } from './disk.js';
import { S3ImageStore, type S3StoreOptions } from './s3.js';

export interface ImageStoreConfig {
  IMAGE_STORAGE: 'disk' | 's3';
  IMAGE_STORAGE_DIR: string;
  IMAGE_PUBLIC_BASE_URL?: string | undefined;
  IMAGE_S3_BUCKET?: string | undefined;
  IMAGE_S3_REGION: string;
  IMAGE_S3_ENDPOINT?: string | undefined;
  IMAGE_S3_FORCE_PATH_STYLE: boolean;
  IMAGE_S3_ACCESS_KEY_ID?: string | undefined;
  IMAGE_S3_SECRET_ACCESS_KEY?: string | undefined;
}

export function createImageStore(
  config: ImageStoreConfig,
  appOrigin: string,
  s3Client?: S3StoreOptions['client'],
): ImageStore {
  const base = config.IMAGE_PUBLIC_BASE_URL ?? `${new URL(appOrigin).origin}/i`;
  if (config.IMAGE_STORAGE === 's3') {
    return new S3ImageStore({
      bucket: config.IMAGE_S3_BUCKET!,
      region: config.IMAGE_S3_REGION,
      endpoint: config.IMAGE_S3_ENDPOINT,
      forcePathStyle: config.IMAGE_S3_FORCE_PATH_STYLE,
      accessKeyId: config.IMAGE_S3_ACCESS_KEY_ID,
      secretAccessKey: config.IMAGE_S3_SECRET_ACCESS_KEY,
      publicBaseUrl: base,
      client: s3Client,
    });
  }
  return new DiskImageStore(config.IMAGE_STORAGE_DIR, base);
}

export { DiskImageStore, S3ImageStore };
export * from './keys.js';
