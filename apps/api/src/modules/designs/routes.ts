import type { FastifyInstance } from 'fastify';
import { and, count, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  DESIGN_LIMITS,
  copyName,
  designCreateSchema,
  designDuplicateSchema,
  designUpdateSchema,
  starterDocument,
  type DesignDetail,
  type DesignSaved,
  type DesignSummary,
} from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import { emailDesigns, users } from '../../db/schema/index.js';
import { recordAudit } from '../../lib/audit.js';
import { AppError, notFound, parseInput } from '../../lib/errors.js';
import { clientMeta, requireAuth } from '../../lib/http.js';
import { inActiveOrganisation } from '../../lib/organisation-scope.js';
import { lockForLimit } from '../contacts/service.js';
import { documentError } from '../email/routes.js';

/** Like parseInput, but errors keep their full path (e.g. document.rows.0.columns). */
function parseDesign<T extends z.ZodType>(schema: T, body: unknown): z.output<T> {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) throw documentError(parsed.error);
  return parsed.data;
}

const idParams = z.object({ id: z.uuid() });

const summaryColumns = {
  id: emailDesigns.id,
  name: emailDesigns.name,
  revision: emailDesigns.revision,
  rowCount: sql<number>`jsonb_array_length(${emailDesigns.document} -> 'rows')`.mapWith(Number),
  updatedAt: emailDesigns.updatedAt,
  updatedById: users.id,
  updatedByName: users.name,
};

type SummaryRow = {
  id: string;
  name: string;
  revision: number;
  rowCount: number;
  updatedAt: Date;
  updatedById: string | null;
  updatedByName: string | null;
};

function summary(row: SummaryRow): DesignSummary {
  return {
    id: row.id,
    name: row.name,
    revision: row.revision,
    rowCount: row.rowCount,
    updatedAt: row.updatedAt.toISOString(),
    updatedBy:
      row.updatedById && row.updatedByName !== null
        ? { id: row.updatedById, name: row.updatedByName }
        : null,
  };
}

/** Creates count against the organisation's limit, checked under a lock. */
async function requireRoom(tx: Transaction, organisationId: string) {
  await lockForLimit(tx, organisationId, 'email_designs');
  const [existing] = await tx
    .select({ n: count() })
    .from(emailDesigns)
    .where(eq(emailDesigns.organisationId, organisationId));
  if ((existing?.n ?? 0) >= DESIGN_LIMITS.designs) {
    throw new AppError(
      409,
      'LIMIT_REACHED',
      `An organisation can have at most ${DESIGN_LIMITS.designs} email designs.`,
    );
  }
}

function revisionConflict(): AppError {
  return new AppError(
    409,
    'REVISION_CONFLICT',
    'This design was changed somewhere else. Reload it to see the latest version.',
  );
}

export async function designRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/designs', async (request) => {
    const auth = await requireAuth(request);
    const items = await inActiveOrganisation(
      app.db,
      auth,
      'templates:read',
      async ({ tx, organisationId }) => {
        const rows = await tx
          .select(summaryColumns)
          .from(emailDesigns)
          .leftJoin(users, eq(users.id, emailDesigns.updatedByUserId))
          .where(eq(emailDesigns.organisationId, organisationId))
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
          })
          .from(emailDesigns)
          .leftJoin(users, eq(users.id, emailDesigns.updatedByUserId))
          .where(and(eq(emailDesigns.organisationId, organisationId), eq(emailDesigns.id, id)));
        if (!row) throw notFound('Email design not found.');
        return {
          ...summary(row),
          document: row.document,
          createdAt: row.createdAt.toISOString(),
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
        await requireRoom(tx, organisationId);
        const [row] = await tx
          .insert(emailDesigns)
          .values({
            organisationId,
            name: input.name,
            document: input.document ?? starterDocument(),
            createdByUserId: auth.user.id,
            updatedByUserId: auth.user.id,
          })
          .returning({ id: emailDesigns.id });
        await recordAudit(tx, {
          organisationId,
          actorUserId: auth.user.id,
          action: 'design.created',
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
      async ({ tx, organisationId }): Promise<DesignSaved> => {
        const where = and(eq(emailDesigns.organisationId, organisationId), eq(emailDesigns.id, id));
        const [before] = await tx
          .select({ name: emailDesigns.name, revision: emailDesigns.revision })
          .from(emailDesigns)
          .where(where)
          .for('update');
        if (!before) throw notFound('Email design not found.');
        if (before.revision !== input.revision) throw revisionConflict();
        const [row] = await tx
          .update(emailDesigns)
          .set({
            ...(input.name !== undefined && { name: input.name }),
            ...(input.document !== undefined && { document: input.document }),
            revision: before.revision + 1,
            updatedByUserId: auth.user.id,
            updatedAt: new Date(),
          })
          // Also conditional on the revision, so correctness does not rest on the lock alone.
          .where(and(where, eq(emailDesigns.revision, input.revision)))
          .returning({ revision: emailDesigns.revision, updatedAt: emailDesigns.updatedAt });
        if (!row) throw revisionConflict();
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
          .select({ name: emailDesigns.name, document: emailDesigns.document })
          .from(emailDesigns)
          .where(and(eq(emailDesigns.organisationId, organisationId), eq(emailDesigns.id, id)));
        if (!source) throw notFound('Email design not found.');
        await requireRoom(tx, organisationId);
        const [row] = await tx
          .insert(emailDesigns)
          .values({
            organisationId,
            name: input.name ?? copyName(source.name),
            document: source.document,
            createdByUserId: auth.user.id,
            updatedByUserId: auth.user.id,
          })
          .returning({ id: emailDesigns.id });
        await recordAudit(tx, {
          organisationId,
          actorUserId: auth.user.id,
          action: 'design.duplicated',
          targetType: 'email_design',
          targetId: row!.id,
          metadata: { sourceId: id },
          ipAddress: clientMeta(request).ipAddress,
        });
        return row!.id;
      },
    );
    reply.code(201);
    return { id: newId };
  });

  app.delete('/api/designs/:id', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    await inActiveOrganisation(app.db, auth, 'templates:write', async ({ tx, organisationId }) => {
      const [row] = await tx
        .delete(emailDesigns)
        .where(and(eq(emailDesigns.organisationId, organisationId), eq(emailDesigns.id, id)))
        .returning({ name: emailDesigns.name });
      if (!row) throw notFound('Email design not found.');
      await recordAudit(tx, {
        organisationId,
        actorUserId: auth.user.id,
        action: 'design.deleted',
        targetType: 'email_design',
        targetId: id,
        metadata: { name: row.name },
        ipAddress: clientMeta(request).ipAddress,
      });
    });
    reply.code(204);
  });
}
