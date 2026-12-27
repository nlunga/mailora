import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

/**
 * Recount audience counts from the memberships (ADR-0021), for one
 * organisation or all of them. A repair for drift, which only a change made
 * around the triggers can cause (manual SQL, disabled triggers, TRUNCATE).
 * Uses the schema-owner role, like migrations: the application role cannot.
 *
 *   npm run counts:rebuild -w @mailora/api [-- <organisation id>]
 *   docker compose run --rm migrate node dist/db/rebuild-counts.js [<organisation id>]
 */
export async function rebuildAudienceCounts(
  connectionString: string,
  organisationId: string | null,
): Promise<void> {
  const pool = new pg.Pool({ connectionString, max: 1, application_name: 'mailora-counts' });
  try {
    await pool.query('select audience_counts_rebuild($1::uuid)', [organisationId]);
  } finally {
    await pool.end();
  }
}

const isEntrypoint =
  process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isEntrypoint) {
  const url = process.env.DATABASE_MIGRATION_URL;
  const organisationId = process.argv[2] ?? null;
  if (!url) {
    process.stderr.write('DATABASE_MIGRATION_URL is not set\n');
    process.exit(1);
  }
  if (organisationId !== null && !/^[0-9a-f-]{36}$/i.test(organisationId)) {
    process.stderr.write('Give an organisation id (a UUID), or nothing for all\n');
    process.exit(1);
  }
  rebuildAudienceCounts(url, organisationId).then(
    () => process.stdout.write('Audience counts rebuilt\n'),
    (err: unknown) => {
      process.stderr.write(`Rebuild failed: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    },
  );
}
