/**
 * Brand kits (ADR-0008): several per organisation, at most one default
 * (enforced by a partial unique index). New designs start with the default.
 */
import type { FastifyInstance } from 'fastify';
import { and, asc, count, desc, eq, ne } from 'drizzle-orm';
import { z } from 'zod';
import {
  BRAND_LIMITS,
  applyBrandKit,
  brandKitCreateSchema,
  brandKitSchema,
  brandKitUpdateSchema,
  type BrandKitSummary,
  type EmailDocument,
} from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import { brandKits } from '../../db/schema/index.js';
import { recordAudit } from '../../lib/audit.js';
import { AppError, notFound, parseInput } from '../../lib/errors.js';
import { clientMeta, requireAuth } from '../../lib/http.js';
import { inActiveOrganisation } from '../../lib/organisation-scope.js';
import { lockForLimit } from '../contacts/service.js';
import { parseDesign } from '../designs/service.js';

const idParams = z.object({ id: z.uuid() });

/** The document with the organisation's default brand kit applied, if it has one. */
export async function withDefaultBrandKit(
  tx: Transaction,
  organisationId: string,
  doc: EmailDocument,
): Promise<EmailDocument> {
  const [row] = await tx
    .select({ id: brandKits.id, kit: brandKits.kit })
    .from(brandKits)
    .where(and(eq(brandKits.organisationId, organisationId), eq(brandKits.isDefault, true)));
  if (!row) return doc;
  // Stored kits were validated on write; parse again so an older shape cannot break a design.
  const kit = brandKitSchema.safeParse(row.kit);
  return kit.success ? applyBrandKit(doc, row.id, kit.data) : doc;
}

/** Only one default: clear the others first (the unique index backs this up). */
async function clearDefault(tx: Transaction, organisationId: string, except?: string) {
  await tx
    .update(brandKits)
    .set({ isDefault: false })
    .where(
      and(
        eq(brandKits.organisationId, organisationId),
        eq(brandKits.isDefault, true),
        ...(except ? [ne(brandKits.id, except)] : []),
      ),
    );
}

export async function brandRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/brand-kits', async (request) => {
    const auth = await requireAuth(request);
    const kits = await inActiveOrganisation(
      app.db,
      auth,
      'templates:read',
      async ({ tx, organisationId }) => {
        const rows = await tx
          .select()
          .from(brandKits)
          .where(eq(brandKits.organisationId, organisationId))
          .orderBy(asc(brandKits.name), asc(brandKits.id))
          .limit(BRAND_LIMITS.kits);
        const readable: BrandKitSummary[] = [];
        // A kit stored in a shape this release cannot read is listed apart, so
        // it can be deleted rather than taking a place unseen (AUD-131).
        const unreadable: Array<{ id: string; name: string }> = [];
        for (const row of rows) {
          const kit = brandKitSchema.safeParse(row.kit);
          if (!kit.success) {
            unreadable.push({ id: row.id, name: row.name });
            continue;
          }
          readable.push({
            id: row.id,
            name: row.name,
            isDefault: row.isDefault,
            kit: kit.data,
            updatedAt: row.updatedAt.toISOString(),
          });
        }
        return { readable, unreadable };
      },
    );
    return { brandKits: kits.readable, unreadable: kits.unreadable };
  });

  app.post('/api/brand-kits', async (request, reply) => {
    const auth = await requireAuth(request);
    const input = parseDesign(brandKitCreateSchema, request.body);
    const id = await inActiveOrganisation(
      app.db,
      auth,
      'templates:write',
      async ({ tx, organisationId }) => {
        await lockForLimit(tx, organisationId, 'brand_kits');
        const [existing] = await tx
          .select({ n: count() })
          .from(brandKits)
          .where(eq(brandKits.organisationId, organisationId));
        const n = existing?.n ?? 0;
        if (n >= BRAND_LIMITS.kits) {
          throw new AppError(
            409,
            'LIMIT_REACHED',
            `An organisation can have at most ${BRAND_LIMITS.kits} brand kits.`,
          );
        }
        // The first kit becomes the default.
        const isDefault = input.isDefault || n === 0;
        if (isDefault) await clearDefault(tx, organisationId);
        const [row] = await tx
          .insert(brandKits)
          .values({
            organisationId,
            name: input.name,
            isDefault,
            kit: input.kit,
            createdByUserId: auth.user.id,
            updatedByUserId: auth.user.id,
          })
          .returning({ id: brandKits.id });
        await recordAudit(tx, {
          organisationId,
          actorUserId: auth.user.id,
          action: 'brand_kit.created',
          targetType: 'brand_kit',
          targetId: row!.id,
          metadata: { name: input.name, isDefault },
          ipAddress: clientMeta(request).ipAddress,
        });
        return row!.id;
      },
    );
    reply.code(201);
    return { id };
  });

  app.patch('/api/brand-kits/:id', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const input = parseDesign(brandKitUpdateSchema, request.body);
    await inActiveOrganisation(app.db, auth, 'templates:write', async ({ tx, organisationId }) => {
      // Default changes take the same lock as creates, so two cannot race the unique index.
      if (input.isDefault) await lockForLimit(tx, organisationId, 'brand_kits');
      const where = and(eq(brandKits.organisationId, organisationId), eq(brandKits.id, id));
      const [before] = await tx
        .select({ name: brandKits.name })
        .from(brandKits)
        .where(where)
        .for('update');
      if (!before) throw notFound('Brand kit not found.');
      if (input.isDefault) await clearDefault(tx, organisationId, id);
      await tx
        .update(brandKits)
        .set({
          ...(input.name !== undefined && { name: input.name }),
          ...(input.kit !== undefined && { kit: input.kit }),
          ...(input.isDefault && { isDefault: true }),
          updatedByUserId: auth.user.id,
          updatedAt: new Date(),
        })
        .where(where);
      await recordAudit(tx, {
        organisationId,
        actorUserId: auth.user.id,
        action: 'brand_kit.updated',
        targetType: 'brand_kit',
        targetId: id,
        metadata: {
          changed: Object.keys(input),
          ...(input.name !== undefined && input.name !== before.name
            ? { from: before.name, to: input.name }
            : {}),
        },
        ipAddress: clientMeta(request).ipAddress,
      });
    });
    reply.code(204);
  });

  /** Designs that used the kit keep their colours; they just lose the brand checks. */
  app.delete('/api/brand-kits/:id', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    await inActiveOrganisation(app.db, auth, 'templates:write', async ({ tx, organisationId }) => {
      const [row] = await tx
        .delete(brandKits)
        .where(and(eq(brandKits.organisationId, organisationId), eq(brandKits.id, id)))
        .returning({ name: brandKits.name, isDefault: brandKits.isDefault });
      if (!row) throw notFound('Brand kit not found.');
      // The default goes to the most recently changed kit left that this
      // version can read, so new designs stay branded (AUD-131); with none,
      // there is no default.
      if (row.isDefault) {
        const left = await tx
          .select({ id: brandKits.id, kit: brandKits.kit })
          .from(brandKits)
          .where(eq(brandKits.organisationId, organisationId))
          .orderBy(desc(brandKits.updatedAt), brandKits.id);
        const next = left.find((k) => brandKitSchema.safeParse(k.kit).success);
        if (next) {
          await tx
            .update(brandKits)
            .set({ isDefault: true })
            .where(and(eq(brandKits.organisationId, organisationId), eq(brandKits.id, next.id)));
        }
      }
      await recordAudit(tx, {
        organisationId,
        actorUserId: auth.user.id,
        action: 'brand_kit.deleted',
        targetType: 'brand_kit',
        targetId: id,
        metadata: { name: row.name },
        ipAddress: clientMeta(request).ipAddress,
      });
    });
    reply.code(204);
  });
}
