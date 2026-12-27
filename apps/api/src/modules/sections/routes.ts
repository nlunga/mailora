/**
 * Saved sections (ADR-0008): reusable rows with immutable versions. Designs
 * hold copies, so nothing here ever changes an existing email.
 */
import type { FastifyInstance } from 'fastify';
import { and, asc, count, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  SECTION_LIMITS,
  sectionCreateSchema,
  sectionPublishSchema,
  sectionUpdateSchema,
  type SavedSection,
  type SavedSectionSummary,
} from '@mailora/shared';
import { emailSectionVersions, emailSections, users } from '../../db/schema/index.js';
import { recordAudit } from '../../lib/audit.js';
import { AppError, notFound, parseInput } from '../../lib/errors.js';
import { clientMeta, requireAuth } from '../../lib/http.js';
import { inActiveOrganisation } from '../../lib/organisation-scope.js';
import { lockForLimit } from '../contacts/service.js';
import { parseDesign } from '../designs/service.js';

const idParams = z.object({ id: z.uuid() });

function toSummary(r: {
  id: string;
  name: string;
  category: SavedSectionSummary['category'];
  version: number;
  updatedAt: Date;
  updatedById: string | null;
  updatedByName: string | null;
}): SavedSectionSummary {
  return {
    id: r.id,
    name: r.name,
    category: r.category,
    version: r.version,
    updatedAt: r.updatedAt.toISOString(),
    updatedBy:
      r.updatedById && r.updatedByName !== null
        ? { id: r.updatedById, name: r.updatedByName }
        : null,
  };
}

export async function sectionRoutes(app: FastifyInstance): Promise<void> {
  /**
   * Every section without its row (AUD-126): the builder lists up to 100, and
   * fetches a row only when one is inserted.
   */
  app.get('/api/sections', async (request) => {
    const auth = await requireAuth(request);
    const sections = await inActiveOrganisation(
      app.db,
      auth,
      'templates:read',
      async ({ tx, organisationId }): Promise<SavedSectionSummary[]> => {
        const rows = await tx
          .select({
            id: emailSections.id,
            name: emailSections.name,
            category: emailSections.category,
            version: emailSections.version,
            updatedAt: emailSections.updatedAt,
            updatedById: users.id,
            updatedByName: users.name,
          })
          .from(emailSections)
          .leftJoin(users, eq(users.id, emailSections.updatedByUserId))
          .where(eq(emailSections.organisationId, organisationId))
          .orderBy(asc(emailSections.name), asc(emailSections.id))
          .limit(SECTION_LIMITS.sections);
        return rows.map(toSummary);
      },
    );
    return { sections };
  });

  /** One section with its latest version's row. */
  app.get('/api/sections/:id', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const section = await inActiveOrganisation(
      app.db,
      auth,
      'templates:read',
      async ({ tx, organisationId }): Promise<SavedSection> => {
        const [r] = await tx
          .select({
            id: emailSections.id,
            name: emailSections.name,
            category: emailSections.category,
            version: emailSections.version,
            row: emailSectionVersions.row,
            updatedAt: emailSections.updatedAt,
            updatedById: users.id,
            updatedByName: users.name,
          })
          .from(emailSections)
          .innerJoin(
            emailSectionVersions,
            and(
              eq(emailSectionVersions.organisationId, emailSections.organisationId),
              eq(emailSectionVersions.sectionId, emailSections.id),
              eq(emailSectionVersions.version, emailSections.version),
            ),
          )
          .leftJoin(users, eq(users.id, emailSections.updatedByUserId))
          .where(and(eq(emailSections.organisationId, organisationId), eq(emailSections.id, id)));
        if (!r) throw notFound('Section not found.');
        return { ...toSummary(r), row: r.row };
      },
    );
    return { section };
  });

  app.post('/api/sections', async (request, reply) => {
    const auth = await requireAuth(request);
    const input = parseDesign(sectionCreateSchema, request.body);
    const id = await inActiveOrganisation(
      app.db,
      auth,
      'templates:write',
      async ({ tx, organisationId }) => {
        await lockForLimit(tx, organisationId, 'email_sections');
        const [existing] = await tx
          .select({ n: count() })
          .from(emailSections)
          .where(eq(emailSections.organisationId, organisationId));
        if ((existing?.n ?? 0) >= SECTION_LIMITS.sections) {
          throw new AppError(
            409,
            'LIMIT_REACHED',
            `An organisation can have at most ${SECTION_LIMITS.sections} saved sections.`,
          );
        }
        const [row] = await tx
          .insert(emailSections)
          .values({
            organisationId,
            name: input.name,
            category: input.category,
            createdByUserId: auth.user.id,
            updatedByUserId: auth.user.id,
          })
          .returning({ id: emailSections.id });
        await tx.insert(emailSectionVersions).values({
          organisationId,
          sectionId: row!.id,
          version: 1,
          row: input.row,
          createdByUserId: auth.user.id,
        });
        await recordAudit(tx, {
          organisationId,
          actorUserId: auth.user.id,
          action: 'section.created',
          targetType: 'email_section',
          targetId: row!.id,
          metadata: { name: input.name },
          ipAddress: clientMeta(request).ipAddress,
        });
        return row!.id;
      },
    );
    reply.code(201);
    return { id, version: 1 };
  });

  app.patch('/api/sections/:id', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const input = parseDesign(sectionUpdateSchema, request.body);
    await inActiveOrganisation(app.db, auth, 'templates:write', async ({ tx, organisationId }) => {
      const where = and(eq(emailSections.organisationId, organisationId), eq(emailSections.id, id));
      const [before] = await tx
        .select({ name: emailSections.name })
        .from(emailSections)
        .where(where)
        .for('update');
      if (!before) throw notFound('Saved section not found.');
      await tx
        .update(emailSections)
        .set({
          ...(input.name !== undefined && { name: input.name }),
          ...(input.category !== undefined && { category: input.category }),
          updatedByUserId: auth.user.id,
          updatedAt: new Date(),
        })
        .where(where);
      if (input.name !== undefined && input.name !== before.name) {
        await recordAudit(tx, {
          organisationId,
          actorUserId: auth.user.id,
          action: 'section.renamed',
          targetType: 'email_section',
          targetId: id,
          metadata: { from: before.name, to: input.name },
          ipAddress: clientMeta(request).ipAddress,
        });
      }
    });
    reply.code(204);
  });

  /**
   * Publish a new version from an edited copy. Refused (409
   * SECTION_VERSION_CONFLICT) unless the copy came from the latest version,
   * so one person's change is never silently replaced by another's.
   */
  app.post('/api/sections/:id/versions', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const input = parseDesign(sectionPublishSchema, request.body);
    const version = await inActiveOrganisation(
      app.db,
      auth,
      'templates:write',
      async ({ tx, organisationId }) => {
        const where = and(
          eq(emailSections.organisationId, organisationId),
          eq(emailSections.id, id),
        );
        const [section] = await tx
          .select({ version: emailSections.version, name: emailSections.name })
          .from(emailSections)
          .where(where)
          .for('update');
        if (!section) throw notFound('Saved section not found.');
        if (section.version !== input.basedOn) {
          throw new AppError(
            409,
            'SECTION_VERSION_CONFLICT',
            `“${section.name}” has a newer version (v${section.version}). Update this copy first, or save it as a new section.`,
          );
        }
        const next = section.version + 1;
        await tx.insert(emailSectionVersions).values({
          organisationId,
          sectionId: id,
          version: next,
          row: input.row,
          createdByUserId: auth.user.id,
        });
        await tx
          .update(emailSections)
          .set({ version: next, updatedByUserId: auth.user.id, updatedAt: new Date() })
          .where(and(where, eq(emailSections.version, input.basedOn)));
        // Keep the newest versions; copies of pruned ones keep working.
        await tx.execute(sql`
          delete from email_section_versions
          where organisation_id = ${organisationId} and section_id = ${id}
            and version <= ${next - SECTION_LIMITS.versionsKept}`);
        await recordAudit(tx, {
          organisationId,
          actorUserId: auth.user.id,
          action: 'section.version_published',
          targetType: 'email_section',
          targetId: id,
          metadata: { version: next },
          ipAddress: clientMeta(request).ipAddress,
        });
        return next;
      },
    );
    reply.code(201);
    return { version };
  });

  /** Copies already in designs stay as they are. */
  app.delete('/api/sections/:id', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    await inActiveOrganisation(app.db, auth, 'templates:write', async ({ tx, organisationId }) => {
      const [row] = await tx
        .delete(emailSections)
        .where(and(eq(emailSections.organisationId, organisationId), eq(emailSections.id, id)))
        .returning({ name: emailSections.name });
      if (!row) throw notFound('Saved section not found.');
      await recordAudit(tx, {
        organisationId,
        actorUserId: auth.user.id,
        action: 'section.deleted',
        targetType: 'email_section',
        targetId: id,
        metadata: { name: row.name },
        ipAddress: clientMeta(request).ipAddress,
      });
    });
    reply.code(204);
  });
}
