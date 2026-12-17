import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';

/**
 * Applies pending migrations using the schema-owner role. The application role
 * (DATABASE_URL) deliberately lacks DDL rights.
 */
export async function runMigrations(connectionString: string): Promise<void> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const migrationsFolder = path.resolve(here, '../../drizzle');
  const pool = new pg.Pool({ connectionString, max: 1, application_name: 'mailora-migrate' });
  try {
    await migrate(drizzle(pool), { migrationsFolder });
  } finally {
    await pool.end();
  }
}

const isEntrypoint =
  process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isEntrypoint) {
  const url = process.env.DATABASE_MIGRATION_URL;
  if (!url) {
    process.stderr.write('DATABASE_MIGRATION_URL is not set\n');
    process.exit(1);
  }
  runMigrations(url).then(
    () => process.stdout.write('Migrations applied\n'),
    (err: unknown) => {
      process.stderr.write(
        `Migration failed: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      process.exit(1);
    },
  );
}
