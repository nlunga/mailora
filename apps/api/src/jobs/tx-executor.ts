import { sql, type SQL } from 'drizzle-orm';
import type { Transaction } from '../db/client.js';
import type { QueueExecutor } from './queue.js';

/**
 * Lets pg-boss write a job with the caller's transaction (its `db` option),
 * so the job exists exactly when the change that needs it commits. pg-boss
 * passes positional SQL (`$1`, `$2`, …); each placeholder becomes a bound
 * parameter, never text.
 */
export function transactionExecutor(tx: Transaction): QueueExecutor {
  return {
    async executeSql(text, values = []) {
      const parts = text.split(/\$(\d+)/);
      const chunks: SQL[] = [];
      parts.forEach((part, i) => {
        if (i % 2 === 0) {
          if (part) chunks.push(sql.raw(part));
        } else {
          const index = Number(part) - 1;
          if (!(index >= 0 && index < values.length)) {
            throw new Error(`Query parameter $${part} has no value`);
          }
          chunks.push(sql`${values[index]}`);
        }
      });
      const result = await tx.execute(sql.join(chunks, sql.raw('')));
      return { rows: result.rows };
    },
  };
}
