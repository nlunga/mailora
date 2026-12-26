import pg from 'pg';
import { runMigrations } from '../apps/api/src/db/migrate';
import { UNLIMITED_PLAN_SQL } from '../apps/api/test/unlimited-plan';

/** Bring the e2e database to the latest schema, then start every run from empty tables. */
export default async function globalSetup(): Promise<void> {
  const url = process.env.E2E_DATABASE_MIGRATION_URL!;
  if (!new URL(url).pathname.endsWith('_e2e')) {
    throw new Error('Refusing to reset a database whose name does not end in _e2e');
  }
  // New migrations used to need a manual step here; a missing table only
  // showed up as a 500 in the browser.
  await runMigrations(url);
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(UNLIMITED_PLAN_SQL);
    await client.query(
      'TRUNCATE audit_logs, sessions, memberships, organisations, users RESTART IDENTITY CASCADE',
    );
  } finally {
    await client.end();
  }
}
