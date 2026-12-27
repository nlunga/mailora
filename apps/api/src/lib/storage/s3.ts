import {
  DeleteObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import type { ImageStoredType } from '@mailora/shared';
import { assertKey, IMMUTABLE_CACHE, KEY_PATTERN, type ImageStore } from './keys.js';

export interface S3StoreOptions {
  bucket: string;
  region: string;
  endpoint?: string | undefined;
  forcePathStyle: boolean;
  accessKeyId?: string | undefined;
  secretAccessKey?: string | undefined;
  /** The bucket's public address or a CDN in front of it. */
  publicBaseUrl: string;
  /** For tests. */
  client?: Pick<S3Client, 'send'> | undefined;
}

/**
 * An S3-compatible bucket. Objects are not given an ACL: public reading is the
 * bucket's policy (or the CDN's), so buckets that refuse ACLs work too.
 */
export class S3ImageStore implements ImageStore {
  readonly kind = 's3' as const;
  private readonly client: Pick<S3Client, 'send'>;

  constructor(private readonly options: S3StoreOptions) {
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
        // A hung bucket must not hold an upload or the cleanup job (AUD-427).
        requestHandler: { connectionTimeout: 5_000, requestTimeout: 30_000 },
        // Checksums only where S3 requires them: several S3-compatible services
        // (Backblaze B2, older MinIO and R2) refuse the SDK's default CRC headers.
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
      });
  }

  async put(key: string, body: Buffer, contentType: ImageStoredType): Promise<void> {
    assertKey(key);
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.options.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        ContentLength: body.length,
        CacheControl: IMMUTABLE_CACHE,
      }),
    );
  }

  async delete(key: string): Promise<void> {
    assertKey(key);
    // S3 answers success for a key that is not there.
    await this.client.send(new DeleteObjectCommand({ Bucket: this.options.bucket, Key: key }));
  }

  publicUrl(key: string): string {
    assertKey(key);
    return `${this.options.publicBaseUrl}/${key}`;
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
          KEY_PATTERN.test(item.Key) &&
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
