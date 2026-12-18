import type { FastifyInstance } from 'fastify';
import { and, asc, count, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  SEGMENT_LIMITS,
  segmentInputSchema,
  segmentPreviewSchema,
  segmentProblems,
  type SegmentDefinition,
  type SegmentDetail,
  type SegmentLookups,
  type SegmentPreview,
  type SegmentSummary,
} from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import { audiences, customFields, segments, tags } from '../../db/schema/index.js';
import { recordAudit } from '../../lib/audit.js';
import { AppError, isUniqueViolation, notFound, parseInput } from '../../lib/errors.js';
import { clientMeta, requireAuth, userRateLimitKey } from '../../lib/http.js';
import { inActiveOrganisation } from '../../lib/organisation-scope.js';
import { lockForLimit } from '../contacts/service.js';
import {
  UNREADABLE_DEFINITION,
  countSegment,
  findProblems,
  invalidSegment,
  sampleSegment,
  segmentWhere,
  storedDefinition,
  withSegmentTimeout,
} from './service.js';

const idParams = z.object({ id: z.uuid() });
/**
 * Counting runs real queries over every contact: keep it to a human pace.
 * The builder's live preview is debounced, so 60 a minute is generous.
 */
const evaluateLimit = {
  config: { rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: userRateLimitKey } },
};

type SegmentRow = typeof segments.$inferSelect;

function conditionCount(definition: SegmentDefinition): number {
  return definition.groups.reduce((n, g) => n + g.conditions.length, 0);
}

/** All of the organisation's audiences, tags and fields (each list is capped). */
async function organisationLookups(
  tx: Transaction,
  organisationId: string,
): Promise<SegmentLookups> {
  const audienceRows = await tx
    .select({ id: audiences.id, name: audiences.name })
    .from(audiences)
    .where(eq(audiences.organisationId, organisationId));
  const tagRows = await tx
    .select({ id: tags.id, name: tags.name })
    .from(tags)
    .where(eq(tags.organisationId, organisationId));
  const fieldRows = await tx
    .select({ id: customFields.id, label: customFields.label, type: customFields.type })
    .from(customFields)
    .where(eq(customFields.organisationId, organisationId));
  return {
    audiences: new Map(audienceRows.map((a) => [a.id, a.name])),
    tags: new Map(tagRows.map((t) => [t.id, t.name])),
    fields: new Map(fieldRows.map((f) => [f.id, { label: f.label, type: f.type }])),
  };
}

function summary(row: SegmentRow, problemCount: number): SegmentSummary {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    conditionCount: conditionCount(row.definition),
    problemCount,
    lastCount: row.lastCount,
    lastCountedAt: row.lastCountedAt?.toISOString() ?? null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function duplicateName(err: unknown): never {
  if (isUniqueViolation(err, 'segments_org_name_key')) {
    throw new AppError(409, 'DUPLICATE_NAME', 'A segment with this name already exists.', {
      name: ['A segment with this name already exists'],
    });
  }
  throw err;
}

/** A segment cannot be saved naming a deleted audience, tag or field. */
async function requireUsable(tx: Transaction, organisationId: string, d: SegmentDefinition) {
  const problems = await findProblems(tx, organisationId, d);
  if (problems.length > 0) throw invalidSegment(problems);
}

export async function segmentRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/segments', async (request) => {
    const auth = await requireAuth(request);
    const items = await inActiveOrganisation(
      app.db,
      auth,
      'contacts:read',
      async ({ tx, organisationId }): Promise<SegmentSummary[]> => {
        const rows = await tx
          .select()
          .from(segments)
          .where(eq(segments.organisationId, organisationId))
          .orderBy(asc(sql`lower(${segments.name})`))
          .limit(SEGMENT_LIMITS.segments);
        const lookups = await organisationLookups(tx, organisationId);
        return rows.map((r) => {
          const definition = storedDefinition(r.definition);
          return summary(r, definition ? segmentProblems(definition, lookups).length : 1);
        });
      },
    );
    return { segments: items };
  });

  app.get('/api/segments/:id', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    return inActiveOrganisation(
      app.db,
      auth,
      'contacts:read',
      async ({ tx, organisationId }): Promise<SegmentDetail> => {
        const [row] = await tx
          .select()
          .from(segments)
          .where(and(eq(segments.organisationId, organisationId), eq(segments.id, id)));
        if (!row) throw notFound('Segment not found.');
        const definition = storedDefinition(row.definition);
        const problems = definition
          ? await findProblems(tx, organisationId, definition)
          : [UNREADABLE_DEFINITION];
        return {
          ...summary(row, problems.length),
          definition: row.definition,
          problems,
          createdAt: row.createdAt.toISOString(),
        };
      },
    );
  });

  app.post('/api/segments', async (request, reply) => {
    const auth = await requireAuth(request);
    const input = parseInput(segmentInputSchema, request.body);
    const id = await inActiveOrganisation(
      app.db,
      auth,
      'contacts:write',
      async ({ tx, organisationId }) => {
        await requireUsable(tx, organisationId, input.definition);
        await lockForLimit(tx, organisationId, 'segments');
        const [existing] = await tx
          .select({ n: count() })
          .from(segments)
          .where(eq(segments.organisationId, organisationId));
        if ((existing?.n ?? 0) >= SEGMENT_LIMITS.segments) {
          throw new AppError(
            409,
            'LIMIT_REACHED',
            `An organisation can have at most ${SEGMENT_LIMITS.segments} segments.`,
          );
        }
        const [row] = await tx
          .transaction((sp) =>
            sp
              .insert(segments)
              .values({ organisationId, createdByUserId: auth.user.id, ...input })
              .returning({ id: segments.id }),
          )
          .catch(duplicateName);
        await recordAudit(tx, {
          organisationId,
          actorUserId: auth.user.id,
          action: 'segment.created',
          targetType: 'segment',
          targetId: row!.id,
          ipAddress: clientMeta(request).ipAddress,
        });
        return row!.id;
      },
    );
    reply.code(201);
    return { id };
  });

  app.put('/api/segments/:id', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const input = parseInput(segmentInputSchema, request.body);
    await inActiveOrganisation(app.db, auth, 'contacts:write', async ({ tx, organisationId }) => {
      await requireUsable(tx, organisationId, input.definition);
      const [row] = await tx
        .transaction((sp) =>
          sp
            .update(segments)
            .set({
              ...input,
              // The cached size described the old definition.
              lastCount: null,
              lastCountedAt: null,
              updatedAt: new Date(),
            })
            .where(and(eq(segments.organisationId, organisationId), eq(segments.id, id)))
            .returning({ id: segments.id }),
        )
        .catch(duplicateName);
      if (!row) throw notFound('Segment not found.');
      await recordAudit(tx, {
        organisationId,
        actorUserId: auth.user.id,
        action: 'segment.updated',
        targetType: 'segment',
        targetId: id,
        ipAddress: clientMeta(request).ipAddress,
      });
    });
    return { status: 'updated' };
  });

  app.delete('/api/segments/:id', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    await inActiveOrganisation(app.db, auth, 'contacts:write', async ({ tx, organisationId }) => {
      const [row] = await tx
        .delete(segments)
        .where(and(eq(segments.organisationId, organisationId), eq(segments.id, id)))
        .returning({ name: segments.name });
      if (!row) throw notFound('Segment not found.');
      await recordAudit(tx, {
        organisationId,
        actorUserId: auth.user.id,
        action: 'segment.deleted',
        targetType: 'segment',
        targetId: id,
        metadata: { name: row.name },
        ipAddress: clientMeta(request).ipAddress,
      });
    });
    reply.code(204);
  });

  /** Count and sample an unsaved definition, for the builder's live preview. */
  app.post('/api/segments/preview', evaluateLimit, async (request) => {
    const auth = await requireAuth(request);
    const { definition } = parseInput(segmentPreviewSchema, request.body);
    return inActiveOrganisation(
      app.db,
      auth,
      'contacts:read',
      async ({ tx, organisationId }): Promise<SegmentPreview> => {
        const where = await segmentWhere(tx, organisationId, definition);
        return withSegmentTimeout(tx, async () => ({
          count: await countSegment(tx, organisationId, where),
          sample: await sampleSegment(tx, organisationId, where),
        }));
      },
    );
  });

  /** Count a saved segment now, and remember the result for the list. */
  app.post('/api/segments/:id/count', evaluateLimit, async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    return inActiveOrganisation(app.db, auth, 'contacts:read', async ({ tx, organisationId }) => {
      const [row] = await tx
        .select({
          definition: segments.definition,
          version: sql<string>`${segments.updatedAt}::text`,
        })
        .from(segments)
        .where(and(eq(segments.organisationId, organisationId), eq(segments.id, id)));
      if (!row) throw notFound('Segment not found.');
      const definition = storedDefinition(row.definition);
      if (!definition) throw invalidSegment([UNREADABLE_DEFINITION]);
      const where = await segmentWhere(tx, organisationId, definition);
      const countedAt = new Date();
      const n = await withSegmentTimeout(tx, async () => {
        const total = await countSegment(tx, organisationId, where);
        // Only a display cache: guarded so a count of an older definition
        // (edited meanwhile) is not stored against the new one. Inside the
        // timeout wrapper, so a long lock wait is a 503, not a 500.
        await tx
          .update(segments)
          .set({ lastCount: total, lastCountedAt: countedAt })
          .where(
            and(
              eq(segments.organisationId, organisationId),
              eq(segments.id, id),
              sql`${segments.updatedAt} = ${row.version}::timestamptz`,
            ),
          );
        return total;
      });
      return { count: n, countedAt: countedAt.toISOString() };
    });
  });
}
