/**
 * Design version history (ADR-0008): list, view, name and restore snapshots.
 * Restoring first snapshots the current document, so it can be undone.
 */
import type { FastifyInstance } from 'fastify';
import { and, count, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  DESIGN_LIMITS,
  designRestoreSchema,
  designVersionCreateSchema,
  type DesignSaved,
  type DesignVersionDetail,
  type DesignVersionSummary,
} from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import { emailDesignVersions, emailDesigns, users } from '../../db/schema/index.js';
import { recordAudit } from '../../lib/audit.js';
import { AppError, notFound, parseInput } from '../../lib/errors.js';
import { clientMeta, requireAuth } from '../../lib/http.js';
import { inActiveOrganisation } from '../../lib/organisation-scope.js';
import {
  parseDesign,
  pruneAutoVersions,
  requireDesignEditable,
  revisionConflict,
} from './service.js';

const designParams = z.object({ id: z.uuid() });
const versionParams = z.object({ id: z.uuid(), versionId: z.uuid() });

const versionColumns = {
  id: emailDesignVersions.id,
  kind: emailDesignVersions.kind,
  label: emailDesignVersions.label,
  revision: emailDesignVersions.revision,
  createdAt: emailDesignVersions.createdAt,
  createdById: users.id,
  createdByName: users.name,
};

function versionSummary(row: {
  id: string;
  kind: DesignVersionSummary['kind'];
  label: string | null;
  revision: number;
  createdAt: Date;
  createdById: string | null;
  createdByName: string | null;
}): DesignVersionSummary {
  return {
    id: row.id,
    kind: row.kind,
    label: row.label,
    revision: row.revision,
    createdAt: row.createdAt.toISOString(),
    createdBy:
      row.createdById && row.createdByName !== null
        ? { id: row.createdById, name: row.createdByName }
        : null,
  };
}

/** The design, locked for the rest of the transaction when `lock` is set. */
async function findDesign(tx: Transaction, organisationId: string, id: string, lock = false) {
  const query = tx
    .select({
      name: emailDesigns.name,
      revision: emailDesigns.revision,
      document: emailDesigns.document,
    })
    .from(emailDesigns)
    .where(and(eq(emailDesigns.organisationId, organisationId), eq(emailDesigns.id, id)));
  const [row] = lock ? await query.for('update') : await query;
  if (!row) throw notFound('Email design not found.');
  return row;
}

const versionWhere = (organisationId: string, designId: string, versionId: string) =>
  and(
    eq(emailDesignVersions.organisationId, organisationId),
    eq(emailDesignVersions.designId, designId),
    eq(emailDesignVersions.id, versionId),
  );

export async function designVersionRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/designs/:id/versions', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(designParams, request.params);
    const versions = await inActiveOrganisation(
      app.db,
      auth,
      'templates:read',
      async ({ tx, organisationId }) => {
        await findDesign(tx, organisationId, id);
        const rows = await tx
          .select(versionColumns)
          .from(emailDesignVersions)
          .leftJoin(users, eq(users.id, emailDesignVersions.createdByUserId))
          .where(
            and(
              eq(emailDesignVersions.organisationId, organisationId),
              eq(emailDesignVersions.designId, id),
            ),
          )
          .orderBy(desc(emailDesignVersions.createdAt), desc(emailDesignVersions.id))
          .limit(DESIGN_LIMITS.autoVersions + DESIGN_LIMITS.namedVersions);
        return rows.map(versionSummary);
      },
    );
    return { versions };
  });

  app.get('/api/designs/:id/versions/:versionId', async (request) => {
    const auth = await requireAuth(request);
    const { id, versionId } = parseInput(versionParams, request.params);
    return inActiveOrganisation(
      app.db,
      auth,
      'templates:read',
      async ({ tx, organisationId }): Promise<DesignVersionDetail> => {
        const [row] = await tx
          .select({ ...versionColumns, document: emailDesignVersions.document })
          .from(emailDesignVersions)
          .leftJoin(users, eq(users.id, emailDesignVersions.createdByUserId))
          .where(versionWhere(organisationId, id, versionId));
        if (!row) throw notFound('Version not found.');
        return { ...versionSummary(row), document: row.document };
      },
    );
  });

  /** Name the design as currently saved. */
  app.post('/api/designs/:id/versions', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(designParams, request.params);
    const input = parseDesign(designVersionCreateSchema, request.body);
    const versionId = await inActiveOrganisation(
      app.db,
      auth,
      'templates:write',
      async ({ tx, organisationId, role }) => {
        // The lock also serialises the named-version limit for this design.
        const design = await findDesign(tx, organisationId, id, true);
        await requireDesignEditable(tx, organisationId, id, role);
        const [named] = await tx
          .select({ n: count() })
          .from(emailDesignVersions)
          .where(
            and(
              eq(emailDesignVersions.organisationId, organisationId),
              eq(emailDesignVersions.designId, id),
              eq(emailDesignVersions.kind, 'named'),
            ),
          );
        if ((named?.n ?? 0) >= DESIGN_LIMITS.namedVersions) {
          throw new AppError(
            409,
            'LIMIT_REACHED',
            `A design can have at most ${DESIGN_LIMITS.namedVersions} named versions. Delete one first.`,
          );
        }
        const [row] = await tx
          .insert(emailDesignVersions)
          .values({
            organisationId,
            designId: id,
            kind: 'named',
            label: input.label,
            revision: design.revision,
            document: design.document,
            createdByUserId: auth.user.id,
          })
          .returning({ id: emailDesignVersions.id });
        await recordAudit(tx, {
          organisationId,
          actorUserId: auth.user.id,
          action: 'design.version_named',
          targetType: 'email_design',
          targetId: id,
          metadata: { versionId: row!.id, label: input.label, revision: design.revision },
          ipAddress: clientMeta(request).ipAddress,
        });
        return row!.id;
      },
    );
    reply.code(201);
    return { id: versionId };
  });

  /**
   * Restore a version, made from the design's current `revision` (409
   * REVISION_CONFLICT otherwise). The current document is snapshotted first.
   */
  app.post('/api/designs/:id/versions/:versionId/restore', async (request) => {
    const auth = await requireAuth(request);
    const { id, versionId } = parseInput(versionParams, request.params);
    const input = parseDesign(designRestoreSchema, request.body);
    return inActiveOrganisation(
      app.db,
      auth,
      'templates:write',
      async ({ tx, organisationId, role }): Promise<DesignSaved> => {
        const design = await findDesign(tx, organisationId, id, true);
        await requireDesignEditable(tx, organisationId, id, role);
        if (design.revision !== input.revision) throw revisionConflict();
        const [version] = await tx
          .select({
            document: emailDesignVersions.document,
            revision: emailDesignVersions.revision,
          })
          .from(emailDesignVersions)
          .where(versionWhere(organisationId, id, versionId));
        if (!version) throw notFound('Version not found.');
        await tx.insert(emailDesignVersions).values({
          organisationId,
          designId: id,
          kind: 'restore',
          revision: design.revision,
          document: design.document,
          createdByUserId: auth.user.id,
        });
        const [row] = await tx
          .update(emailDesigns)
          .set({
            document: version.document,
            revision: design.revision + 1,
            updatedByUserId: auth.user.id,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(emailDesigns.organisationId, organisationId),
              eq(emailDesigns.id, id),
              eq(emailDesigns.revision, input.revision),
            ),
          )
          .returning({ revision: emailDesigns.revision, updatedAt: emailDesigns.updatedAt });
        if (!row) throw revisionConflict();
        await pruneAutoVersions(tx, organisationId, id);
        await recordAudit(tx, {
          organisationId,
          actorUserId: auth.user.id,
          action: 'design.restored',
          targetType: 'email_design',
          targetId: id,
          metadata: { versionId, fromRevision: version.revision, newRevision: row.revision },
          ipAddress: clientMeta(request).ipAddress,
        });
        return { revision: row.revision, updatedAt: row.updatedAt.toISOString() };
      },
    );
  });

  /** Delete a named version. Automatic snapshots are pruned, not deleted by hand. */
  app.delete('/api/designs/:id/versions/:versionId', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id, versionId } = parseInput(versionParams, request.params);
    await inActiveOrganisation(
      app.db,
      auth,
      'templates:write',
      async ({ tx, organisationId, role }) => {
        await findDesign(tx, organisationId, id, true);
        await requireDesignEditable(tx, organisationId, id, role);
        const [row] = await tx
          .delete(emailDesignVersions)
          .where(
            and(versionWhere(organisationId, id, versionId), eq(emailDesignVersions.kind, 'named')),
          )
          .returning({ label: emailDesignVersions.label });
        if (!row) throw notFound('Named version not found.');
        await recordAudit(tx, {
          organisationId,
          actorUserId: auth.user.id,
          action: 'design.version_deleted',
          targetType: 'email_design',
          targetId: id,
          metadata: { versionId, label: row.label },
          ipAddress: clientMeta(request).ipAddress,
        });
      },
    );
    reply.code(204);
  });
}
