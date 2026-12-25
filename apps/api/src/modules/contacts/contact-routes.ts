import type { FastifyInstance } from 'fastify';
import { and, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  bulkContactActionSchema,
  contactCreateSchema,
  contactListQuerySchema,
  contactTagsSchema,
  contactUpdateSchema,
  effectiveState,
  subscriptionUpdateSchema,
  suppressSchema,
  type ContactDetail,
  type ContactSummary,
  type Page,
  type SubscriptionStatus,
} from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import {
  audienceMemberships,
  audiences,
  contactEvents,
  contacts,
  contactTags,
  customFields,
  tags,
  users,
} from '../../db/schema/index.js';
import { recordAudit } from '../../lib/audit.js';
import {
  AppError,
  findPgError,
  isUniqueViolation,
  notFound,
  parseInput,
} from '../../lib/errors.js';
import { clientMeta, requireAuth, userRateLimitKey } from '../../lib/http.js';
import { inActiveOrganisation } from '../../lib/organisation-scope.js';
import {
  TIMESTAMPTZ_TEXT,
  decodeCursor,
  encodeCursor,
  invalidCursor,
} from '../../lib/pagination.js';
import { contactFilterConditions } from './filters.js';
import {
  savedDefinition,
  segmentTimeoutError,
  segmentWhere,
  setSegmentTimeout,
} from '../segments/service.js';
import {
  addressOnSuppressionList,
  consentRequired,
  isOnSuppressionList,
  preserveSuppressions,
  unsubscribeRecordKept,
  mergeAttributes,
  recordContactEvents,
  requireOwned,
  resubscribeRefused,
  tagsFor,
  type EventContext,
} from './service.js';

const idParams = z.object({ id: z.uuid() });
const subscriptionParams = z.object({ id: z.uuid(), audienceId: z.uuid() });
const contactNotFound = () => notFound('Contact not found.');

function duplicateContact(err: unknown): never {
  if (isUniqueViolation(err, 'contacts_org_email_key')) {
    throw new AppError(409, 'CONTACT_EXISTS', 'A contact with this email already exists.', {
      email: ['A contact with this email already exists'],
    });
  }
  throw err;
}

/** The contact row, locked for this transaction, or 404. */
async function lockContact(tx: Transaction, organisationId: string, id: string) {
  const [row] = await tx
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, id), eq(contacts.organisationId, organisationId)))
    .limit(1)
    .for('update');
  if (!row) throw contactNotFound();
  return row;
}

/** The fields a change touched, as automation triggers name them (ADR-0013). */
export function triggerFields(
  current: {
    firstName: string | null;
    lastName: string | null;
    attributes: Record<string, unknown>;
  },
  changes: {
    firstName?: string | null;
    lastName?: string | null;
    attributes?: Record<string, unknown>;
  },
): string[] {
  const fields: string[] = [];
  if (changes.firstName !== undefined && changes.firstName !== current.firstName) {
    fields.push('first_name');
  }
  if (changes.lastName !== undefined && changes.lastName !== current.lastName) {
    fields.push('last_name');
  }
  if (changes.attributes) {
    const ids = new Set([...Object.keys(current.attributes), ...Object.keys(changes.attributes)]);
    for (const id of ids) {
      if (JSON.stringify(current.attributes[id]) !== JSON.stringify(changes.attributes[id])) {
        fields.push(id);
      }
    }
  }
  return fields;
}

/**
 * Set a contact's status in an audience, enforcing the consent rules, and
 * record the change. Returns false when nothing changed.
 */
async function setSubscription(
  tx: Transaction,
  ctx: EventContext,
  contactId: string,
  audienceId: string,
  status: SubscriptionStatus,
  source: 'manual',
): Promise<boolean> {
  const [current] = await tx
    .select({
      status: audienceMemberships.status,
      unsubscribedAt: audienceMemberships.unsubscribedAt,
    })
    .from(audienceMemberships)
    .where(
      and(
        eq(audienceMemberships.organisationId, ctx.organisationId),
        eq(audienceMemberships.audienceId, audienceId),
        eq(audienceMemberships.contactId, contactId),
      ),
    )
    .for('update');
  if (current?.status === status) return false;
  // Once someone has unsubscribed from an audience, no team action can make
  // them subscribed there again, including via pending (AUD-045). Only the
  // person's own confirmation (forms, later slices) may.
  if (status === 'subscribed' && current?.unsubscribedAt) throw resubscribeRefused();

  const now = new Date();
  const stamps = {
    status,
    source,
    statusChangedAt: now,
    ...(status === 'subscribed' ? { subscribedAt: now } : {}),
    ...(status === 'unsubscribed' ? { unsubscribedAt: now } : {}),
  };
  await tx
    .insert(audienceMemberships)
    .values({ organisationId: ctx.organisationId, audienceId, contactId, ...stamps })
    .onConflictDoUpdate({
      target: [audienceMemberships.audienceId, audienceMemberships.contactId],
      set: stamps,
    });
  await recordContactEvents(tx, ctx, [
    {
      contactId,
      kind: status,
      audienceId,
      source,
      metadata: {
        ...(current ? { from: current.status } : {}),
        // Manual subscribes require the team member to confirm they have consent.
        ...(status === 'subscribed' ? { consent: 'attested_by_team_member' } : {}),
      },
    },
  ]);
  return true;
}

export async function contactRoutes(app: FastifyInstance): Promise<void> {
  const eventContext = (
    organisationId: string,
    userId: string,
    ip: string | null,
  ): EventContext => ({
    organisationId,
    actorUserId: userId,
    ipAddress: ip,
  });

  // ---- List -----------------------------------------------------------------

  app.get(
    '/api/contacts',
    {
      config: {
        rateLimit: {
          // Segment filters evaluate a query over every contact: limit those
          // pages like the segment preview; plain list pages are unlimited.
          max: 60,
          timeWindow: '1 minute',
          keyGenerator: userRateLimitKey,
          allowList: (request) => !(request.query as { segmentId?: unknown }).segmentId,
        },
      },
    },
    async (request) => {
      const auth = await requireAuth(request);
      const query = parseInput(contactListQuerySchema, request.query);
      const page = await inActiveOrganisation(
        app.db,
        auth,
        'contacts:read',
        async ({ tx, organisationId }): Promise<Page<ContactSummary>> => {
          if (query.audienceId)
            await requireOwned(tx, organisationId, 'audience', [query.audienceId], 'audienceId');
          const where = contactFilterConditions(organisationId, query);
          if (query.segmentId) {
            const definition = await savedDefinition(tx, organisationId, query.segmentId);
            where.push(await segmentWhere(tx, organisationId, definition));
            await setSegmentTimeout(tx);
          }
          if (query.cursor) {
            const { key, id } = decodeCursor(query.cursor, TIMESTAMPTZ_TEXT);
            where.push(
              sql`(${contacts.createdAt}, ${contacts.id}) < (${key}::timestamptz, ${id}::uuid)`,
            );
          }

          const rows = await tx
            .select({
              id: contacts.id,
              email: contacts.email,
              firstName: contacts.firstName,
              lastName: contacts.lastName,
              emailStatus: contacts.emailStatus,
              createdAt: contacts.createdAt,
              sortKey: sql<string>`${contacts.createdAt}::text`,
            })
            .from(contacts)
            .where(and(...where))
            .orderBy(desc(contacts.createdAt), desc(contacts.id))
            .limit(query.limit + 1)
            .catch((err: unknown) => {
              // A well-formed but impossible date (e.g. 31 February) in a tampered cursor.
              const code = findPgError(err)?.code;
              if (code === '22007' || code === '22008') throw invalidCursor();
              throw segmentTimeoutError(err) ?? err;
            });

          const pageRows = rows.slice(0, query.limit);
          const ids = pageRows.map((r) => r.id);
          const tagMap = await tagsFor(tx, organisationId, ids);
          const statusMap = new Map<string, SubscriptionStatus>();
          if (query.audienceId && ids.length > 0) {
            const memberships = await tx
              .select({
                contactId: audienceMemberships.contactId,
                status: audienceMemberships.status,
              })
              .from(audienceMemberships)
              .where(
                and(
                  eq(audienceMemberships.organisationId, organisationId),
                  eq(audienceMemberships.audienceId, query.audienceId),
                  inArray(audienceMemberships.contactId, ids),
                ),
              );
            for (const m of memberships) statusMap.set(m.contactId, m.status);
          }
          const last = pageRows[pageRows.length - 1];
          return {
            items: pageRows.map((r) => {
              const membership = statusMap.get(r.id);
              return {
                id: r.id,
                email: r.email,
                firstName: r.firstName,
                lastName: r.lastName,
                emailStatus: r.emailStatus,
                createdAt: r.createdAt.toISOString(),
                tags: tagMap.get(r.id) ?? [],
                ...(membership ? { audienceState: effectiveState(r.emailStatus, membership) } : {}),
              };
            }),
            nextCursor:
              rows.length > query.limit && last ? encodeCursor(last.sortKey, last.id) : null,
          };
        },
      );
      return page;
    },
  );

  // ---- Detail ---------------------------------------------------------------

  app.get('/api/contacts/:id', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    return inActiveOrganisation(
      app.db,
      auth,
      'contacts:read',
      async ({ tx, organisationId }): Promise<ContactDetail> => {
        const [c] = await tx
          .select()
          .from(contacts)
          .where(and(eq(contacts.id, id), eq(contacts.organisationId, organisationId)))
          .limit(1);
        if (!c) throw contactNotFound();
        const tagMap = await tagsFor(tx, organisationId, [id]);
        const liveFields = new Set(
          (
            await tx
              .select({ id: customFields.id })
              .from(customFields)
              .where(eq(customFields.organisationId, organisationId))
          ).map((f) => f.id),
        );
        const subscriptions = await tx
          .select({
            audienceId: audienceMemberships.audienceId,
            audienceName: audiences.name,
            status: audienceMemberships.status,
            source: audienceMemberships.source,
            statusChangedAt: audienceMemberships.statusChangedAt,
            subscribedAt: audienceMemberships.subscribedAt,
            unsubscribedAt: audienceMemberships.unsubscribedAt,
          })
          .from(audienceMemberships)
          .innerJoin(
            audiences,
            and(
              eq(audiences.organisationId, audienceMemberships.organisationId),
              eq(audiences.id, audienceMemberships.audienceId),
            ),
          )
          .where(
            and(
              eq(audienceMemberships.organisationId, organisationId),
              eq(audienceMemberships.contactId, id),
            ),
          )
          .orderBy(sql`lower(${audiences.name})`);
        const events = await tx
          .select({
            id: contactEvents.id,
            kind: contactEvents.kind,
            audienceName: audiences.name,
            source: contactEvents.source,
            actorName: users.name,
            metadata: contactEvents.metadata,
            createdAt: contactEvents.createdAt,
          })
          .from(contactEvents)
          .leftJoin(audiences, eq(audiences.id, contactEvents.audienceId))
          .leftJoin(users, eq(users.id, contactEvents.actorUserId))
          .where(
            and(eq(contactEvents.organisationId, organisationId), eq(contactEvents.contactId, id)),
          )
          .orderBy(desc(contactEvents.id))
          .limit(100);
        return {
          id: c.id,
          email: c.email,
          firstName: c.firstName,
          lastName: c.lastName,
          emailStatus: c.emailStatus,
          emailStatusChangedAt: c.emailStatusChangedAt?.toISOString() ?? null,
          createdAt: c.createdAt.toISOString(),
          updatedAt: c.updatedAt.toISOString(),
          // Values of deleted fields stay in storage but are never shown.
          attributes: Object.fromEntries(
            Object.entries(c.attributes).filter(([fieldId]) => liveFields.has(fieldId)),
          ),
          tags: tagMap.get(id) ?? [],
          subscriptions: subscriptions.map((s) => ({
            ...s,
            state: effectiveState(c.emailStatus, s.status),
            statusChangedAt: s.statusChangedAt.toISOString(),
            subscribedAt: s.subscribedAt?.toISOString() ?? null,
            unsubscribedAt: s.unsubscribedAt?.toISOString() ?? null,
          })),
          events: events.map((e) => ({
            ...e,
            audienceName:
              e.audienceName ??
              (typeof e.metadata.audienceName === 'string' ? e.metadata.audienceName : null),
            createdAt: e.createdAt.toISOString(),
          })),
        };
      },
    );
  });

  // ---- Create / update / delete ---------------------------------------------

  app.post('/api/contacts', async (request, reply) => {
    const auth = await requireAuth(request);
    const input = parseInput(contactCreateSchema, request.body);
    if (input.subscriptions.some((s) => s.status === 'subscribed') && !input.consentAttested) {
      throw consentRequired();
    }
    const meta = clientMeta(request);
    const id = await inActiveOrganisation(
      app.db,
      auth,
      'contacts:write',
      async ({ tx, organisationId }) => {
        const ctx = eventContext(organisationId, auth.user.id, meta.ipAddress);
        await requireOwned(
          tx,
          organisationId,
          'audience',
          input.subscriptions.map((s) => s.audienceId),
          'subscriptions',
        );
        await requireOwned(tx, organisationId, 'tag', input.tagIds, 'tagIds');
        const attributes = await mergeAttributes(tx, organisationId, {}, input.attributes);
        // An address that unsubscribed, bounced or was suppressed before it was
        // deleted comes back suppressed (AUD-046).
        const listed = await isOnSuppressionList(tx, organisationId, input.email);
        const [row] = await tx
          .transaction((sp) =>
            sp
              .insert(contacts)
              .values({
                organisationId,
                email: input.email,
                firstName: input.firstName,
                lastName: input.lastName,
                attributes,
                ...(listed
                  ? { emailStatus: 'suppressed' as const, emailStatusChangedAt: new Date() }
                  : {}),
              })
              .returning({ id: contacts.id }),
          )
          .catch(duplicateContact);
        const contactId = row!.id;
        await recordContactEvents(tx, ctx, [
          { contactId, kind: 'created', source: 'manual' },
          ...(listed
            ? [
                {
                  contactId,
                  kind: 'suppressed' as const,
                  source: 'system' as const,
                  metadata: { reason: 'On your suppression list' },
                },
              ]
            : []),
        ]);
        if (input.tagIds.length > 0) {
          await tx
            .insert(contactTags)
            .values(input.tagIds.map((tagId) => ({ organisationId, contactId, tagId })));
        }
        const seen = new Set<string>();
        for (const s of input.subscriptions) {
          if (seen.has(s.audienceId)) continue;
          seen.add(s.audienceId);
          await setSubscription(tx, ctx, contactId, s.audienceId, s.status, 'manual');
        }
        return contactId;
      },
    );
    reply.code(201);
    return { id };
  });

  app.patch('/api/contacts/:id', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const input = parseInput(contactUpdateSchema, request.body);
    const meta = clientMeta(request);
    await inActiveOrganisation(app.db, auth, 'contacts:write', async ({ tx, organisationId }) => {
      const current = await lockContact(tx, organisationId, id);
      const changes: Partial<typeof contacts.$inferInsert> = {};
      const changed: string[] = [];
      if (input.email !== undefined && input.email !== current.email) {
        changes.email = input.email;
        changed.push('email');
      }
      if (input.firstName !== undefined && input.firstName !== current.firstName) {
        changes.firstName = input.firstName;
        changed.push('firstName');
      }
      if (input.lastName !== undefined && input.lastName !== current.lastName) {
        changes.lastName = input.lastName;
        changed.push('lastName');
      }
      if (input.attributes) {
        const merged = await mergeAttributes(
          tx,
          organisationId,
          current.attributes,
          input.attributes,
        );
        if (JSON.stringify(merged) !== JSON.stringify(current.attributes)) {
          changes.attributes = merged;
          changed.push('attributes');
        }
      }
      if (changed.length === 0) return;
      const nowListed =
        changes.email !== undefined &&
        current.emailStatus === 'active' &&
        (await isOnSuppressionList(tx, organisationId, changes.email));
      if (nowListed) {
        changes.emailStatus = 'suppressed';
        changes.emailStatusChangedAt = new Date();
      }
      await tx
        .transaction((sp) =>
          sp
            .update(contacts)
            .set({ ...changes, updatedAt: new Date() })
            .where(and(eq(contacts.id, id), eq(contacts.organisationId, organisationId))),
        )
        .catch(duplicateContact);
      // History records which fields changed, not their values.
      await recordContactEvents(tx, eventContext(organisationId, auth.user.id, meta.ipAddress), [
        {
          contactId: id,
          kind: 'updated',
          source: 'manual',
          metadata: { fields: changed },
          trigger: { fields: triggerFields(current, changes) },
        },
        ...(nowListed
          ? [
              {
                contactId: id,
                kind: 'suppressed' as const,
                source: 'system' as const,
                metadata: { reason: 'On your suppression list' },
              },
            ]
          : []),
      ]);
    });
    return { status: 'updated' };
  });

  app.delete('/api/contacts/:id', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    await inActiveOrganisation(app.db, auth, 'contacts:write', async ({ tx, organisationId }) => {
      // Erasure: memberships, tags and history go with the contact, but an
      // unsubscribe or suppression survives as a hashed suppression entry (AUD-046).
      await preserveSuppressions(tx, organisationId, [id]);
      const [row] = await tx
        .delete(contacts)
        .where(and(eq(contacts.id, id), eq(contacts.organisationId, organisationId)))
        .returning({ id: contacts.id });
      if (!row) throw contactNotFound();
      await recordAudit(tx, {
        organisationId,
        actorUserId: auth.user.id,
        action: 'contact.deleted',
        targetType: 'contact',
        targetId: id,
        ipAddress: clientMeta(request).ipAddress,
      });
    });
    reply.code(204);
    return reply.send();
  });

  // ---- Subscriptions, tags, suppression ------------------------------------

  app.put('/api/contacts/:id/subscriptions/:audienceId', async (request) => {
    const auth = await requireAuth(request);
    const { id, audienceId } = parseInput(subscriptionParams, request.params);
    const input = parseInput(subscriptionUpdateSchema, request.body);
    if (input.status === 'subscribed' && !input.consentAttested) throw consentRequired();
    const meta = clientMeta(request);
    await inActiveOrganisation(app.db, auth, 'contacts:write', async ({ tx, organisationId }) => {
      await lockContact(tx, organisationId, id);
      await requireOwned(tx, organisationId, 'audience', [audienceId], 'audienceId');
      await setSubscription(
        tx,
        eventContext(organisationId, auth.user.id, meta.ipAddress),
        id,
        audienceId,
        input.status,
        'manual',
      );
    });
    return { status: 'updated' };
  });

  app.delete('/api/contacts/:id/subscriptions/:audienceId', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id, audienceId } = parseInput(subscriptionParams, request.params);
    const meta = clientMeta(request);
    await inActiveOrganisation(app.db, auth, 'contacts:write', async ({ tx, organisationId }) => {
      await lockContact(tx, organisationId, id);
      const [existing] = await tx
        .select({ unsubscribedAt: audienceMemberships.unsubscribedAt })
        .from(audienceMemberships)
        .where(
          and(
            eq(audienceMemberships.organisationId, organisationId),
            eq(audienceMemberships.audienceId, audienceId),
            eq(audienceMemberships.contactId, id),
          ),
        )
        .for('update');
      if (!existing) throw notFound('This contact is not in that audience.');
      // The unsubscribe record is what keeps them from being emailed again (AUD-045).
      if (existing.unsubscribedAt) throw unsubscribeRecordKept();
      const [row] = await tx
        .delete(audienceMemberships)
        .where(
          and(
            eq(audienceMemberships.organisationId, organisationId),
            eq(audienceMemberships.audienceId, audienceId),
            eq(audienceMemberships.contactId, id),
          ),
        )
        .returning({ status: audienceMemberships.status });
      if (!row) throw notFound('This contact is not in that audience.');
      await recordContactEvents(tx, eventContext(organisationId, auth.user.id, meta.ipAddress), [
        {
          contactId: id,
          kind: 'removed_from_audience',
          audienceId,
          source: 'manual',
          metadata: { from: row.status },
        },
      ]);
    });
    reply.code(204);
    return reply.send();
  });

  app.put('/api/contacts/:id/tags', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const { tagIds } = parseInput(contactTagsSchema, request.body);
    const meta = clientMeta(request);
    await inActiveOrganisation(app.db, auth, 'contacts:write', async ({ tx, organisationId }) => {
      await lockContact(tx, organisationId, id);
      const names = await requireOwned(tx, organisationId, 'tag', tagIds, 'tagIds');
      const current = await tx
        .select({ tagId: contactTags.tagId, name: tags.name })
        .from(contactTags)
        .innerJoin(
          tags,
          and(eq(tags.organisationId, contactTags.organisationId), eq(tags.id, contactTags.tagId)),
        )
        .where(and(eq(contactTags.organisationId, organisationId), eq(contactTags.contactId, id)));
      const currentIds = new Set(current.map((c) => c.tagId));
      const added = tagIds.filter((t) => !currentIds.has(t));
      const removed = current.filter((c) => !tagIds.includes(c.tagId));
      if (added.length === 0 && removed.length === 0) return;
      if (removed.length > 0) {
        await tx.delete(contactTags).where(
          and(
            eq(contactTags.organisationId, organisationId),
            eq(contactTags.contactId, id),
            inArray(
              contactTags.tagId,
              removed.map((r) => r.tagId),
            ),
          ),
        );
      }
      if (added.length > 0) {
        await tx
          .insert(contactTags)
          .values(added.map((tagId) => ({ organisationId, contactId: id, tagId })));
      }
      await recordContactEvents(tx, eventContext(organisationId, auth.user.id, meta.ipAddress), [
        {
          contactId: id,
          kind: 'tags_changed',
          source: 'manual',
          metadata: { added: added.map((t) => names.get(t)), removed: removed.map((r) => r.name) },
          trigger: { tagIdsAdded: added },
        },
      ]);
    });
    return { status: 'updated' };
  });

  app.post('/api/contacts/:id/suppress', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const { reason } = parseInput(suppressSchema, request.body);
    const meta = clientMeta(request);
    await inActiveOrganisation(app.db, auth, 'contacts:write', async ({ tx, organisationId }) => {
      const current = await lockContact(tx, organisationId, id);
      if (current.emailStatus === 'suppressed') return;
      await tx
        .update(contacts)
        .set({ emailStatus: 'suppressed', emailStatusChangedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(contacts.id, id), eq(contacts.organisationId, organisationId)));
      await recordContactEvents(tx, eventContext(organisationId, auth.user.id, meta.ipAddress), [
        { contactId: id, kind: 'suppressed', source: 'manual', metadata: reason ? { reason } : {} },
      ]);
    });
    return { status: 'suppressed' };
  });

  app.post('/api/contacts/:id/unsuppress', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const meta = clientMeta(request);
    await inActiveOrganisation(app.db, auth, 'contacts:write', async ({ tx, organisationId }) => {
      const current = await lockContact(tx, organisationId, id);
      if (current.emailStatus === 'active') return;
      // A team member may undo their own suppression, but not one that came
      // from the organisation's suppression list (AUD-046).
      if (await isOnSuppressionList(tx, organisationId, current.email)) {
        throw addressOnSuppressionList();
      }
      await tx
        .update(contacts)
        .set({ emailStatus: 'active', emailStatusChangedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(contacts.id, id), eq(contacts.organisationId, organisationId)));
      await recordContactEvents(tx, eventContext(organisationId, auth.user.id, meta.ipAddress), [
        {
          contactId: id,
          kind: 'unsuppressed',
          source: 'manual',
          metadata: { from: current.emailStatus },
        },
      ]);
    });
    return { status: 'active' };
  });

  // ---- Bulk -----------------------------------------------------------------

  app.post(
    '/api/contacts/bulk',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: userRateLimitKey } } },
    async (request) => {
      const auth = await requireAuth(request);
      const input = parseInput(bulkContactActionSchema, request.body);
      const meta = clientMeta(request);
      return inActiveOrganisation(
        app.db,
        auth,
        'contacts:write',
        async ({ tx, organisationId }) => {
          const ctx = eventContext(organisationId, auth.user.id, meta.ipAddress);
          // Only this organisation's contacts; unknown ids are counted as skipped.
          const owned = (
            await tx
              .select({ id: contacts.id })
              .from(contacts)
              .where(
                and(
                  eq(contacts.organisationId, organisationId),
                  inArray(contacts.id, input.contactIds),
                ),
              )
              // A fixed lock order so overlapping bulk requests cannot deadlock (AUD-051).
              .orderBy(contacts.id)
              .for('update')
          ).map((r) => r.id);
          let affected: string[] = [];

          switch (input.action) {
            case 'add_tag':
            case 'remove_tag': {
              const names = await requireOwned(tx, organisationId, 'tag', [input.tagId], 'tagId');
              const tagName = names.get(input.tagId);
              if (owned.length === 0) break;
              if (input.action === 'add_tag') {
                affected = (
                  await tx
                    .insert(contactTags)
                    .values(
                      owned.map((contactId) => ({ organisationId, contactId, tagId: input.tagId })),
                    )
                    .onConflictDoNothing()
                    .returning({ id: contactTags.contactId })
                ).map((r) => r.id);
              } else {
                affected = (
                  await tx
                    .delete(contactTags)
                    .where(
                      and(
                        eq(contactTags.organisationId, organisationId),
                        eq(contactTags.tagId, input.tagId),
                        inArray(contactTags.contactId, owned),
                      ),
                    )
                    .returning({ id: contactTags.contactId })
                ).map((r) => r.id);
              }
              const key = input.action === 'add_tag' ? 'added' : 'removed';
              await recordContactEvents(
                tx,
                ctx,
                affected.map((contactId) => ({
                  contactId,
                  kind: 'tags_changed',
                  source: 'manual',
                  metadata: { [key]: [tagName] },
                  ...(input.action === 'add_tag'
                    ? { trigger: { tagIdsAdded: [input.tagId] } }
                    : {}),
                })),
              );
              break;
            }
            case 'subscribe': {
              await requireOwned(tx, organisationId, 'audience', [input.audienceId], 'audienceId');
              if (owned.length === 0) break;
              const now = new Date();
              // New members, or pending ones, become subscribed. Contacts who
              // unsubscribed are never re-subscribed by a bulk action.
              affected = (
                await tx
                  .insert(audienceMemberships)
                  .values(
                    owned.map((contactId) => ({
                      organisationId,
                      audienceId: input.audienceId,
                      contactId,
                      status: 'subscribed' as const,
                      source: 'manual' as const,
                      statusChangedAt: now,
                      subscribedAt: now,
                    })),
                  )
                  .onConflictDoUpdate({
                    target: [audienceMemberships.audienceId, audienceMemberships.contactId],
                    set: {
                      status: 'subscribed',
                      source: 'manual',
                      statusChangedAt: now,
                      subscribedAt: now,
                    },
                    // Never people who unsubscribed, even if later made pending (AUD-045).
                    setWhere: and(
                      eq(audienceMemberships.status, 'pending'),
                      isNull(audienceMemberships.unsubscribedAt),
                    ),
                  })
                  .returning({ id: audienceMemberships.contactId })
              ).map((r) => r.id);
              await recordContactEvents(
                tx,
                ctx,
                affected.map((contactId) => ({
                  contactId,
                  kind: 'subscribed',
                  audienceId: input.audienceId,
                  source: 'manual',
                  metadata: { consent: 'attested_by_team_member', bulk: true },
                })),
              );
              break;
            }
            case 'unsubscribe': {
              await requireOwned(tx, organisationId, 'audience', [input.audienceId], 'audienceId');
              if (owned.length === 0) break;
              const now = new Date();
              affected = (
                await tx
                  .update(audienceMemberships)
                  .set({
                    status: 'unsubscribed',
                    source: 'manual',
                    statusChangedAt: now,
                    unsubscribedAt: now,
                  })
                  .where(
                    and(
                      eq(audienceMemberships.organisationId, organisationId),
                      eq(audienceMemberships.audienceId, input.audienceId),
                      inArray(audienceMemberships.contactId, owned),
                      ne(audienceMemberships.status, 'unsubscribed'),
                    ),
                  )
                  .returning({ id: audienceMemberships.contactId })
              ).map((r) => r.id);
              await recordContactEvents(
                tx,
                ctx,
                affected.map((contactId) => ({
                  contactId,
                  kind: 'unsubscribed',
                  audienceId: input.audienceId,
                  source: 'manual',
                })),
              );
              break;
            }
            case 'remove_from_audience': {
              await requireOwned(tx, organisationId, 'audience', [input.audienceId], 'audienceId');
              if (owned.length === 0) break;
              const removed = await tx
                .delete(audienceMemberships)
                .where(
                  and(
                    eq(audienceMemberships.organisationId, organisationId),
                    eq(audienceMemberships.audienceId, input.audienceId),
                    inArray(audienceMemberships.contactId, owned),
                    // Unsubscribe records stay (AUD-045); those contacts count as skipped.
                    isNull(audienceMemberships.unsubscribedAt),
                  ),
                )
                .returning({
                  id: audienceMemberships.contactId,
                  status: audienceMemberships.status,
                });
              affected = removed.map((r) => r.id);
              await recordContactEvents(
                tx,
                ctx,
                removed.map((r) => ({
                  contactId: r.id,
                  kind: 'removed_from_audience',
                  audienceId: input.audienceId,
                  source: 'manual',
                  metadata: { from: r.status },
                })),
              );
              break;
            }
            case 'suppress': {
              if (owned.length === 0) break;
              const now = new Date();
              affected = (
                await tx
                  .update(contacts)
                  .set({ emailStatus: 'suppressed', emailStatusChangedAt: now, updatedAt: now })
                  .where(
                    and(
                      eq(contacts.organisationId, organisationId),
                      inArray(contacts.id, owned),
                      ne(contacts.emailStatus, 'suppressed'),
                    ),
                  )
                  .returning({ id: contacts.id })
              ).map((r) => r.id);
              await recordContactEvents(
                tx,
                ctx,
                affected.map((contactId) => ({ contactId, kind: 'suppressed', source: 'manual' })),
              );
              break;
            }
            case 'delete': {
              if (owned.length === 0) break;
              await preserveSuppressions(tx, organisationId, owned);
              affected = (
                await tx
                  .delete(contacts)
                  .where(
                    and(eq(contacts.organisationId, organisationId), inArray(contacts.id, owned)),
                  )
                  .returning({ id: contacts.id })
              ).map((r) => r.id);
              await recordAudit(tx, {
                organisationId,
                actorUserId: auth.user.id,
                action: 'contact.bulk_deleted',
                targetType: 'contact',
                metadata: { count: affected.length },
                ipAddress: meta.ipAddress,
              });
              break;
            }
          }
          return { affected: affected.length, skipped: input.contactIds.length - affected.length };
        },
      );
    },
  );
}
