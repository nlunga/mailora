/**
 * API v1 contacts, audiences, tags and custom fields (ADR-0015). Changes go
 * through the same contact operations as the web app, with source `api`.
 */
import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  apiContactCreateSchema,
  apiContactListQuerySchema,
  apiContactUpdateSchema,
  apiListQuerySchema,
  apiSubscriptionSchema,
  apiTagsChangeSchema,
  type ApiContact,
  type Page,
} from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import { AppError, parseInput } from '../../lib/errors.js';
import { invalidCursor } from '../../lib/pagination.js';
import {
  changeContactTags,
  contactNotFound,
  createContact,
  deleteContact,
  lockContact,
  removeFromAudience,
  setSubscription,
  updateContact,
} from '../contacts/operations.js';
import { loadApiContacts } from '../contacts/public-shape.js';
import { consentRequired, requireOwned } from '../contacts/service.js';
import { inApiScope } from './plugin.js';

const idParams = z.object({ id: z.uuid() });
const subscriptionParams = z.object({ id: z.uuid(), audienceId: z.uuid() });

/** Custom field values by key → by id; unknown keys are a 400. */
async function attributesByKey(
  tx: Transaction,
  organisationId: string,
  fields: Record<string, unknown> | undefined,
): Promise<Record<string, unknown> | undefined> {
  if (!fields) return undefined;
  const byKey = new Map(
    (
      await tx.execute<{ id: string; key: string }>(sql`
        select id, key from custom_fields where organisation_id = ${organisationId}`)
    ).rows.map((r) => [r.key, r.id]),
  );
  const out: Record<string, unknown> = {};
  const errors: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(fields)) {
    const id = byKey.get(key);
    if (id) out[id] = value;
    else errors[`fields.${key}`] = ['There is no custom field with this key'];
  }
  if (Object.keys(errors).length > 0) {
    throw new AppError(400, 'VALIDATION_FAILED', 'Check the highlighted fields.', errors);
  }
  return out;
}

/** Contact list cursor: (updated_at as PostgreSQL prints it, id) or (created_at, id). */
function encodeCursor(key: string, id: string): string {
  return Buffer.from(JSON.stringify([key, id]), 'utf8').toString('base64url');
}
function decodeCursor(cursor: string): { key: string; id: string } {
  try {
    const v = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown;
    if (
      Array.isArray(v) &&
      v.length === 2 &&
      typeof v[0] === 'string' &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(v[0]) &&
      typeof v[1] === 'string' &&
      /^[0-9a-f-]{36}$/.test(v[1])
    ) {
      return { key: v[0], id: v[1] };
    }
  } catch {
    // Falls through to the error below.
  }
  throw invalidCursor();
}

export async function apiV1ContactRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/v1/contacts', async (request): Promise<Page<ApiContact>> => {
    const q = parseInput(apiContactListQuerySchema, request.query);
    return inApiScope(app, request, 'contacts:read', async ({ tx, organisationId }) => {
      const after = q.cursor ? decodeCursor(q.cursor) : null;
      // With updatedSince: oldest change first (for syncing); otherwise newest first.
      const sync = q.updatedSince !== undefined;
      const col = sync ? sql`updated_at` : sql`created_at`;
      const rows = (
        await tx.execute<{ id: string; k: string }>(sql`
          select id, to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as k
          from contacts
          where organisation_id = ${organisationId}
            ${q.email ? sql`and email = ${q.email}` : sql``}
            ${sync ? sql`and updated_at >= ${q.updatedSince}::timestamptz` : sql``}
            ${
              after
                ? sync
                  ? sql`and (updated_at, id) > (${after.key}::timestamptz, ${after.id}::uuid)`
                  : sql`and (created_at, id) < (${after.key}::timestamptz, ${after.id}::uuid)`
                : sql``
            }
          order by ${sync ? sql`updated_at, id` : sql`created_at desc, id desc`}
          limit ${q.limit + 1}`)
      ).rows;
      const page = rows.slice(0, q.limit);
      const loaded = await loadApiContacts(
        tx,
        organisationId,
        page.map((r) => r.id),
      );
      const last = page.at(-1);
      return {
        items: page.flatMap((r) => (loaded.has(r.id) ? [loaded.get(r.id)!] : [])),
        nextCursor: rows.length > q.limit && last ? encodeCursor(last.k, last.id) : null,
      };
    });
  });

  app.get('/api/v1/contacts/:id', async (request): Promise<ApiContact> => {
    const { id } = parseInput(idParams, request.params);
    return inApiScope(app, request, 'contacts:read', async ({ tx, organisationId }) => {
      const contact = (await loadApiContacts(tx, organisationId, [id])).get(id);
      if (!contact) throw contactNotFound();
      return contact;
    });
  });

  app.post('/api/v1/contacts', async (request, reply): Promise<ApiContact> => {
    const input = parseInput(apiContactCreateSchema, request.body);
    if (input.subscriptions.some((s) => s.status === 'subscribed') && !input.consentAttested) {
      throw consentRequired();
    }
    const { contact, created } = await inApiScope(
      app,
      request,
      'contacts:write',
      async ({ tx, organisationId, ctx }) => {
        const attributes = await attributesByKey(tx, organisationId, input.fields);
        if (input.upsert) {
          // Two upserts of the same new address take turns, so the second
          // updates what the first created instead of answering 409 (AUD-245).
          await tx.execute(sql`
            select pg_advisory_xact_lock(
              hashtextextended(${`contact-email:${organisationId}:${input.email}`}, 0))`);
          const [existing] = (
            await tx.execute<{ id: string }>(sql`
              select id from contacts
              where organisation_id = ${organisationId} and email = ${input.email}
              for update`)
          ).rows;
          if (existing) {
            await updateContact(
              tx,
              ctx,
              existing.id,
              {
                ...(input.firstName !== undefined ? { firstName: input.firstName } : {}),
                ...(input.lastName !== undefined ? { lastName: input.lastName } : {}),
                ...(attributes ? { attributes } : {}),
              },
              'api',
            );
            if (input.tagIds.length > 0) {
              await changeContactTags(
                tx,
                ctx,
                existing.id,
                { add: input.tagIds, remove: [] },
                'api',
              );
            }
            await requireOwned(
              tx,
              organisationId,
              'audience',
              input.subscriptions.map((s) => s.audienceId),
              'subscriptions',
            );
            for (const s of input.subscriptions) {
              // Upserts never move someone backwards: an existing subscription stays.
              const [m] = (
                await tx.execute<{ status: string }>(sql`
                  select status from audience_memberships
                  where organisation_id = ${organisationId} and audience_id = ${s.audienceId}
                    and contact_id = ${existing.id}`)
              ).rows;
              if (m?.status === 'subscribed') continue;
              await setSubscription(tx, ctx, existing.id, s.audienceId, s.status, 'api');
            }
            const contact = (await loadApiContacts(tx, organisationId, [existing.id])).get(
              existing.id,
            )!;
            return { contact, created: false };
          }
        }
        const id = await createContact(
          tx,
          ctx,
          {
            email: input.email,
            firstName: input.firstName ?? null,
            lastName: input.lastName ?? null,
            attributes: attributes ?? {},
            tagIds: input.tagIds,
            subscriptions: input.subscriptions,
          },
          'api',
        );
        const contact = (await loadApiContacts(tx, organisationId, [id])).get(id)!;
        return { contact, created: true };
      },
    );
    reply.code(created ? 201 : 200);
    return contact;
  });

  app.patch('/api/v1/contacts/:id', async (request): Promise<ApiContact> => {
    const { id } = parseInput(idParams, request.params);
    const input = parseInput(apiContactUpdateSchema, request.body);
    return inApiScope(app, request, 'contacts:write', async ({ tx, organisationId, ctx }) => {
      const attributes = await attributesByKey(tx, organisationId, input.fields);
      await updateContact(
        tx,
        ctx,
        id,
        {
          ...(input.email !== undefined ? { email: input.email } : {}),
          ...(input.firstName !== undefined ? { firstName: input.firstName } : {}),
          ...(input.lastName !== undefined ? { lastName: input.lastName } : {}),
          ...(attributes ? { attributes } : {}),
        },
        'api',
      );
      return (await loadApiContacts(tx, organisationId, [id])).get(id)!;
    });
  });

  app.delete('/api/v1/contacts/:id', async (request, reply) => {
    const { id } = parseInput(idParams, request.params);
    await inApiScope(app, request, 'contacts:write', async ({ tx, ctx, keyId }) => {
      await deleteContact(tx, ctx, id, { metadata: { apiKeyId: keyId } });
    });
    return reply.code(204).send();
  });

  app.put('/api/v1/contacts/:id/subscriptions/:audienceId', async (request) => {
    const { id, audienceId } = parseInput(subscriptionParams, request.params);
    const input = parseInput(apiSubscriptionSchema, request.body);
    if (input.status === 'subscribed' && !input.consentAttested) throw consentRequired();
    return inApiScope(app, request, 'contacts:write', async ({ tx, organisationId, ctx }) => {
      await lockContact(tx, organisationId, id);
      await requireOwned(tx, organisationId, 'audience', [audienceId], 'audienceId');
      await setSubscription(tx, ctx, id, audienceId, input.status, 'api');
      return (await loadApiContacts(tx, organisationId, [id])).get(id)!;
    });
  });

  app.delete('/api/v1/contacts/:id/subscriptions/:audienceId', async (request, reply) => {
    const { id, audienceId } = parseInput(subscriptionParams, request.params);
    await inApiScope(app, request, 'contacts:write', async ({ tx, ctx }) => {
      await removeFromAudience(tx, ctx, id, audienceId, 'api');
    });
    return reply.code(204).send();
  });

  app.post('/api/v1/contacts/:id/tags', async (request) => {
    const { id } = parseInput(idParams, request.params);
    const input = parseInput(apiTagsChangeSchema, request.body);
    return inApiScope(app, request, 'contacts:write', async ({ tx, organisationId, ctx }) => {
      await changeContactTags(tx, ctx, id, { add: input.add, remove: input.remove }, 'api');
      return (await loadApiContacts(tx, organisationId, [id])).get(id)!;
    });
  });

  // ---- Lists ------------------------------------------------------------------

  app.get('/api/v1/audiences', async (request) => {
    parseInput(apiListQuerySchema, request.query);
    return inApiScope(app, request, 'contacts:read', async ({ tx, organisationId }) => ({
      items: (
        await tx.execute<{
          id: string;
          name: string;
          description: string | null;
          double_opt_in: boolean;
          subscribed: number;
          created_at: Date;
        }>(sql`
          select a.id, a.name, a.description, a.double_opt_in, a.created_at,
                 (select count(*)::int from audience_memberships m
                  where m.organisation_id = a.organisation_id and m.audience_id = a.id
                    and m.status = 'subscribed') as subscribed
          from audiences a where a.organisation_id = ${organisationId}
          order by a.name`)
      ).rows.map((r) => ({
        id: r.id,
        name: r.name,
        description: r.description,
        doubleOptIn: r.double_opt_in,
        subscribed: r.subscribed,
        createdAt: new Date(r.created_at).toISOString(),
      })),
      nextCursor: null,
    }));
  });

  app.get('/api/v1/tags', async (request) =>
    inApiScope(app, request, 'contacts:read', async ({ tx, organisationId }) => ({
      items: (
        await tx.execute<{ id: string; name: string }>(sql`
          select id, name from tags where organisation_id = ${organisationId} order by name`)
      ).rows,
      nextCursor: null,
    })),
  );

  app.get('/api/v1/custom-fields', async (request) =>
    inApiScope(app, request, 'contacts:read', async ({ tx, organisationId }) => ({
      items: (
        await tx.execute<{ key: string; label: string; type: string }>(sql`
          select key, label, type from custom_fields
          where organisation_id = ${organisationId} order by label`)
      ).rows,
      nextCursor: null,
    })),
  );
}
