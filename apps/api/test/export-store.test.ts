import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import type { PutObjectCommand } from '@aws-sdk/client-s3';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { loadConfig } from '../src/config.js';
import {
  DiskExportStore,
  EXPORT_KEY_PATTERN,
  S3ExportStore,
  newExportKey,
} from '../src/lib/storage/exports.js';

/** The private export store (slice B, ADR-0025). */
describe('export store', () => {
  it('makes random keys of the checked shape, and refuses any other path', async () => {
    const keys = new Set(Array.from({ length: 200 }, () => newExportKey()));
    expect(keys.size).toBe(200);
    for (const k of keys) expect(k).toMatch(EXPORT_KEY_PATTERN);
    const store = new DiskExportStore(await mkdtemp(path.join(os.tmpdir(), 'mailora-x-')));
    for (const bad of [
      '../etc/passwd',
      'ab/../../x.csv',
      'ab/short.csv',
      'AB/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA.csv',
    ]) {
      await expect(store.open(bad)).rejects.toThrow(/Invalid export storage key/);
      await expect(store.delete(bad)).rejects.toThrow(/Invalid export storage key/);
    }
  });

  it('writes to a private bucket without an ACL and reads back through the API', async () => {
    const sent: unknown[] = [];
    const client = {
      send: async (command: unknown) => {
        sent.push(command);
        if (command instanceof GetObjectCommand) {
          return { Body: Readable.from(['a,b\r\n']), ContentLength: 5 };
        }
        return {};
      },
    };
    const store = new S3ExportStore({
      bucket: 'private',
      region: 'x',
      forcePathStyle: false,
      workDir: os.tmpdir(),
      client,
    });
    const dir = await mkdtemp(path.join(os.tmpdir(), 'mailora-x-'));
    await writeFile(path.join(dir, 'f.csv'), 'a,b\r\n');
    const key = newExportKey();
    await store.put(key, path.join(dir, 'f.csv'), 5);
    const put = sent[0] as PutObjectCommand;
    expect(put.input).toMatchObject({ Bucket: 'private', Key: key, CacheControl: 'no-store' });
    expect(put.input.ACL).toBeUndefined();
    const opened = await store.open(key);
    expect(opened?.size).toBe(5);
  });

  it('refuses the public image bucket for exports', () => {
    const base = {
      DATABASE_URL: 'postgres://u:p@localhost:5432/db',
      APP_ORIGIN: 'http://localhost:5173',
    };
    expect(() => loadConfig({ ...base, EXPORT_STORAGE: 's3' })).toThrow(
      /EXPORT_S3_BUCKET must be set/,
    );
    expect(() =>
      loadConfig({
        ...base,
        IMAGE_STORAGE: 's3',
        IMAGE_S3_BUCKET: 'pics',
        IMAGE_PUBLIC_BASE_URL: 'https://pics.example.com',
        EXPORT_STORAGE: 's3',
        EXPORT_S3_BUCKET: 'pics',
      }),
    ).toThrow(/private bucket/);
    expect(
      loadConfig({ ...base, EXPORT_STORAGE: 's3', EXPORT_S3_BUCKET: 'private' }).EXPORT_S3_BUCKET,
    ).toBe('private');
  });
});
