/**
 * Prints pg-boss schema SQL for a Drizzle custom migration (ADR-0002).
 *
 *   npx tsx scripts/pgboss-sql.ts install            # initial schema
 *   npx tsx scripts/pgboss-sql.ts migrate <version>  # upgrade from schema <version>
 *
 * pg-boss wraps its plans in BEGIN/COMMIT. Drizzle already runs each migration
 * inside a transaction, and a COMMIT there would end it early, so those two
 * statements are removed; the advisory lock and SET LOCAL lines stay valid.
 */
import { getConstructionPlans, getMigrationPlans } from 'pg-boss';

export const PGBOSS_SCHEMA = 'pgboss';

export function stripTransactionControl(sql: string): string {
  return sql
    .split('\n')
    .filter((line) => !/^\s*(BEGIN|COMMIT);\s*$/i.test(line))
    .join('\n')
    .trim();
}

const [command, version] = process.argv.slice(2);
let sql: string;
if (command === 'install') {
  sql = getConstructionPlans(PGBOSS_SCHEMA);
} else if (command === 'migrate' && version && /^\d+$/.test(version)) {
  sql = getMigrationPlans(PGBOSS_SCHEMA, Number(version));
} else {
  process.stderr.write('usage: pgboss-sql.ts install | migrate <fromVersion>\n');
  process.exit(1);
}
process.stdout.write(`${stripTransactionControl(sql)}\n`);
