import { and, count, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import {
  SEGMENT_LIMITS,
  segmentDefinitionSchema,
  segmentProblems,
  segmentReferences,
  type ContactSummary,
  type SegmentDefinition,
  type SegmentLookups,
  type SegmentProblem,
} from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import { audiences, contacts, customFields, segments, tags } from '../../db/schema/index.js';
import { AppError, findPgError } from '../../lib/errors.js';
import { tagsFor } from '../contacts/service.js';
import { compileSegment } from './compile.js';

/**
 * Upper bound for one segment query, so a costly definition cannot tie up a
 * pooled connection. Lower than the pool default; never raises a lower one.
 */
export const SEGMENT_STATEMENT_TIMEOUT_MS = 10_000;

/**
 * The organisation's audiences, tags and fields that a definition names.
 * Locked FOR SHARE: a concurrent delete waits for this transaction, so the
 * check and the query that follows see the same references (otherwise a
 * "does not have" condition on a just-deleted tag would match everyone).
 */
export async function loadLookups(
  tx: Transaction,
  organisationId: string,
  definition: SegmentDefinition,
): Promise<SegmentLookups> {
  const refs = segmentReferences(definition);
  // Sequential: one transaction is one connection.
  const audienceRows =
    refs.audienceIds.length === 0
      ? []
      : await tx
          .select({ id: audiences.id, name: audiences.name })
          .from(audiences)
          .where(
            and(
              eq(audiences.organisationId, organisationId),
              inArray(audiences.id, refs.audienceIds),
            ),
          )
          .for('share');
  const tagRows =
    refs.tagIds.length === 0
      ? []
      : await tx
          .select({ id: tags.id, name: tags.name })
          .from(tags)
          .where(and(eq(tags.organisationId, organisationId), inArray(tags.id, refs.tagIds)))
          .for('share');
  const fieldRows =
    refs.fieldIds.length === 0
      ? []
      : await tx
          .select({ id: customFields.id, label: customFields.label, type: customFields.type })
          .from(customFields)
          .where(
            and(
              eq(customFields.organisationId, organisationId),
              inArray(customFields.id, refs.fieldIds),
            ),
          )
          .for('share');

  return {
    audiences: new Map(audienceRows.map((a) => [a.id, a.name])),
    tags: new Map(tagRows.map((t) => [t.id, t.name])),
    fields: new Map(fieldRows.map((f) => [f.id, { label: f.label, type: f.type }])),
  };
}

/** Problems with a definition as the organisation's data stands now. */
export async function findProblems(
  tx: Transaction,
  organisationId: string,
  definition: SegmentDefinition,
): Promise<SegmentProblem[]> {
  return segmentProblems(definition, await loadLookups(tx, organisationId, definition));
}

export function invalidSegment(problems: SegmentProblem[]): AppError {
  return new AppError(
    400,
    'SEGMENT_INVALID',
    problems.length === 1
      ? `This segment cannot be used (${problems[0]!.message}). Edit the condition first.`
      : `This segment cannot be used: ${problems.length} conditions need editing first.`,
    {
      definition: problems.map(
        (p) => `Group ${p.group + 1}, condition ${p.condition + 1}: ${p.message}`,
      ),
    },
  );
}

/**
 * The WHERE condition selecting a segment's contacts. Refuses a definition
 * with problems: dropping a condition would silently widen the segment.
 */
export async function segmentWhere(
  tx: Transaction,
  organisationId: string,
  definition: SegmentDefinition,
): Promise<SQL> {
  const problems = await findProblems(tx, organisationId, definition);
  if (problems.length > 0) throw invalidSegment(problems);
  return compileSegment(organisationId, definition);
}

/**
 * A stored definition, re-validated: rows written by an older schema (or by
 * hand) become a problem to fix, never a query error.
 */
export function storedDefinition(raw: unknown): SegmentDefinition | null {
  const parsed = segmentDefinitionSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export const UNREADABLE_DEFINITION: SegmentProblem = {
  group: 0,
  condition: 0,
  message: 'These conditions are no longer valid and need to be set up again',
};

/** Load a saved segment's definition, or a 400 if it is missing or unreadable. */
export async function savedDefinition(
  tx: Transaction,
  organisationId: string,
  segmentId: string,
  field = 'segmentId',
): Promise<SegmentDefinition> {
  const [row] = await tx
    .select({ definition: segments.definition })
    .from(segments)
    .where(and(eq(segments.organisationId, organisationId), eq(segments.id, segmentId)));
  if (!row) {
    throw new AppError(400, 'VALIDATION_FAILED', 'Choose a segment in this organisation.', {
      [field]: ['Segment not found'],
    });
  }
  const definition = storedDefinition(row.definition);
  if (!definition) throw invalidSegment([UNREADABLE_DEFINITION]);
  return definition;
}

/** Bound this transaction's remaining statements; map a timeout to a clear error. */
export async function withSegmentTimeout<T>(tx: Transaction, fn: () => Promise<T>): Promise<T> {
  await setSegmentTimeout(tx);
  try {
    return await fn();
  } catch (err) {
    throw segmentTimeoutError(err) ?? err;
  }
}

/** Limit the rest of this transaction's statements to the segment timeout. */
export async function setSegmentTimeout(tx: Transaction): Promise<void> {
  // The smaller of the segment limit and the connection's current limit
  // (0 means none). Transaction-local, so it ends with this request.
  await tx.execute(sql`select set_config('statement_timeout', (
      case when current_setting('statement_timeout') in ('0', '0ms')
             then ${SEGMENT_STATEMENT_TIMEOUT_MS}
           else least(${SEGMENT_STATEMENT_TIMEOUT_MS},
                      extract(epoch from current_setting('statement_timeout')::interval) * 1000)
      end)::int::text, true)`);
}

/** A query cancelled by the segment timeout, as a clear error; otherwise null. */
export function segmentTimeoutError(err: unknown): AppError | null {
  if (findPgError(err)?.code !== '57014') return null;
  return new AppError(
    503,
    'SEGMENT_TOO_SLOW',
    'This segment took too long to evaluate. Try fewer "contains" conditions, or try again later.',
  );
}

export async function countSegment(
  tx: Transaction,
  organisationId: string,
  where: SQL,
): Promise<number> {
  const [row] = await tx
    .select({ n: count() })
    .from(contacts)
    .where(and(eq(contacts.organisationId, organisationId), where));
  return row?.n ?? 0;
}

/** The newest matching contacts, for a preview. */
export async function sampleSegment(
  tx: Transaction,
  organisationId: string,
  where: SQL,
): Promise<ContactSummary[]> {
  const rows = await tx
    .select({
      id: contacts.id,
      email: contacts.email,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      emailStatus: contacts.emailStatus,
      createdAt: contacts.createdAt,
    })
    .from(contacts)
    .where(and(eq(contacts.organisationId, organisationId), where))
    .orderBy(desc(contacts.createdAt), desc(contacts.id))
    .limit(SEGMENT_LIMITS.sampleSize);
  const tagMap = await tagsFor(
    tx,
    organisationId,
    rows.map((r) => r.id),
  );
  return rows.map((r) => ({
    id: r.id,
    email: r.email,
    firstName: r.firstName,
    lastName: r.lastName,
    emailStatus: r.emailStatus,
    createdAt: r.createdAt.toISOString(),
    tags: tagMap.get(r.id) ?? [],
  }));
}
