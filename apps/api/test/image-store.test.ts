import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DeleteObjectCommand, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { imageStorageProblems } from '../src/config.js';
import {
  DiskImageStore,
  S3ImageStore,
  createImageStore,
  newStorageKey,
  KEY_PATTERN,
} from '../src/lib/storage/index.js';

describe('storage keys', () => {
  it('are random, sharded and end in the stored type', () => {
    const keys = new Set(Array.from({ length: 200 }, () => newStorageKey('image/png')));
    expect(keys.size).toBe(200);
    for (const key of keys) {
      expect(key).toMatch(KEY_PATTERN);
      expect(key.slice(0, 2)).toBe(key.slice(3, 5).toLowerCase());
    }
    expect(newStorageKey('image/jpeg')).toMatch(/\.jpg$/);
    expect(newStorageKey('image/gif')).toMatch(/\.gif$/);
  });
});

describe('the disk store', () => {
  it('writes, opens and deletes files under its directory only', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'mailora-store-'));
    const store = new DiskImageStore(dir, 'https://app.example.com/i');
    const key = newStorageKey('image/png');
    await store.put(key, Buffer.from('png'), 'image/png');
    expect(readFileSync(path.join(dir, key), 'utf8')).toBe('png');
    expect(store.publicUrl(key)).toBe(`https://app.example.com/i/${key}`);
    expect((await store.open(key))?.size).toBe(3);
    await store.delete(key);
    await store.delete(key); // idempotent
    expect(existsSync(path.join(dir, key))).toBe(false);
    expect(await store.open(key)).toBeNull();
    await expect(store.put('../escape.png', Buffer.from('x'), 'image/png')).rejects.toThrow();
    await expect(store.delete('../../etc/passwd')).rejects.toThrow();
  });
});

describe('the S3 store', () => {
  it('puts objects with type and long caching, deletes them, and links to the public base', async () => {
    const sent: unknown[] = [];
    const client = {
      send: async (command: unknown) => void sent.push(command),
    } as unknown as S3Client;
    const store = new S3ImageStore({
      bucket: 'mailora-images',
      client,
      publicBaseUrl: 'https://img.example.com',
      region: 'us-east-1',
      forcePathStyle: false,
    });
    const key = newStorageKey('image/jpeg');
    await store.put(key, Buffer.from('jpeg'), 'image/jpeg');
    await store.delete(key);
    expect(sent[0]).toBeInstanceOf(PutObjectCommand);
    expect((sent[0] as PutObjectCommand).input).toMatchObject({
      Bucket: 'mailora-images',
      Key: key,
      ContentType: 'image/jpeg',
      ContentLength: 4,
      CacheControl: 'public, max-age=31536000, immutable',
    });
    expect((sent[0] as PutObjectCommand).input).not.toHaveProperty('ACL');
    expect(sent[1]).toBeInstanceOf(DeleteObjectCommand);
    expect((sent[1] as DeleteObjectCommand).input).toEqual({ Bucket: 'mailora-images', Key: key });
    expect(store.publicUrl(key)).toBe(`https://img.example.com/${key}`);
    await expect(store.put('x/../../y.jpg', Buffer.from(''), 'image/jpeg')).rejects.toThrow();
  });
});

describe('choosing a store from the configuration', () => {
  it('uses the disk by default, served at /i on the app origin', () => {
    const store = createImageStore(
      {
        IMAGE_STORAGE: 'disk',
        IMAGE_STORAGE_DIR: mkdtempSync(path.join(os.tmpdir(), 'mi-')),
        IMAGE_S3_REGION: 'us-east-1',
        IMAGE_S3_FORCE_PATH_STYLE: false,
      },
      'https://app.example.com',
    );
    expect(store.kind).toBe('disk');
    expect(store.publicUrl('ab/abcdefghijklmnopqrstuvwxyzABCDEF.png')).toBe(
      'https://app.example.com/i/ab/abcdefghijklmnopqrstuvwxyzABCDEF.png',
    );
  });

  it('needs a bucket and public address for S3, and both keys or neither', () => {
    expect(imageStorageProblems({ IMAGE_STORAGE: 's3' })).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/IMAGE_S3_BUCKET/),
        expect.stringMatching(/IMAGE_PUBLIC_BASE_URL/),
      ]),
    );
    expect(
      imageStorageProblems({
        IMAGE_STORAGE: 's3',
        IMAGE_S3_BUCKET: 'b',
        IMAGE_PUBLIC_BASE_URL: 'https://img.example.com',
        IMAGE_S3_ACCESS_KEY_ID: 'id',
      }),
    ).toEqual([expect.stringMatching(/both/)]);
    expect(
      imageStorageProblems({
        IMAGE_STORAGE: 's3',
        IMAGE_S3_BUCKET: 'b',
        IMAGE_PUBLIC_BASE_URL: 'https://img.example.com',
      }),
    ).toEqual([]);
  });
});
