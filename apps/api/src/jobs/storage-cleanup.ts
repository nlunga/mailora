import { sql } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import type { ImageStore } from '../lib/storage/index.js';

export interface StorageCleanupResult {
  deleted: number;
  failed: number;
}

/**
 * Delete stored files whose image rows are gone (ADR-0022): queued by a
 * trigger, taken with a lease, retried with backoff when the store fails.
 */
export async function cleanUpStorage(
  db: Database,
  store: ImageStore,
  { batchSize = 200, maxBatches = 10 }: { batchSize?: number; maxBatches?: number } = {},
): Promise<StorageCleanupResult> {
  let deleted = 0;
  let failed = 0;
  for (let batch = 0; batch < maxBatches; batch += 1) {
    const due = (
      await db.execute<{ id: string; storage_key: string }>(
        sql`select id, storage_key from app_storage_deletions_take(${batchSize})`,
      )
    ).rows;
    if (due.length === 0) break;
    const done: string[] = [];
    for (const item of due) {
      try {
        await store.delete(item.storage_key);
        done.push(item.id);
      } catch (err) {
        failed += 1;
        const message = err instanceof Error ? err.message : String(err);
        await db.execute(sql`select app_storage_deletion_failed(${item.id}, ${message})`);
      }
    }
    if (done.length > 0) {
      await db.execute(
        sql`select app_storage_deletion_done(string_to_array(${done.join(',')}, ',')::bigint[])`,
      );
      deleted += done.length;
    }
    if (due.length < batchSize) break;
  }
  return { deleted, failed };
}

/**
 * Queue files that have no image row (AUD-426): a crash between storing a
 * file and committing its row, or files added after a backup that was then
 * restored. Only files older than a day, so an upload in progress is never
 * touched; the database queues a key only when no row has it.
 */
export async function sweepOrphanFiles(
  db: Database,
  store: ImageStore,
  { now = new Date(), batchSize = 1000 }: { now?: Date; batchSize?: number } = {},
): Promise<{ listed: number; queued: number }> {
  const olderThan = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  let listed = 0;
  let queued = 0;
  let batch: string[] = [];
  const flush = async () => {
    if (batch.length === 0) return;
    const [row] = (
      await db.execute<{ n: number }>(
        sql`select app_storage_orphans_queue(${`{${batch.join(',')}}`}::text[]) as n`,
      )
    ).rows;
    queued += Number(row?.n ?? 0);
    batch = [];
  };
  for await (const key of store.list(olderThan)) {
    listed += 1;
    batch.push(key);
    if (batch.length >= batchSize) await flush();
  }
  await flush();
  return { listed, queued };
}
