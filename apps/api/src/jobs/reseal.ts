/**
 * Data key rotation (ADR-0034): seals every stored secret again under the
 * current `DATA_ENCRYPTION_KEY`, so the previous key can be retired.
 *
 * Runs in the worker while `DATA_ENCRYPTION_KEY_PREVIOUS` is set: at start
 * and hourly. Organisations with old values are found by an ids-only
 * function; each one's rows are then read, opened and sealed again inside
 * that organisation's tenant transaction, under RLS like any other write.
 *
 * A row is written only if its value is still the one read (a secret changed
 * meanwhile, by a user or a webhook rotation, is left alone: it was sealed
 * under the current key anyway). A value no configured key opens is counted
 * and named by table and id only; never its content.
 */
import { sql } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { withTenant } from '../db/tenant.js';
import { dkimKeyContext } from '../delivery/dkim.js';
import type { SecretBox } from '../lib/secret-box.js';
import { WEBHOOK_ENDPOINT_CONTEXT } from '../modules/webhooks/emit.js';
import { authorizationContext } from '../modules/billing/service.js';
import { WEBHOOK_SECRET_CONTEXT } from './automations.js';

/** Every sealed column, with how its context is built from its row. */
export const SEALED_COLUMNS = [
  {
    table: 'sending_domains',
    id: 'id',
    column: 'dkim_private_key_enc',
    context: (org: string, id: string) => dkimKeyContext(org, id),
  },
  {
    // A DKIM rotation's next key (ADR-0035), under the same row context.
    table: 'sending_domains',
    id: 'id',
    column: 'dkim_next_private_key_enc',
    context: (org: string, id: string) => dkimKeyContext(org, id),
  },
  {
    table: 'automations',
    id: 'id',
    column: 'webhook_secret_enc',
    context: (_org: string, id: string) => WEBHOOK_SECRET_CONTEXT(id),
  },
  {
    table: 'webhook_endpoints',
    id: 'id',
    column: 'secret_enc',
    context: (org: string, id: string) => WEBHOOK_ENDPOINT_CONTEXT(org, id),
  },
  {
    table: 'organisation_subscriptions',
    id: 'organisation_id',
    column: 'provider_authorization_enc',
    context: (org: string) => authorizationContext(org),
  },
] as const;

export const RESEAL_LIMITS = {
  /** Rows read per query. */
  batch: 200,
  /** Organisations listed per query, in id order; a run pages on after the last. */
  organisations: 500,
  /** Stop starting new work after this long (the job expires at 10 minutes). */
  budgetMs: 4 * 60_000,
};

export interface ResealOutcome {
  organisations: number;
  resealed: number;
  /** Values no configured key opens, as `table:id`. */
  unreadable: string[];
  /** Organisations still holding a value under an old key after this run. */
  remaining: number;
}

export interface ResealDeps {
  db: Database;
  secretBox: SecretBox;
  now?: () => number;
  signal?: AbortSignal;
}

async function organisationsWithOldSeals(
  db: Database,
  prefix: string,
  after: string | null,
): Promise<string[]> {
  const result = await db.execute<{ id: string }>(
    sql`select id from app_organisations_with_old_seals(${prefix}, ${after}::uuid) as id
        limit ${RESEAL_LIMITS.organisations}`,
  );
  return result.rows.map((r) => r.id);
}

async function countOrganisationsWithOldSeals(db: Database, prefix: string): Promise<number> {
  const result = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from app_organisations_with_old_seals(${prefix})`,
  );
  return result.rows[0]?.n ?? 0;
}

export async function handleReseal(deps: ResealDeps): Promise<ResealOutcome> {
  const now = deps.now ?? Date.now;
  const started = now();
  const prefix = deps.secretBox.currentPrefix;
  const outcome: ResealOutcome = { organisations: 0, resealed: 0, unreadable: [], remaining: 0 };
  const outOfTime = () => deps.signal?.aborted || now() - started > RESEAL_LIMITS.budgetMs;

  // In id order, paging on after the last organisation listed: one whose
  // values no key opens stays listed, and must not hold up those after it.
  let after: string | null = null;
  run: for (;;) {
    const page = await organisationsWithOldSeals(deps.db, prefix, after);
    for (const org of page) {
      if (outOfTime()) break run;
      after = org;
      outcome.organisations += 1;
      for (const c of SEALED_COLUMNS) {
        const skipped: string[] = [];
        for (;;) {
          if (outOfTime()) break run;
          const done = await withTenant(
            deps.db,
            { organisationId: org, userId: null },
            async (tx) => {
              const rows = (
                await tx.execute<{ id: string; sealed: string }>(sql`
              select ${sql.identifier(c.id)}::text as id, ${sql.identifier(c.column)} as sealed
              from ${sql.identifier(c.table)}
              where organisation_id = ${org}
                and ${sql.identifier(c.column)} is not null
                and left(${sql.identifier(c.column)}, ${prefix.length}) <> ${prefix}
                and not (${sql.identifier(c.id)}::text = any(string_to_array(${skipped.join(',')}, ',')))
              order by ${sql.identifier(c.id)}
              limit ${RESEAL_LIMITS.batch}`)
              ).rows;
              for (const row of rows) {
                const context = c.context(org, row.id);
                let resealed: string;
                try {
                  resealed = deps.secretBox.seal(deps.secretBox.open(row.sealed, context), context);
                } catch {
                  skipped.push(row.id);
                  outcome.unreadable.push(`${c.table}:${row.id}`);
                  continue;
                }
                const updated = await tx.execute(sql`
              update ${sql.identifier(c.table)} set ${sql.identifier(c.column)} = ${resealed}
              where organisation_id = ${org} and ${sql.identifier(c.id)}::text = ${row.id}
                and ${sql.identifier(c.column)} = ${row.sealed}`);
                if ((updated.rowCount ?? 0) > 0) outcome.resealed += 1;
              }
              return rows.length < RESEAL_LIMITS.batch;
            },
          );
          if (done) break;
        }
      }
    }
    if (page.length < RESEAL_LIMITS.organisations) break;
  }
  outcome.remaining = await countOrganisationsWithOldSeals(deps.db, prefix);
  return outcome;
}

/** How the worker reports a run: counts and `table:id` only, never a value. */
export function resealReport(outcome: ResealOutcome): {
  level: 'error' | 'info';
  message: string;
  fields: Omit<ResealOutcome, 'unreadable'> & { unreadable: string[]; unreadableCount: number };
} {
  const fields = {
    ...outcome,
    unreadable: outcome.unreadable.slice(0, 20),
    unreadableCount: outcome.unreadable.length,
  };
  if (outcome.unreadable.length > 0) {
    return { level: 'error', message: 'stored secrets that no configured data key opens', fields };
  }
  if (outcome.remaining === 0) {
    return {
      level: 'info',
      message:
        'every stored secret uses the current data key: DATA_ENCRYPTION_KEY_PREVIOUS can be removed',
      fields,
    };
  }
  return {
    level: 'info',
    message: 'stored secrets sealed again under the current data key',
    fields,
  };
}

/** The queue calls the worker makes at start (ADR-0034). */
export interface ResealScheduler {
  schedule(name: string, cron: string): Promise<unknown>;
  unschedule(name: string): Promise<unknown>;
  send(
    name: string,
    data: object,
    options: { singletonKey: string; singletonSeconds: number },
  ): Promise<unknown>;
}

/**
 * Hourly, and once at start so a rotation does not wait for the hour, while a
 * previous key is set; off otherwise. Several workers starting together
 * create one start job (a 10-minute singleton slot).
 */
export async function scheduleReseal(
  boss: ResealScheduler,
  secretBox: Pick<SecretBox, 'hasPreviousKeys'>,
  queue: string,
  cron: string,
): Promise<void> {
  if (!secretBox.hasPreviousKeys) {
    await boss.unschedule(queue);
    return;
  }
  await boss.schedule(queue, cron);
  await boss.send(queue, {}, { singletonKey: 'start', singletonSeconds: 600 });
}
