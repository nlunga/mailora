import { sql } from 'drizzle-orm';
import type { Database } from '../db/client.js';

export interface AudienceCountsFoldResult {
  folded: number;
  /** True if it stopped at `maxBatches` with changes possibly left for the next run. */
  truncated: boolean;
}

/**
 * Fold pending audience count changes into the totals (AUD-337, ADR-0021), in
 * bounded batches so a backlog never makes one long transaction. Correct to
 * skip or repeat: the audience list adds any unfolded changes itself.
 */
export async function foldAudienceCounts(
  db: Database,
  { batchSize = 100_000, maxBatches = 20 }: { batchSize?: number; maxBatches?: number } = {},
): Promise<AudienceCountsFoldResult> {
  let folded = 0;
  for (let batch = 0; batch < maxBatches; batch += 1) {
    const result = await db.execute<{ folded: string }>(
      sql`select audience_counts_compact(${batchSize}) as folded`,
    );
    const count = Number(result.rows[0]?.folded ?? 0);
    folded += count;
    if (count < batchSize) return { folded, truncated: false };
  }
  return { folded, truncated: true };
}
