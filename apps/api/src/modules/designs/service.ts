/** Helpers shared by the design and version routes. */
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { DESIGN_LIMITS, type EmailDocument } from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import { emailDesignVersions } from '../../db/schema/index.js';
import { AppError } from '../../lib/errors.js';
import { documentError } from '../email/routes.js';

/** Like parseInput, but errors keep their full path (e.g. document.rows.0.columns). */
export function parseDesign<T extends z.ZodType>(schema: T, body: unknown): z.output<T> {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) throw documentError(parsed.error);
  return parsed.data;
}

export function revisionConflict(): AppError {
  return new AppError(
    409,
    'REVISION_CONFLICT',
    'This design was changed somewhere else. Reload it to see the latest version.',
  );
}

/**
 * Take an automatic snapshot of a just-saved document, unless one was taken
 * within the interval or the document is unchanged since the latest snapshot,
 * and prune automatic snapshots beyond the limit.
 */
export async function snapshotIfDue(
  tx: Transaction,
  organisationId: string,
  designId: string,
  revision: number,
  document: EmailDocument,
  userId: string,
): Promise<void> {
  const [latest] = await tx
    .select({
      createdAt: emailDesignVersions.createdAt,
      unchanged: sql<boolean>`${emailDesignVersions.document} = ${JSON.stringify(document)}::jsonb`,
    })
    .from(emailDesignVersions)
    .where(
      and(
        eq(emailDesignVersions.organisationId, organisationId),
        eq(emailDesignVersions.designId, designId),
        inArray(emailDesignVersions.kind, ['auto', 'restore']),
      ),
    )
    .orderBy(desc(emailDesignVersions.createdAt))
    .limit(1);
  if (
    latest &&
    (latest.unchanged ||
      Date.now() - latest.createdAt.getTime() < DESIGN_LIMITS.autoVersionIntervalMs)
  ) {
    return;
  }
  await tx.insert(emailDesignVersions).values({
    organisationId,
    designId,
    kind: 'auto',
    revision,
    document,
    createdByUserId: userId,
  });
  await pruneAutoVersions(tx, organisationId, designId);
}

/**
 * Keep the newest automatic (and pre-restore) snapshots; named versions are
 * never pruned, and neither is the newest pre-restore snapshot, so the latest
 * restore can always be undone.
 */
export async function pruneAutoVersions(tx: Transaction, organisationId: string, designId: string) {
  await tx.execute(sql`
    delete from email_design_versions
    where organisation_id = ${organisationId} and design_id = ${designId}
      and kind in ('auto', 'restore')
      and id not in (
        select id from email_design_versions
        where organisation_id = ${organisationId} and design_id = ${designId}
          and kind in ('auto', 'restore')
        order by created_at desc, id desc
        limit ${DESIGN_LIMITS.autoVersions}
      )
      and id not in (
        select id from email_design_versions
        where organisation_id = ${organisationId} and design_id = ${designId}
          and kind = 'restore'
        order by created_at desc, id desc
        limit 1
      )`);
}
