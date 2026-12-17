import pg from 'pg';

/** Start every run from an empty e2e database (schema already migrated). */
export default async function globalSetup(): Promise<void> {
  const url = process.env.E2E_DATABASE_MIGRATION_URL!;
  if (!new URL(url).pathname.endsWith('_e2e')) {
    throw new Error('Refusing to reset a database whose name does not end in _e2e');
  }
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(
      'TRUNCATE audit_logs, sessions, memberships, organisations, users RESTART IDENTITY CASCADE',
    );
  } finally {
    await client.end();
  }
}
