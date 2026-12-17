import { sql } from 'drizzle-orm';
import type { Database, Transaction } from './client.js';

export interface TenantContext {
  /** Organisation whose rows the transaction may read and write. */
  organisationId: string | null;
  /** Acting user; lets RLS expose the user's own memberships across organisations. */
  userId: string | null;
}

/**
 * Scope the current transaction for PostgreSQL row-level security.
 * `set_config(..., true)` is transaction-local, so the setting can never leak to
 * another request through a pooled connection.
 */
export async function setTenantContext(tx: Transaction, ctx: TenantContext): Promise<void> {
  await tx.execute(
    sql`select set_config('app.org_id', ${ctx.organisationId ?? ''}, true),
               set_config('app.user_id', ${ctx.userId ?? ''}, true)`,
  );
}

/**
 * Run `fn` inside a transaction scoped to a tenant. All reads and writes of
 * tenant-owned tables must go through this (or `setTenantContext`); without a
 * context, RLS hides every tenant row from the application role.
 */
export function withTenant<T>(
  db: Database,
  ctx: TenantContext,
  fn: (tx: Transaction) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await setTenantContext(tx, ctx);
    return fn(tx);
  });
}
