import { createReadStream, type ReadStream } from 'node:fs';
import { mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ImageStoredType } from '@mailora/shared';
import { assertKey, KEY_PATTERN, type ImageStore } from './keys.js';

/** Files in a directory: `<dir>/ab/<name>.jpg`, world-readable for Nginx. */
export class DiskImageStore implements ImageStore {
  readonly kind = 'disk' as const;
  readonly root: string;

  constructor(
    dir: string,
    private readonly publicBaseUrl: string,
  ) {
    this.root = path.resolve(dir);
  }

  private file(key: string): string {
    assertKey(key);
    return path.join(this.root, key);
  }

  async put(key: string, body: Buffer, _contentType: ImageStoredType): Promise<void> {
    const target = this.file(key);
    await mkdir(path.dirname(target), { recursive: true, mode: 0o755 });
    // Written whole, then renamed: a reader never sees half a file.
    const temp = `${target}.${randomUUID()}.tmp`;
    try {
      await writeFile(temp, body, { mode: 0o644, flag: 'wx' });
      await rename(temp, target);
    } catch (err) {
      await rm(temp, { force: true });
      throw err;
    }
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
        if (KEY_PATTERN.test(key)) yield key;
        // A temporary file left by a crash mid-write.
        else if (name.endsWith('.tmp')) await rm(file, { force: true });
      }
    }
  }

  async delete(key: string): Promise<void> {
    await rm(this.file(key), { force: true });
  }

  publicUrl(key: string): string {
    assertKey(key);
    return `${this.publicBaseUrl}/${key}`;
  }

  /** The file for serving, or null when there is none. */
  async open(key: string): Promise<{ stream: ReadStream; size: number } | null> {
    const file = this.file(key);
    try {
      const info = await stat(file);
      if (!info.isFile()) return null;
      return { stream: createReadStream(file), size: info.size };
    } catch {
      return null;
    }
  }
}
