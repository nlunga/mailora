import { runMigrations } from '../src/db/migrate.js';

export default async function setup(): Promise<void> {
  const url = process.env.DATABASE_MIGRATION_URL;
  if (!url) throw new Error('DATABASE_MIGRATION_URL must be set for integration tests');
  if (!new URL(url).pathname.endsWith('_test')) {
    // Tests truncate tables. Refuse to run against anything but a *_test database.
    throw new Error('Refusing to run integration tests against a non-test database');
  }
  await runMigrations(url);
}
