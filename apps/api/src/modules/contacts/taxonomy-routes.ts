import type { FastifyInstance } from 'fastify';
import { assertRoomFor } from '../billing/entitlements.js';
import { and, asc, count, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  CONTACT_LIMITS,
  SUBSCRIBER_STATES,
  audienceInputSchema,
  customFieldCreateSchema,
  customFieldUpdateSchema,
  tagInputSchema,
  type AudienceSummary,
  type CustomFieldSummary,
  type SubscriberState,
  type TagSummary,
} from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import { audiences, contactTags, customFields, tags } from '../../db/schema/index.js';
import { recordAudit } from '../../lib/audit.js';
import { AppError, isUniqueViolation, notFound, parseInput } from '../../lib/errors.js';
import { clientMeta, requireAuth } from '../../lib/http.js';
import { inActiveOrganisation } from '../../lib/organisation-scope.js';
import { lockForLimit } from './service.js';

const idParams = z.object({ id: z.uuid() });

function duplicateName(err: unknown, constraint: string, what: string): never {
  if (isUniqueViolation(err, constraint)) {
    throw new AppError(409, 'DUPLICATE_NAME', `A ${what} with this name already exists.`, {
      name: [`A ${what} with this name already exists`],
    });
  }
  throw err;
}

async function enforceLimit(
  tx: Transaction,
  table: typeof audiences | typeof tags | typeof customFields,
  organisationId: string,
  limit: number,
  what: string,
): Promise<void> {
  // Count-then-insert is serialised per organisation, so parallel creates
  // cannot overshoot the limit (AUD-052).
  await lockForLimit(tx, organisationId, what);
  const [row] = await tx
    .select({ n: count() })
    .from(table)
    .where(eq(table.organisationId, organisationId));
  if ((row?.n ?? 0) >= limit) {
    throw new AppError(409, 'LIMIT_REACHED', `An organisation can have at most ${limit} ${what}.`);
  }
}

/** Insert inside a savepoint so a unique violation does not abort the transaction. */
function savepoint<T>(tx: Transaction, fn: (sp: Transaction) => Promise<T>): Promise<T> {
  return tx.transaction(fn);
}

export async function taxonomyRoutes(app: FastifyInstance): Promise<void> {
  // ---- Audiences ------------------------------------------------------------

  app.get('/api/audiences', async (request) => {
    const auth = await requireAuth(request);
    const items = await inActiveOrganisation(
      app.db,
      auth,
      'contacts:read',
      async ({ tx, organisationId }): Promise<AudienceSummary[]> => {
        const rows = await tx
          .select()
          .from(audiences)
          .where(eq(audiences.organisationId, organisationId))
          .orderBy(asc(sql`lower(${audiences.name})`))
          .limit(CONTACT_LIMITS.audiences);
        // Kept by triggers (AUD-337, ADR-0021): folded totals by effective
        // state, plus the changes not yet folded (a minute's worth).
        const kept = await tx.execute<{
          audience_id: string;
          state: SubscriberState;
          members: string;
        }>(sql`select audience_id, state, sum(members)::bigint as members
                 from (select audience_id, state, members from audience_counts
                        where organisation_id = ${organisationId}
                       union all
                       select audience_id, state, delta from audience_count_changes
                        where organisation_id = ${organisationId}) k
                group by 1, 2`);
        const empty = () =>
          Object.fromEntries(SUBSCRIBER_STATES.map((s) => [s, 0])) as Record<
            SubscriberState,
            number
          >;
        const byAudience = new Map<string, Record<SubscriberState, number>>();
        for (const r of kept.rows) {
          const counts = byAudience.get(r.audience_id) ?? empty();
          byAudience.set(r.audience_id, counts);
          const members = Number(r.members);
          if (members < 0) {
            // Drift (something changed memberships around the triggers): show
            // zero, and say so; audience_counts_rebuild repairs it.
            request.log.warn(
              { audienceId: r.audience_id, state: r.state, members },
              'negative audience count',
            );
          }
          counts[r.state] = Math.max(0, members);
        }
        return rows.map((a) => ({
          id: a.id,
          name: a.name,
          description: a.description,
          doubleOptIn: a.doubleOptIn,
          createdAt: a.createdAt.toISOString(),
          counts: byAudience.get(a.id) ?? empty(),
        }));
      },
    );
    return { audiences: items };
  });

  app.post('/api/audiences', async (request, reply) => {
    const auth = await requireAuth(request);
    const input = parseInput(audienceInputSchema, request.body);
    const id = await inActiveOrganisation(
      app.db,
      auth,
      'contacts:write',
      async ({ tx, organisationId }) => {
        await enforceLimit(tx, audiences, organisationId, CONTACT_LIMITS.audiences, 'audiences');
        await assertRoomFor(tx, organisationId, 'audiences');
        const [row] = await savepoint(tx, (sp) =>
          sp
            .insert(audiences)
            .values({ organisationId, ...input })
            .returning({ id: audiences.id }),
        ).catch((err: unknown) => duplicateName(err, 'audiences_org_name_key', 'audience'));
        await recordAudit(tx, {
          organisationId,
          actorUserId: auth.user.id,
          action: 'audience.created',
          targetType: 'audience',
          targetId: row!.id,
          ipAddress: clientMeta(request).ipAddress,
        });
        return row!.id;
      },
    );
    reply.code(201);
    return { id };
  });

  app.patch('/api/audiences/:id', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const input = parseInput(audienceInputSchema, request.body);
    await inActiveOrganisation(app.db, auth, 'contacts:write', async ({ tx, organisationId }) => {
      const [row] = await savepoint(tx, (sp) =>
        sp
          .update(audiences)
          .set({ ...input, updatedAt: new Date() })
          .where(and(eq(audiences.id, id), eq(audiences.organisationId, organisationId)))
          .returning({ id: audiences.id }),
      ).catch((err: unknown) => duplicateName(err, 'audiences_org_name_key', 'audience'));
      if (!row) throw notFound('Audience not found.');
    });
    return { status: 'updated' };
  });

  app.delete('/api/audiences/:id', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    await inActiveOrganisation(app.db, auth, 'contacts:write', async ({ tx, organisationId }) => {
      // Memberships go with the audience (cascade); contacts and their history stay.
      const [row] = await tx
        .delete(audiences)
        .where(and(eq(audiences.id, id), eq(audiences.organisationId, organisationId)))
        .returning({ id: audiences.id, name: audiences.name });
      if (!row) throw notFound('Audience not found.');
      await recordAudit(tx, {
        organisationId,
        actorUserId: auth.user.id,
        action: 'audience.deleted',
        targetType: 'audience',
        targetId: id,
        metadata: { name: row.name },
        ipAddress: clientMeta(request).ipAddress,
      });
    });
    reply.code(204);
    return reply.send();
  });

  // ---- Tags -----------------------------------------------------------------

  app.get('/api/tags', async (request) => {
    const auth = await requireAuth(request);
    const items = await inActiveOrganisation(
      app.db,
      auth,
      'contacts:read',
      async ({ tx, organisationId }): Promise<TagSummary[]> =>
        tx
          .select({
            id: tags.id,
            name: tags.name,
            contactCount: sql<number>`count(${contactTags.contactId})::int`,
          })
          .from(tags)
          .leftJoin(
            contactTags,
            and(
              eq(contactTags.organisationId, tags.organisationId),
              eq(contactTags.tagId, tags.id),
            ),
          )
          .where(eq(tags.organisationId, organisationId))
          .groupBy(tags.id)
          .orderBy(asc(sql`lower(${tags.name})`))
          .limit(CONTACT_LIMITS.tags),
    );
    return { tags: items };
  });

  app.post('/api/tags', async (request, reply) => {
    const auth = await requireAuth(request);
    const input = parseInput(tagInputSchema, request.body);
    const id = await inActiveOrganisation(
      app.db,
      auth,
      'contacts:write',
      async ({ tx, organisationId }) => {
        await enforceLimit(tx, tags, organisationId, CONTACT_LIMITS.tags, 'tags');
        const [row] = await savepoint(tx, (sp) =>
          sp.insert(tags).values({ organisationId, name: input.name }).returning({ id: tags.id }),
        ).catch((err: unknown) => duplicateName(err, 'tags_org_name_key', 'tag'));
        return row!.id;
      },
    );
    reply.code(201);
    return { id };
  });

  app.patch('/api/tags/:id', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const input = parseInput(tagInputSchema, request.body);
    await inActiveOrganisation(app.db, auth, 'contacts:write', async ({ tx, organisationId }) => {
      const [row] = await savepoint(tx, (sp) =>
        sp
          .update(tags)
          .set({ name: input.name })
          .where(and(eq(tags.id, id), eq(tags.organisationId, organisationId)))
          .returning({ id: tags.id }),
      ).catch((err: unknown) => duplicateName(err, 'tags_org_name_key', 'tag'));
      if (!row) throw notFound('Tag not found.');
    });
    return { status: 'updated' };
  });

  app.delete('/api/tags/:id', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    await inActiveOrganisation(app.db, auth, 'contacts:write', async ({ tx, organisationId }) => {
      const [row] = await tx
        .delete(tags)
        .where(and(eq(tags.id, id), eq(tags.organisationId, organisationId)))
        .returning({ id: tags.id });
      if (!row) throw notFound('Tag not found.');
    });
    reply.code(204);
    return reply.send();
  });

  // ---- Custom fields --------------------------------------------------------

  app.get('/api/custom-fields', async (request) => {
    const auth = await requireAuth(request);
    const items = await inActiveOrganisation(
      app.db,
      auth,
      'contacts:read',
      async ({ tx, organisationId }): Promise<CustomFieldSummary[]> =>
        tx
          .select({
            id: customFields.id,
            key: customFields.key,
            label: customFields.label,
            type: customFields.type,
          })
          .from(customFields)
          .where(eq(customFields.organisationId, organisationId))
          .orderBy(asc(customFields.createdAt), asc(customFields.id))
          .limit(CONTACT_LIMITS.customFields),
    );
    return { fields: items };
  });

  app.post('/api/custom-fields', async (request, reply) => {
    const auth = await requireAuth(request);
    const input = parseInput(customFieldCreateSchema, request.body);
    const id = await inActiveOrganisation(
      app.db,
      auth,
      'contacts:write',
      async ({ tx, organisationId }) => {
        await enforceLimit(
          tx,
          customFields,
          organisationId,
          CONTACT_LIMITS.customFields,
          'custom fields',
        );
        const [row] = await savepoint(tx, (sp) =>
          sp
            .insert(customFields)
            .values({ organisationId, ...input })
            .returning({ id: customFields.id }),
        ).catch((err: unknown) => {
          if (isUniqueViolation(err, 'custom_fields_org_key_key')) {
            throw new AppError(409, 'DUPLICATE_KEY', 'A field with this key already exists.', {
              key: ['A field with this key already exists'],
            });
          }
          throw err;
        });
        return row!.id;
      },
    );
    reply.code(201);
    return { id };
  });

  app.patch('/api/custom-fields/:id', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    // Only the label changes: the key is a merge tag and the type defines stored values.
    const input = parseInput(customFieldUpdateSchema, request.body);
    await inActiveOrganisation(app.db, auth, 'contacts:write', async ({ tx, organisationId }) => {
      const [row] = await tx
        .update(customFields)
        .set({ label: input.label, updatedAt: new Date() })
        .where(and(eq(customFields.id, id), eq(customFields.organisationId, organisationId)))
        .returning({ id: customFields.id });
      if (!row) throw notFound('Field not found.');
    });
    return { status: 'updated' };
  });

  app.delete('/api/custom-fields/:id', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    await inActiveOrganisation(app.db, auth, 'contacts:write', async ({ tx, organisationId }) => {
      // A "Show to" rule on this field in an email being sent (or a live
      // automation's) would silently change who sees the section (ADR-0026).
      const [field] = await tx
        .select({ key: customFields.key })
        .from(customFields)
        .where(and(eq(customFields.id, id), eq(customFields.organisationId, organisationId)));
      if (!field) throw notFound('Field not found.');
      const { rows: users } = await tx.execute<{ name: string; kind: string }>(sql`
        select c.name, c.kind from campaigns c
        join email_designs d on d.id = c.design_id and d.organisation_id = c.organisation_id
        where c.organisation_id = ${organisationId}
          and (c.status in ('scheduled', 'queued', 'sending', 'paused')
               or (c.kind = 'automation' and c.automation_retired_at is null))
          and jsonb_path_exists(
                coalesce(c.sent_document, d.document),
                '$.rows[*].showIf.rules[*] ? (@.field == $f)',
                jsonb_build_object('f', ${`contact.${field.key}`}::text))
        order by c.name limit 3`);
      if (users.length > 0) {
        throw new AppError(
          409,
          'FIELD_IN_USE',
          `This field decides who sees a section of ${users
            .map(
              (u) =>
                `${u.kind === 'automation' ? 'an automation email' : 'the campaign'} "${u.name}"`,
            )
            .join(', ')}. Remove that "Show to" rule first, or wait until it has been sent.`,
        );
      }
      // Stored values are keyed by field id, so they become unreachable at once
      // and can never reappear under a new field with the same key.
      const [row] = await tx
        .delete(customFields)
        .where(and(eq(customFields.id, id), eq(customFields.organisationId, organisationId)))
        .returning({ id: customFields.id, key: customFields.key });
      if (!row) throw notFound('Field not found.');
      await recordAudit(tx, {
        organisationId,
        actorUserId: auth.user.id,
        action: 'custom_field.deleted',
        targetType: 'custom_field',
        targetId: id,
        metadata: { key: row.key },
        ipAddress: clientMeta(request).ipAddress,
      });
    });
    reply.code(204);
    return reply.send();
  });
}
