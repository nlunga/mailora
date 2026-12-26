import { and, asc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import { reserveContacts } from '../billing/entitlements.js';
import {
  IMPORT_LIMITS,
  hasPermission,
  validateImportRow,
  type ImportFieldDefinition,
  type ImportOptions,
  type ImportRowOutcome,
  type ValidImportRow,
} from '@mailora/shared';
import type { Database, Transaction } from '../../db/client.js';
import {
  audienceMemberships,
  audiences,
  contactImportRows,
  contactImports,
  contacts,
  contactTags,
  customFields,
  suppressedAddresses,
  tags,
} from '../../db/schema/index.js';
import { withTenant } from '../../db/tenant.js';
import { recordAudit } from '../../lib/audit.js';
import { AppError } from '../../lib/errors.js';
import { requireMembership } from '../../lib/organisation-scope.js';
import type { ContactImportJob } from '../../jobs/queue.js';
import {
  emailHash,
  recordContactEvents,
  type EventContext,
  type EventInput,
} from '../contacts/service.js';

/** Rows imported per transaction. */
export const IMPORT_BATCH_SIZE = 500;
/** Job runs allowed before an import is marked failed (pg-boss retries failed runs). */
export const MAX_IMPORT_ATTEMPTS = 3;

export type ImportJobResult =
  | { status: 'completed'; processed: number }
  | { status: 'failed'; reason: string }
  | { status: 'skipped'; reason: string };

interface Plan {
  importId: string;
  ctx: EventContext;
  options: ImportOptions;
  fields: Map<string, ImportFieldDefinition>;
  tagNames: Map<string, string>;
}

const DUPLICATE_ROW = 'Duplicate of an earlier row in this file';

/**
 * Run (or resume) one contact import. Each batch commits on its own with its
 * row outcomes, so a crash or retry continues from the first unprocessed row
 * and never imports a row twice. Cancelling stops it between batches.
 */
export async function processContactImport(
  db: Database,
  job: ContactImportJob,
  { batchSize = IMPORT_BATCH_SIZE }: { batchSize?: number } = {},
): Promise<ImportJobResult> {
  const tenant = { organisationId: job.organisationId, userId: null };
  const claimed = await withTenant(db, tenant, (tx) => claimRun(tx, job));
  if (!('id' in claimed)) return claimed;
  const planned = await withTenant(db, tenant, (tx) => planImport(tx, job, claimed));
  if (!('ctx' in planned)) return planned;
  const plan = planned;

  let after = 0;
  let processed = 0;
  for (;;) {
    const step = await withTenant(
      db,
      { organisationId: job.organisationId, userId: plan.ctx.actorUserId },
      (tx) => importBatch(tx, job, plan, after, batchSize),
    );
    if (step === 'cancelled') return { status: 'skipped', reason: 'cancelled' };
    if (step === 'done') break;
    after = step.lastRow;
    processed += step.count;
  }

  await withTenant(db, { organisationId: job.organisationId, userId: null }, async (tx) => {
    const [done] = await tx
      .update(contactImports)
      .set({
        status: 'completed',
        completedAt: new Date(),
        rowsExpireAt: sql`now() + ${`${IMPORT_LIMITS.rowRetentionDays} days`}::interval`,
      })
      .where(and(eq(contactImports.id, job.importId), eq(contactImports.status, 'processing')))
      .returning();
    if (!done) return;
    await recordAudit(tx, {
      organisationId: job.organisationId,
      actorUserId: done.createdByUserId,
      action: 'contacts.imported',
      targetType: 'contact_import',
      targetId: done.id,
      metadata: {
        rows: done.totalRows,
        created: done.createdCount,
        updated: done.updatedCount,
        unchanged: done.unchangedCount,
        skipped: done.skippedCount,
        failed: done.failedCount,
      },
    });
  });
  return { status: 'completed', processed };
}

async function failImport(tx: Transaction, importId: string, message: string) {
  await tx
    .update(contactImports)
    .set({
      status: 'failed',
      errorMessage: message,
      completedAt: new Date(),
      rowsExpireAt: sql`now() + ${`${IMPORT_LIMITS.rowRetentionDays} days`}::interval`,
    })
    .where(eq(contactImports.id, importId));
}

/**
 * Lock the import and count this run as an attempt. Committed on its own, so
 * a run that dies early still uses up an attempt (and a stuck import cannot
 * retry forever without being marked failed).
 */
async function claimRun(
  tx: Transaction,
  job: ContactImportJob,
): Promise<typeof contactImports.$inferSelect | ImportJobResult> {
  const [imp] = await tx
    .select()
    .from(contactImports)
    .where(
      and(
        eq(contactImports.id, job.importId),
        eq(contactImports.organisationId, job.organisationId),
      ),
    )
    .for('update');
  if (!imp) return { status: 'skipped', reason: 'not_found' };
  if (imp.status !== 'queued' && imp.status !== 'processing') {
    return { status: 'skipped', reason: imp.status };
  }
  const attempts = imp.attempts + 1;
  if (attempts > MAX_IMPORT_ATTEMPTS) {
    await failImport(tx, imp.id, 'The import stopped after repeated errors. Try again later.');
    return { status: 'failed', reason: 'attempts' };
  }
  await tx
    .update(contactImports)
    .set({
      attempts,
      status: 'processing',
      startedAt: imp.startedAt ?? new Date(),
      lastActivityAt: new Date(),
    })
    .where(eq(contactImports.id, imp.id));
  return imp;
}

/**
 * Re-check that whoever started the import may still import, and resolve its
 * options against current data. Runs after the attempt is committed.
 */
async function planImport(
  tx: Transaction,
  job: ContactImportJob,
  imp: typeof contactImports.$inferSelect,
): Promise<Plan | ImportJobResult> {
  const options = imp.options;
  const actor = imp.createdByUserId;
  // The import runs with its creator's authority: it stops if they have since
  // left the organisation or lost the import permission.
  let allowed = false;
  if (actor && options) {
    try {
      const role = await requireMembership(tx, job.organisationId, actor);
      allowed = hasPermission(role, 'contacts:import');
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
    }
  }
  if (!actor || !options || !allowed) {
    await failImport(
      tx,
      imp.id,
      'The person who started this import can no longer import contacts in this organisation.',
    );
    return { status: 'failed', reason: 'not_permitted' };
  }

  if (options.audienceId) {
    const [audience] = await tx
      .select({ id: audiences.id })
      .from(audiences)
      .where(
        and(eq(audiences.organisationId, job.organisationId), eq(audiences.id, options.audienceId)),
      );
    if (!audience) {
      await failImport(tx, imp.id, 'The audience was deleted before the import ran.');
      return { status: 'failed', reason: 'audience_deleted' };
    }
  }
  const fieldRows = await tx
    .select({ id: customFields.id, label: customFields.label, type: customFields.type })
    .from(customFields)
    .where(eq(customFields.organisationId, job.organisationId));
  // Tags deleted since the import was started are left out.
  const tagRows =
    options.tagIds.length === 0
      ? []
      : await tx
          .select({ id: tags.id, name: tags.name })
          .from(tags)
          .where(
            and(eq(tags.organisationId, job.organisationId), inArray(tags.id, options.tagIds)),
          );

  return {
    importId: imp.id,
    ctx: { organisationId: job.organisationId, actorUserId: actor, ipAddress: null },
    options,
    fields: new Map(fieldRows.map((f) => [f.id, f])),
    tagNames: new Map(tagRows.map((t) => [t.id, t.name])),
  };
}

interface RowResult {
  outcome: ImportRowOutcome;
  error: string | null;
}

async function importBatch(
  tx: Transaction,
  job: ContactImportJob,
  plan: Plan,
  after: number,
  batchSize: number,
): Promise<'done' | 'cancelled' | { lastRow: number; count: number }> {
  const orgId = job.organisationId;
  // Lock the import row: a concurrent cancel waits for this batch, and a
  // second runner (after a job expiry) waits instead of racing.
  const [imp] = await tx
    .select({ status: contactImports.status })
    .from(contactImports)
    .where(eq(contactImports.id, job.importId))
    .for('update');
  if (imp?.status !== 'processing') return 'cancelled';

  const rows = await tx
    .select({
      rowNumber: contactImportRows.rowNumber,
      values: contactImportRows.values,
      error: contactImportRows.error,
    })
    .from(contactImportRows)
    .where(
      and(
        eq(contactImportRows.importId, job.importId),
        gt(contactImportRows.rowNumber, after),
        isNull(contactImportRows.outcome),
      ),
    )
    .orderBy(asc(contactImportRows.rowNumber))
    .limit(batchSize);
  if (rows.length === 0) return 'done';

  const results = new Map<number, RowResult>();
  const valid: Array<{ rowNumber: number; row: ValidImportRow }> = [];
  const seen = new Set<string>();
  for (const r of rows) {
    if (r.error) {
      results.set(r.rowNumber, { outcome: 'failed', error: r.error });
      continue;
    }
    const v = validateImportRow(r.values, plan.options.columns, plan.fields);
    if (!v.ok) {
      results.set(r.rowNumber, { outcome: 'failed', error: v.error });
    } else if (seen.has(v.email)) {
      results.set(r.rowNumber, { outcome: 'skipped', error: DUPLICATE_ROW });
    } else {
      seen.add(v.email);
      valid.push({ rowNumber: r.rowNumber, row: v });
    }
  }

  // Duplicates of rows imported by earlier batches. Only rows that imported
  // record a hash, so the first *valid* occurrence of an address wins, and
  // the comparison uses the validator's normalisation. Survives retries.
  const hashes = new Map(valid.map((v) => [v.rowNumber, emailHash(v.row.email)]));
  if (valid.length > 0) {
    const earlier = new Set(
      (
        await tx
          .select({ hash: contactImportRows.emailHash })
          .from(contactImportRows)
          .where(
            and(
              eq(contactImportRows.importId, job.importId),
              inArray(contactImportRows.emailHash, [...hashes.values()]),
            ),
          )
      ).map((r) => r.hash),
    );
    for (let i = valid.length - 1; i >= 0; i -= 1) {
      const v = valid[i]!;
      if (earlier.has(hashes.get(v.rowNumber)!)) {
        results.set(v.rowNumber, { outcome: 'skipped', error: DUPLICATE_ROW });
        valid.splice(i, 1);
      }
    }
  }

  const contactIdByRow = new Map<number, string>();
  if (valid.length > 0) {
    await upsertContacts(tx, plan, valid, results, contactIdByRow);
    const contactIds = [...contactIdByRow.values()];
    await addMemberships(tx, plan, contactIds);
    await addTags(tx, plan, contactIds);
  }

  // Outcomes in one statement. Imported rows drop their raw values at once;
  // failed and skipped rows keep them for the error report.
  const imported = new Set<ImportRowOutcome>(['created', 'updated', 'unchanged']);
  const outcomes = [...results].map(([n, r]) => ({
    n,
    o: r.outcome,
    e: r.error,
    h: imported.has(r.outcome) ? (hashes.get(n) ?? null) : null,
  }));
  await tx.execute(sql`
    update contact_import_rows r
    set outcome = v.o::import_row_outcome,
        error = v.e,
        email_hash = v.h,
        "values" = case when v.o in ('created', 'updated', 'unchanged') then '[]'::jsonb else r."values" end
    from jsonb_to_recordset(${JSON.stringify(outcomes)}::jsonb) as v(n int, o text, e text, h text)
    where r.import_id = ${job.importId} and r."row_number" = v.n
      and r."row_number" between ${rows[0]!.rowNumber} and ${rows[rows.length - 1]!.rowNumber}`);

  const count = (o: ImportRowOutcome) => outcomes.filter((x) => x.o === o).length;
  await tx
    .update(contactImports)
    .set({
      processedRows: sql`${contactImports.processedRows} + ${outcomes.length}`,
      createdCount: sql`${contactImports.createdCount} + ${count('created')}`,
      updatedCount: sql`${contactImports.updatedCount} + ${count('updated')}`,
      unchangedCount: sql`${contactImports.unchangedCount} + ${count('unchanged')}`,
      skippedCount: sql`${contactImports.skippedCount} + ${count('skipped')}`,
      failedCount: sql`${contactImports.failedCount} + ${count('failed')}`,
      lastActivityAt: new Date(),
    })
    .where(and(eq(contactImports.id, job.importId), eq(contactImports.organisationId, orgId)));

  return { lastRow: rows[rows.length - 1]!.rowNumber, count: rows.length };
}

type ExistingContact = typeof contacts.$inferSelect;

async function upsertContacts(
  tx: Transaction,
  plan: Plan,
  valid: Array<{ rowNumber: number; row: ValidImportRow }>,
  results: Map<number, RowResult>,
  contactIdByRow: Map<number, string>,
) {
  const orgId = plan.ctx.organisationId;
  const source = 'import' as const;
  // Every history entry from an import names it, so changes can be traced back.
  const fromImport = { importId: plan.importId };
  const lockExisting = (emails: string[]) =>
    tx
      .select()
      .from(contacts)
      .where(and(eq(contacts.organisationId, orgId), inArray(contacts.email, emails)))
      // Same lock order as bulk actions (AUD-051).
      .orderBy(asc(contacts.id))
      .for('update');

  const existing = new Map<string, ExistingContact>(
    (await lockExisting(valid.map((v) => v.row.email))).map((c) => [c.email, c]),
  );
  const unseen = valid.filter((v) => !existing.has(v.row.email));
  // The plan's contact limit (ADR-0016): create what fits, refuse the rest.
  const room = await reserveContacts(tx, orgId, unseen.length);
  const fresh = unseen.slice(0, room.allowed);
  const overLimit = new Set(unseen.slice(room.allowed).map((v) => v.rowNumber));
  for (const rowNumber of overLimit) {
    results.set(rowNumber, {
      outcome: 'failed',
      error: `Over the ${room.plan.name} plan's limit of ${(room.limit ?? 0).toLocaleString('en-ZA')} contacts`,
    });
  }
  const events: EventInput[] = [];

  if (fresh.length > 0) {
    // Addresses that unsubscribed, bounced or were suppressed before being
    // deleted come back suppressed (AUD-046).
    const listed = new Set(
      (
        await tx
          .select({ hash: suppressedAddresses.emailHash })
          .from(suppressedAddresses)
          .where(
            and(
              eq(suppressedAddresses.organisationId, orgId),
              inArray(
                suppressedAddresses.emailHash,
                fresh.map((v) => emailHash(v.row.email)),
              ),
            ),
          )
      ).map((r) => r.hash),
    );
    const now = new Date();
    const inserted = await tx
      .insert(contacts)
      .values(
        fresh.map(({ row }) => ({
          organisationId: orgId,
          email: row.email,
          firstName: row.firstName ?? null,
          lastName: row.lastName ?? null,
          attributes: row.attributes,
          ...(listed.has(emailHash(row.email))
            ? { emailStatus: 'suppressed' as const, emailStatusChangedAt: now }
            : {}),
        })),
      )
      .onConflictDoNothing({ target: [contacts.organisationId, contacts.email] })
      .returning({ id: contacts.id, email: contacts.email, emailStatus: contacts.emailStatus });
    const insertedByEmail = new Map(inserted.map((c) => [c.email, c]));
    for (const { rowNumber, row } of fresh) {
      const c = insertedByEmail.get(row.email);
      if (!c) continue;
      contactIdByRow.set(rowNumber, c.id);
      results.set(rowNumber, { outcome: 'created', error: null });
      events.push({ contactId: c.id, kind: 'created', source, metadata: fromImport });
      if (c.emailStatus === 'suppressed') {
        events.push({
          contactId: c.id,
          kind: 'suppressed',
          source: 'system',
          metadata: { reason: 'On your suppression list', ...fromImport },
        });
      }
    }
    // Someone added these addresses while the batch ran: treat them as existing.
    const raced = fresh.filter((v) => !insertedByEmail.has(v.row.email)).map((v) => v.row.email);
    if (raced.length > 0) for (const c of await lockExisting(raced)) existing.set(c.email, c);
  }

  for (const { rowNumber, row } of valid) {
    if (contactIdByRow.has(rowNumber) || overLimit.has(rowNumber)) continue;
    const current = existing.get(row.email);
    if (!current) {
      // Deleted between the insert and the re-read: report rather than guess.
      results.set(rowNumber, { outcome: 'failed', error: 'The contact changed during the import' });
      continue;
    }
    contactIdByRow.set(rowNumber, current.id);
    if (!plan.options.updateExisting) {
      results.set(rowNumber, { outcome: 'unchanged', error: null });
      continue;
    }
    const changes: Partial<typeof contacts.$inferInsert> = {};
    const changed: string[] = [];
    if (row.firstName !== undefined && row.firstName !== current.firstName) {
      changes.firstName = row.firstName;
      changed.push('firstName');
    }
    if (row.lastName !== undefined && row.lastName !== current.lastName) {
      changes.lastName = row.lastName;
      changed.push('lastName');
    }
    const attributes = { ...current.attributes, ...row.attributes };
    if (Object.entries(row.attributes).some(([k, v]) => current.attributes[k] !== v)) {
      changes.attributes = attributes;
      changed.push('attributes');
    }
    if (changed.length === 0) {
      results.set(rowNumber, { outcome: 'unchanged', error: null });
      continue;
    }
    await tx
      .update(contacts)
      .set({ ...changes, updatedAt: new Date() })
      .where(and(eq(contacts.organisationId, orgId), eq(contacts.id, current.id)));
    results.set(rowNumber, { outcome: 'updated', error: null });
    // History records which fields changed, never their values.
    events.push({
      contactId: current.id,
      kind: 'updated',
      source,
      metadata: { fields: changed, ...fromImport },
    });
  }
  await recordContactEvents(tx, plan.ctx, events);
}

/**
 * Add contacts to the audience. Existing memberships are left exactly as they
 * are: an import never re-subscribes someone who unsubscribed (AUD-045), and
 * never changes anyone's current status.
 */
async function addMemberships(tx: Transaction, plan: Plan, contactIds: string[]) {
  const { audienceId, status } = plan.options;
  if (!audienceId || contactIds.length === 0) return;
  const now = new Date();
  const added = await tx
    .insert(audienceMemberships)
    .values(
      contactIds.map((contactId) => ({
        organisationId: plan.ctx.organisationId,
        audienceId,
        contactId,
        status,
        source: 'import' as const,
        statusChangedAt: now,
        ...(status === 'subscribed' ? { subscribedAt: now } : {}),
      })),
    )
    .onConflictDoNothing({
      target: [audienceMemberships.audienceId, audienceMemberships.contactId],
    })
    .returning({ contactId: audienceMemberships.contactId });
  await recordContactEvents(
    tx,
    plan.ctx,
    added.map(({ contactId }) => ({
      contactId,
      kind: status,
      audienceId,
      source: 'import' as const,
      // Subscribed imports require the team member to confirm they have consent.
      metadata: {
        importId: plan.importId,
        ...(status === 'subscribed' ? { consent: 'attested_by_team_member' } : {}),
      },
    })),
  );
}

async function addTags(tx: Transaction, plan: Plan, contactIds: string[]) {
  const tagIds = [...plan.tagNames.keys()];
  if (tagIds.length === 0 || contactIds.length === 0) return;
  const added = await tx
    .insert(contactTags)
    .values(
      contactIds.flatMap((contactId) =>
        tagIds.map((tagId) => ({ organisationId: plan.ctx.organisationId, contactId, tagId })),
      ),
    )
    .onConflictDoNothing()
    .returning({ contactId: contactTags.contactId, tagId: contactTags.tagId });
  const byContact = new Map<string, string[]>();
  for (const a of added) {
    const list = byContact.get(a.contactId) ?? [];
    list.push(plan.tagNames.get(a.tagId)!);
    byContact.set(a.contactId, list);
  }
  await recordContactEvents(
    tx,
    plan.ctx,
    [...byContact].map(([contactId, names]) => ({
      contactId,
      kind: 'tags_changed' as const,
      source: 'import' as const,
      metadata: { added: names, importId: plan.importId },
    })),
  );
}
