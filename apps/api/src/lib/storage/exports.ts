/**
 * Where export files live (slice B, ADR-0025): a private directory or a
 * private S3-compatible bucket. Unlike images, nothing here is ever served by
 * Nginx or a bucket policy: every download goes through the API, which checks
 * the requester. Keys are random, `ab/<32 letters and digits>.csv`, and are
 * checked before any file system or bucket call.
 */
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';

/** The folder, inside the export directory, that builds write in. */
export const WORK_DIR = '.work';

export const EXPORT_KEY_PATTERN = /^[a-z0-9]{2}\/[A-Za-z0-9]{32}\.csv$/;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const SHARD = 'abcdefghijklmnopqrstuvwxyz0123456789';

export function newExportKey(): string {
  const bytes = randomBytes(34);
  let name = '';
  for (let i = 0; i < 32; i += 1) name += ALPHABET[bytes[i]! % ALPHABET.length];
  return `${SHARD[bytes[32]! % 36]}${SHARD[bytes[33]! % 36]}/${name}.csv`;
}

function assertExportKey(key: string): void {
  if (!EXPORT_KEY_PATTERN.test(key)) throw new Error('Invalid export storage key');
}

export interface ExportStore {
  readonly kind: 'disk' | 's3';
  /**
   * Where builds write their temporary files: on the exports volume, never
   * the container's small /tmp, and (on disk) the same file system as the
   * store, so a finished file is renamed into place rather than copied.
   */
  readonly workDir: string;
  /** Store the finished file at `file` (a local temporary file) under `key`. */
  put(key: string, file: string, bytes: number): Promise<void>;
  /** The file's bytes, or null when it is not there. */
  open(key: string): Promise<{ stream: Readable; size: number | null } | null>;
  delete(key: string): Promise<void>;
  /** Keys of files last written before `olderThan` (for the sweep of strays). */
  list(olderThan: Date): AsyncIterable<string>;
}

/** Files in a directory readable only by the process (0700 directories, 0600 files). */
export class DiskExportStore implements ExportStore {
  readonly kind = 'disk' as const;
  readonly root: string;
  readonly workDir: string;

  constructor(dir: string) {
    this.root = path.resolve(dir);
    this.workDir = path.join(this.root, WORK_DIR);
  }

  private file(key: string): string {
    assertExportKey(key);
    return path.join(this.root, key);
  }

  async put(key: string, file: string, _bytes: number): Promise<void> {
    const target = this.file(key);
    await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    await chmod(file, 0o600);
    try {
      // Built in workDir, on this file system: moved into place, not copied.
      await rename(file, target);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
      const temp = `${target}.${randomUUID()}.tmp`;
      try {
        await pipeline(
          createReadStream(file),
          createWriteStream(temp, { mode: 0o600, flags: 'wx' }),
        );
        await rename(temp, target);
      } catch (copyErr) {
        await rm(temp, { force: true });
        throw copyErr;
      }
    }
  }

  async open(key: string): Promise<{ stream: Readable; size: number } | null> {
    const file = this.file(key);
    try {
      const info = await stat(file);
      if (!info.isFile()) return null;
      return { stream: createReadStream(file), size: info.size };
    } catch {
      return null;
    }
  }

  async delete(key: string): Promise<void> {
    await rm(this.file(key), { force: true });
  }

  async *list(olderThan: Date): AsyncIterable<string> {
    const shards = await readdir(this.root, { withFileTypes: true }).catch(() => []);
    for (const shard of shards) {
      if (!shard.isDirectory() || !/^[a-z0-9]{2}$/.test(shard.name)) continue;
      const dir = path.join(this.root, shard.name);
      for (const name of await readdir(dir).catch(() => [] as string[])) {
        const file = path.join(dir, name);
        const info = await stat(file).catch(() => null);
        if (!info?.isFile() || info.mtime >= olderThan) continue;
        const key = `${shard.name}/${name}`;
        if (EXPORT_KEY_PATTERN.test(key)) yield key;
        else if (name.endsWith('.tmp')) await rm(file, { force: true });
      }
    }
  }
}

export interface S3ExportStoreOptions {
  bucket: string;
  region: string;
  endpoint?: string | undefined;
  forcePathStyle: boolean;
  accessKeyId?: string | undefined;
  secretAccessKey?: string | undefined;
  /** Where builds write before uploading: the exports volume (EXPORT_STORAGE_DIR). */
  workDir: string;
  /** For tests. */
  client?: Pick<S3Client, 'send'> | undefined;
}

/** A private bucket: objects are written without an ACL and read back through the API. */
export class S3ExportStore implements ExportStore {
  readonly kind = 's3' as const;
  readonly workDir: string;
  private readonly client: Pick<S3Client, 'send'>;

  constructor(private readonly options: S3ExportStoreOptions) {
    this.workDir = path.resolve(options.workDir);
    this.client =
      options.client ??
      new S3Client({
        region: options.region,
        endpoint: options.endpoint,
        forcePathStyle: options.forcePathStyle,
        credentials:
          options.accessKeyId && options.secretAccessKey
            ? { accessKeyId: options.accessKeyId, secretAccessKey: options.secretAccessKey }
            : undefined,
        maxAttempts: 3,
        requestHandler: { connectionTimeout: 5_000, requestTimeout: 120_000 },
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
      });
  }

  async put(key: string, file: string, bytes: number): Promise<void> {
    assertExportKey(key);
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.options.bucket,
        Key: key,
        Body: createReadStream(file),
        ContentLength: bytes,
        ContentType: 'text/csv; charset=utf-8',
        CacheControl: 'no-store',
      }),
    );
  }

  async open(key: string): Promise<{ stream: Readable; size: number | null } | null> {
    assertExportKey(key);
    try {
      const res = await this.client.send(
        new GetObjectCommand({ Bucket: this.options.bucket, Key: key }),
      );
      if (!res.Body) return null;
      return { stream: res.Body as Readable, size: res.ContentLength ?? null };
    } catch (err) {
      if ((err as { name?: string }).name === 'NoSuchKey') return null;
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    assertExportKey(key);
    await this.client.send(new DeleteObjectCommand({ Bucket: this.options.bucket, Key: key }));
  }

  async *list(olderThan: Date): AsyncIterable<string> {
    let token: string | undefined;
    do {
      const page = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.options.bucket,
          ContinuationToken: token,
          MaxKeys: 1000,
        }),
      );
      for (const item of page.Contents ?? []) {
        if (
          item.Key &&
          EXPORT_KEY_PATTERN.test(item.Key) &&
          item.LastModified &&
          item.LastModified < olderThan
        ) {
          yield item.Key;
        }
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
  }
}

export interface ExportStoreConfig {
  EXPORT_STORAGE: 'disk' | 's3';
  EXPORT_STORAGE_DIR: string;
  EXPORT_S3_BUCKET?: string | undefined;
  IMAGE_S3_REGION: string;
  IMAGE_S3_ENDPOINT?: string | undefined;
  IMAGE_S3_FORCE_PATH_STYLE: boolean;
  IMAGE_S3_ACCESS_KEY_ID?: string | undefined;
  IMAGE_S3_SECRET_ACCESS_KEY?: string | undefined;
}

/** The bucket shares the image settings' region, endpoint and credentials, but not the bucket. */
export function createExportStore(config: ExportStoreConfig): ExportStore {
  if (config.EXPORT_STORAGE === 's3') {
    return new S3ExportStore({
      bucket: config.EXPORT_S3_BUCKET!,
      region: config.IMAGE_S3_REGION,
      endpoint: config.IMAGE_S3_ENDPOINT,
      forcePathStyle: config.IMAGE_S3_FORCE_PATH_STYLE,
      accessKeyId: config.IMAGE_S3_ACCESS_KEY_ID,
      secretAccessKey: config.IMAGE_S3_SECRET_ACCESS_KEY,
      workDir: path.join(config.EXPORT_STORAGE_DIR, WORK_DIR),
    });
  }
  return new DiskExportStore(config.EXPORT_STORAGE_DIR);
}
