/** Helpers shared by the design and version routes. */
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { z } from 'zod';
import {
  DESIGN_LIMITS,
  hasPermission,
  isCampaignChangeable,
  type EmailDocument,
  type OrganisationRole,
} from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import { campaigns, emailDesigns, emailDesignVersions } from '../../db/schema/index.js';
import { AppError, forbidden, notFound } from '../../lib/errors.js';
import { documentError } from '../email/routes.js';

/** Like parseInput, but errors keep their full path (e.g. document.rows.0.columns). */
export function parseDesign<T extends z.ZodType>(schema: T, body: unknown): z.output<T> {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) throw documentError(parsed.error);
  return parsed.data;
}

/**
 * Changing a design that belongs to a campaign (ADR-0009) also needs
 * `campaigns:write`, and the campaign must still be a draft: once scheduled,
 * its email is fixed. Call with the design row already locked; the campaign
 * row is locked here (always design first, then campaign, as scheduling does),
 * so the campaign cannot be scheduled until this transaction ends.
 */
export async function requireDesignEditable(
  tx: Transaction,
  organisationId: string,
  designId: string,
  role: OrganisationRole,
): Promise<void> {
  const [design] = await tx
    .select({ kind: emailDesigns.kind })
    .from(emailDesigns)
    .where(and(eq(emailDesigns.organisationId, organisationId), eq(emailDesigns.id, designId)));
  if (!design) throw notFound('Email design not found.');
  if (design.kind !== 'campaign') return;
  const [campaign] = await tx
    .select({ status: campaigns.status, kind: campaigns.kind, pauseCause: campaigns.pauseCause })
    .from(campaigns)
    .where(and(eq(campaigns.organisationId, organisationId), eq(campaigns.designId, designId)))
    .for('update');
  // An automation's email (ADR-0013) is the automation's to change.
  const permission = campaign?.kind === 'automation' ? 'automations:write' : 'campaigns:write';
  if (!hasPermission(role, permission)) throw forbidden();
  // A campaign's email with no campaign row cannot be reached normally; refuse it.
  // A transactional email (ADR-0028) can also be changed while paused.
  if (!campaign || !isCampaignChangeable(campaign.kind, campaign.status, campaign.pauseCause)) {
    throw campaign?.kind === 'automation' ? automationEmailLocked() : campaignLocked();
  }
}

export function automationEmailLocked(): AppError {
  return new AppError(
    409,
    'CAMPAIGN_LOCKED',
    'This email is live in the automation. Open it from the automation to edit a copy, which replaces it when you publish.',
  );
}

export function campaignLocked(): AppError {
  return new AppError(
    409,
    'CAMPAIGN_LOCKED',
    'This campaign is scheduled or sent, so its email can no longer be changed. Unschedule it to make changes.',
  );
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
