import { sql } from 'drizzle-orm';
import type { Database } from '../db/client.js';

export interface SessionCleanupResult {
  deleted: number;
  batches: number;
  /** True if it stopped at `maxBatches` with rows possibly left for the next run. */
  truncated: boolean;
}

/**
 * Delete sessions past their idle or absolute expiry, in bounded batches so a
 * large backlog never holds long locks or a long transaction (AUD-009).
 */
export async function purgeExpiredSessions(
  db: Database,
  { batchSize = 5_000, maxBatches = 100 }: { batchSize?: number; maxBatches?: number } = {},
): Promise<SessionCleanupResult> {
  let deleted = 0;
  let batches = 0;
  while (batches < maxBatches) {
    const result = await db.execute(sql`
      DELETE FROM sessions
      WHERE id IN (
        SELECT id FROM sessions
        WHERE expires_at <= now() OR absolute_expires_at <= now()
        LIMIT ${batchSize}
      )`);
    const count = result.rowCount ?? 0;
    batches += 1;
    deleted += count;
    if (count < batchSize) return { deleted, batches, truncated: false };
  }
  return { deleted, batches, truncated: true };
}

/**
 * Delete one-time user tokens that are used or expired: they can never be
 * redeemed again and only identify the account. Same bounded batching.
 */
export async function purgeStaleUserTokens(
  db: Database,
  { batchSize = 5_000, maxBatches = 100 }: { batchSize?: number; maxBatches?: number } = {},
): Promise<SessionCleanupResult> {
  let deleted = 0;
  let batches = 0;
  while (batches < maxBatches) {
    const result = await db.execute(sql`
      DELETE FROM user_tokens
      WHERE id IN (
        SELECT id FROM user_tokens
        WHERE expires_at <= now() OR used_at IS NOT NULL
        LIMIT ${batchSize}
      )`);
    const count = result.rowCount ?? 0;
    batches += 1;
    deleted += count;
    if (count < batchSize) return { deleted, batches, truncated: false };
  }
  return { deleted, batches, truncated: true };
}
