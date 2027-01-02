import type { FastifyInstance } from 'fastify';
import { and, count, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  campaignTestSchema,
  isCampaignChangeable,
  DESIGN_LIMITS,
  copyName,
  designCreateSchema,
  designDuplicateSchema,
  designUpdateSchema,
  DESIGN_KINDS,
  starterDocument,
  type DesignKind,
  type StoredDesignKind,
  type DesignDetail,
  type DesignSaved,
  type DesignSummary,
} from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import { campaigns, emailDesigns, users } from '../../db/schema/index.js';
import { recordAudit } from '../../lib/audit.js';
import { AppError, notFound, parseInput } from '../../lib/errors.js';
import { clientMeta, requireAuth } from '../../lib/http.js';
import { inActiveOrganisation } from '../../lib/organisation-scope.js';
import { lockForLimit } from '../contacts/service.js';
import { sendTestEmail } from '../email/test-sends.js';
import { withDefaultBrandKit } from '../brand/routes.js';
import { designVersionRoutes } from './versions.js';
import { parseDesign, requireDesignEditable, revisionConflict, snapshotIfDue } from './service.js';

const idParams = z.object({ id: z.uuid() });
const listQuery = z.object({ kind: z.enum(DESIGN_KINDS).default('design') });

const summaryColumns = {
  id: emailDesigns.id,
  kind: emailDesigns.kind,
  name: emailDesigns.name,
  category: emailDesigns.category,
  description: emailDesigns.description,
  revision: emailDesigns.revision,
  rowCount: sql<number>`jsonb_array_length(${emailDesigns.document} -> 'rows')`.mapWith(Number),
  updatedAt: emailDesigns.updatedAt,
  updatedById: users.id,
  updatedByName: users.name,
};

type SummaryRow = {
  id: string;
  kind: StoredDesignKind;
  name: string;
  category: DesignSummary['category'];
  description: string;
  revision: number;
  rowCount: number;
  updatedAt: Date;
  updatedById: string | null;
  updatedByName: string | null;
};

function summary(row: SummaryRow): DesignSummary {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    category: row.category,
    description: row.description,
    revision: row.revision,
    rowCount: row.rowCount,
    updatedAt: row.updatedAt.toISOString(),
    updatedBy:
      row.updatedById && row.updatedByName !== null
        ? { id: row.updatedById, name: row.updatedByName }
        : null,
  };
}

/** Creates count against the organisation's limit for that kind, checked under a lock. */
async function requireRoom(tx: Transaction, organisationId: string, kind: DesignKind) {
  await lockForLimit(tx, organisationId, `email_designs:${kind}`);
  const [existing] = await tx
    .select({ n: count() })
    .from(emailDesigns)
    .where(and(eq(emailDesigns.organisationId, organisationId), eq(emailDesigns.kind, kind)));
  const limit = kind === 'template' ? DESIGN_LIMITS.templates : DESIGN_LIMITS.designs;
  if ((existing?.n ?? 0) >= limit) {
    throw new AppError(
      409,
      'LIMIT_REACHED',
      kind === 'template'
        ? `An organisation can have at most ${limit} saved templates.`
        : `An organisation can have at most ${limit} email designs.`,
    );
  }
}

export async function designRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/designs', async (request) => {
    const auth = await requireAuth(request);
    const { kind } = parseInput(listQuery, request.query);
    const items = await inActiveOrganisation(
      app.db,
      auth,
      'templates:read',
      async ({ tx, organisationId }) => {
        const rows = await tx
          .select(summaryColumns)
          .from(emailDesigns)
          .leftJoin(users, eq(users.id, emailDesigns.updatedByUserId))
          .where(and(eq(emailDesigns.organisationId, organisationId), eq(emailDesigns.kind, kind)))
          .orderBy(desc(emailDesigns.updatedAt))
          .limit(DESIGN_LIMITS.designs);
        return rows.map(summary);
      },
    );
    return { designs: items };
  });

  app.get('/api/designs/:id', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    return inActiveOrganisation(
      app.db,
      auth,
      'templates:read',
      async ({ tx, organisationId }): Promise<DesignDetail> => {
        const [row] = await tx
          .select({
            ...summaryColumns,
            document: emailDesigns.document,
            createdAt: emailDesigns.createdAt,
            campaignId: campaigns.id,
            campaignName: campaigns.name,
            campaignStatus: campaigns.status,
            campaignAutomationId: campaigns.automationId,
            campaignKind: campaigns.kind,
            campaignDataFields: campaigns.dataFields,
            campaignPauseCause: campaigns.pauseCause,
          })
          .from(emailDesigns)
          .leftJoin(users, eq(users.id, emailDesigns.updatedByUserId))
          .leftJoin(
            campaigns,
            and(
              eq(campaigns.organisationId, organisationId),
              eq(campaigns.designId, emailDesigns.id),
            ),
          )
          .where(and(eq(emailDesigns.organisationId, organisationId), eq(emailDesigns.id, id)));
        if (!row) throw notFound('Email design not found.');
        return {
          ...summary(row),
          document: row.document,
          createdAt: row.createdAt.toISOString(),
          campaign:
            row.campaignId && row.campaignName !== null && row.campaignStatus
              ? {
                  id: row.campaignId,
                  name: row.campaignName,
                  status: row.campaignStatus,
                  editable: isCampaignChangeable(
                    row.campaignKind ?? 'regular',
                    row.campaignStatus,
                    row.campaignPauseCause,
                  ),
                  automationId: row.campaignKind === 'automation' ? row.campaignAutomationId : null,
                  kind: row.campaignKind ?? 'regular',
                  dataFields:
                    row.campaignKind === 'transactional' ? (row.campaignDataFields ?? []) : [],
                }
              : null,
        };
      },
    );
  });

  app.post('/api/designs', async (request, reply) => {
    const auth = await requireAuth(request);
    const input = parseDesign(designCreateSchema, request.body);
    const id = await inActiveOrganisation(
      app.db,
      auth,
      'templates:write',
      async ({ tx, organisationId }) => {
        await requireRoom(tx, organisationId, input.kind);
        const document =
          input.document ?? (await withDefaultBrandKit(tx, organisationId, starterDocument()));
        const [row] = await tx
          .insert(emailDesigns)
          .values({
            organisationId,
            kind: input.kind,
            name: input.name,
            category: input.kind === 'template' ? (input.category ?? null) : null,
            description: input.description ?? '',
            document,
            createdByUserId: auth.user.id,
            updatedByUserId: auth.user.id,
          })
          .returning({ id: emailDesigns.id });
        await snapshotIfDue(tx, organisationId, row!.id, 1, document, auth.user.id);
        await recordAudit(tx, {
          organisationId,
          actorUserId: auth.user.id,
          action: input.kind === 'template' ? 'template.created' : 'design.created',
          targetType: 'email_design',
          targetId: row!.id,
          ipAddress: clientMeta(request).ipAddress,
        });
        return row!.id;
      },
    );
    reply.code(201);
    return { id };
  });

  /**
   * Save (the builder autosaves here). Only applies when `revision` is still
   * the latest; otherwise 409 REVISION_CONFLICT, and nothing changes.
   * Content saves are frequent and not audited; renames are.
   */
  app.put('/api/designs/:id', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const input = parseDesign(designUpdateSchema, request.body);
    return inActiveOrganisation(
      app.db,
      auth,
      'templates:write',
      async ({ tx, organisationId, role }): Promise<DesignSaved> => {
        const where = and(eq(emailDesigns.organisationId, organisationId), eq(emailDesigns.id, id));
        const [before] = await tx
          .select({
            name: emailDesigns.name,
            kind: emailDesigns.kind,
            revision: emailDesigns.revision,
          })
          .from(emailDesigns)
          .where(where)
          .for('update');
        if (!before) throw notFound('Email design not found.');
        // Campaign emails: also locks the campaign, so it cannot be scheduled
        // between this check and the save.
        if (before.kind === 'campaign') {
          await requireDesignEditable(tx, organisationId, id, role);
          // The name follows the campaign's (renamed through the campaign).
          if (input.name !== undefined && input.name !== before.name) {
            throw new AppError(
              409,
              'CAMPAIGN_NAME',
              'Rename the campaign instead; its email takes the same name.',
            );
          }
        }
        if (before.revision !== input.revision) throw revisionConflict();
        const [row] = await tx
          .update(emailDesigns)
          .set({
            ...(input.name !== undefined && { name: input.name }),
            ...(input.document !== undefined && { document: input.document }),
            ...(input.description !== undefined && { description: input.description }),
            // Categories belong to templates; a design's stays empty.
            ...(input.category !== undefined && {
              category: before.kind === 'template' ? input.category : null,
            }),
            revision: before.revision + 1,
            updatedByUserId: auth.user.id,
            updatedAt: new Date(),
          })
          // Also conditional on the revision, so correctness does not rest on the lock alone.
          .where(and(where, eq(emailDesigns.revision, input.revision)))
          .returning({ revision: emailDesigns.revision, updatedAt: emailDesigns.updatedAt });
        if (!row) throw revisionConflict();
        if (input.document !== undefined) {
          await snapshotIfDue(tx, organisationId, id, row.revision, input.document, auth.user.id);
        }
        if (input.name !== undefined && input.name !== before.name) {
          await recordAudit(tx, {
            organisationId,
            actorUserId: auth.user.id,
            action: 'design.renamed',
            targetType: 'email_design',
            targetId: id,
            metadata: { from: before.name, to: input.name },
            ipAddress: clientMeta(request).ipAddress,
          });
        }
        return { revision: row.revision, updatedAt: row.updatedAt.toISOString() };
      },
    );
  });

  app.post('/api/designs/:id/duplicate', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const input = parseInput(designDuplicateSchema, request.body ?? {});
    const newId = await inActiveOrganisation(
      app.db,
      auth,
      'templates:write',
      async ({ tx, organisationId }) => {
        const [source] = await tx
          .select({
            name: emailDesigns.name,
            kind: emailDesigns.kind,
            category: emailDesigns.category,
            description: emailDesigns.description,
            document: emailDesigns.document,
          })
          .from(emailDesigns)
          .where(and(eq(emailDesigns.organisationId, organisationId), eq(emailDesigns.id, id)));
        if (!source) throw notFound('Email design not found.');
        // A copy of a campaign's email is an ordinary design unless asked otherwise.
        const kind: DesignKind =
          input.kind ?? (source.kind === 'campaign' ? 'design' : source.kind);
        await requireRoom(tx, organisationId, kind);
        const category =
          kind === 'template'
            ? input.category !== undefined
              ? input.category
              : source.kind === 'template'
                ? source.category
                : null
            : null;
        const [row] = await tx
          .insert(emailDesigns)
          .values({
            organisationId,
            kind,
            name: input.name ?? (kind === source.kind ? copyName(source.name) : source.name),
            category,
            description: source.description,
            document: source.document,
            createdByUserId: auth.user.id,
            updatedByUserId: auth.user.id,
          })
          .returning({ id: emailDesigns.id });
        await snapshotIfDue(tx, organisationId, row!.id, 1, source.document, auth.user.id);
        await recordAudit(tx, {
          organisationId,
          actorUserId: auth.user.id,
          action: 'design.duplicated',
          targetType: 'email_design',
          targetId: row!.id,
          metadata: { sourceId: id, kind },
          ipAddress: clientMeta(request).ipAddress,
        });
        return row!.id;
      },
    );
    reply.code(201);
    return { id: newId };
  });

  /**
   * Send a test of a saved design or template to members of the organisation,
   * as it was last saved. It has no subject of its own, so its name is used.
   * A campaign's email is tested through its campaign, which has the subject
   * and its own permission.
   */
  app.post('/api/designs/:id/test', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const { userIds } = parseInput(campaignTestSchema, request.body);
    const result = await sendTestEmail(app, request, auth, userIds, {
      permission: 'templates:write',
      load: async (tx, organisationId) => {
        const [row] = await tx
          .select({
            kind: emailDesigns.kind,
            subject: emailDesigns.name,
            document: emailDesigns.document,
          })
          .from(emailDesigns)
          .where(and(eq(emailDesigns.organisationId, organisationId), eq(emailDesigns.id, id)));
        if (!row) throw notFound('Email design not found.');
        if (row.kind === 'campaign') {
          throw new AppError(
            409,
            'CAMPAIGN_EMAIL',
            'This email belongs to a campaign. Send the test from the campaign instead.',
          );
        }
        return { subject: row.subject, document: row.document };
      },
      lock: async (tx, organisationId) => {
        const [still] = await tx
          .select({ id: emailDesigns.id })
          .from(emailDesigns)
          .where(and(eq(emailDesigns.organisationId, organisationId), eq(emailDesigns.id, id)))
          .for('share');
        if (!still) throw notFound('Email design not found.');
      },
      owner: { designId: id },
      audit: { action: 'design.test_sent', targetType: 'email_design', targetId: id },
    });
    reply.code(202);
    return result;
  });

  app.delete('/api/designs/:id', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    await inActiveOrganisation(app.db, auth, 'templates:write', async ({ tx, organisationId }) => {
      const [target] = await tx
        .select({ kind: emailDesigns.kind })
        .from(emailDesigns)
        .where(and(eq(emailDesigns.organisationId, organisationId), eq(emailDesigns.id, id)));
      if (target?.kind === 'campaign') {
        throw new AppError(
          409,
          'CAMPAIGN_EMAIL',
          'This email belongs to a campaign. Delete the campaign instead.',
        );
      }
      const [row] = await tx
        .delete(emailDesigns)
        .where(
          and(
            eq(emailDesigns.organisationId, organisationId),
            eq(emailDesigns.id, id),
            sql`${emailDesigns.kind} <> 'campaign'`,
          ),
        )
        .returning({ name: emailDesigns.name, kind: emailDesigns.kind });
      if (!row) throw notFound('Email design not found.');
      await recordAudit(tx, {
        organisationId,
        actorUserId: auth.user.id,
        action: 'design.deleted',
        targetType: 'email_design',
        targetId: id,
        metadata: { name: row.name, kind: row.kind },
        ipAddress: clientMeta(request).ipAddress,
      });
    });
    reply.code(204);
  });
  await designVersionRoutes(app);
}
