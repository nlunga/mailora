import type { FastifyInstance } from 'fastify';
import { and, desc, eq, inArray, isNull, lt, ne, sql } from 'drizzle-orm';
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
  CONTACT_HISTORY_PAGE,
  type ContactDetail,
  type ContactEventPage,
  type ContactSummary,
  type Page,
  type SubscriptionStatus,
} from '@mailora/shared';
import {
  audienceMemberships,
  audiences,
  contactEvents,
  contacts,
  contactTags,
  customFields,
  users,
} from '../../db/schema/index.js';
import type { Transaction } from '../../db/client.js';
import { recordAudit } from '../../lib/audit.js';
import { emitWebhookEvents, eraseContactWebhookData } from '../webhooks/emit.js';
import { findPgError, parseInput } from '../../lib/errors.js';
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
  recordContactEvents,
  requireOwned,
  tagsFor,
  type EventContext,
} from './service.js';
import {
  changeContactTags,
  contactNotFound,
  createContact,
  deleteContact,
  lockContact,
  removeFromAudience,
  setSubscription,
  updateContact,
} from './operations.js';

const idParams = z.object({ id: z.uuid() });
const subscriptionParams = z.object({ id: z.uuid(), audienceId: z.uuid() });
/** Without `before`, the newest page (as in the detail). */
const historyQuery = z.object({ before: z.coerce.number().int().positive().optional() });

/** A page of a contact's history, newest first, older than `before` when given. */
async function contactHistory(
  tx: Transaction,
  organisationId: string,
  contactId: string,
  before: number | null,
): Promise<ContactEventPage> {
  const rows = await tx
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
      and(
        eq(contactEvents.organisationId, organisationId),
        eq(contactEvents.contactId, contactId),
        ...(before === null ? [] : [lt(contactEvents.id, before)]),
      ),
    )
    .orderBy(desc(contactEvents.id))
    .limit(CONTACT_HISTORY_PAGE + 1);
  const page = rows.slice(0, CONTACT_HISTORY_PAGE);
  return {
    events: page.map((e) => ({
      ...e,
      audienceName:
        e.audienceName ??
        (typeof e.metadata.audienceName === 'string' ? e.metadata.audienceName : null),
      createdAt: e.createdAt.toISOString(),
    })),
    next: rows.length > CONTACT_HISTORY_PAGE ? page[page.length - 1]!.id : null,
  };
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
        const history = await contactHistory(tx, organisationId, id, null);
        return {
          id: c.id,
          email: c.email,
          firstName: c.firstName,
          lastName: c.lastName,
          emailStatus: c.emailStatus,
          emailStatusChangedAt: c.emailStatusChangedAt?.toISOString() ?? null,
          softBounces: c.softBounces,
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
          events: history.events,
          eventsNext: history.next,
        };
      },
    );
  });

  /** Older history, a page at a time (AUD-055). */
  app.get('/api/contacts/:id/events', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const { before } = parseInput(historyQuery, request.query);
    return inActiveOrganisation(
      app.db,
      auth,
      'contacts:read',
      async ({ tx, organisationId }): Promise<ContactEventPage> => {
        const [c] = await tx
          .select({ id: contacts.id })
          .from(contacts)
          .where(and(eq(contacts.id, id), eq(contacts.organisationId, organisationId)))
          .limit(1);
        if (!c) throw contactNotFound();
        return contactHistory(tx, organisationId, id, before ?? null);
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
        const contactId = await createContact(
          tx,
          eventContext(organisationId, auth.user.id, meta.ipAddress),
          input,
          'manual',
        );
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
      await updateContact(
        tx,
        eventContext(organisationId, auth.user.id, meta.ipAddress),
        id,
        input,
        'manual',
      );
    });
    return { status: 'updated' };
  });

  app.delete('/api/contacts/:id', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    await inActiveOrganisation(app.db, auth, 'contacts:write', async ({ tx, organisationId }) => {
      await deleteContact(
        tx,
        eventContext(organisationId, auth.user.id, clientMeta(request).ipAddress),
        id,
      );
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
      await removeFromAudience(
        tx,
        eventContext(organisationId, auth.user.id, meta.ipAddress),
        id,
        audienceId,
        'manual',
      );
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
      await changeContactTags(
        tx,
        eventContext(organisationId, auth.user.id, meta.ipAddress),
        id,
        { set: tagIds },
        'manual',
      );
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
        .set({
          emailStatus: 'active',
          emailStatusChangedAt: new Date(),
          // A fresh start: earlier soft bounces no longer count (ADR-0030).
          softBounces: 0,
          updatedAt: new Date(),
        })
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
              const deleted = await tx
                .delete(contacts)
                .where(
                  and(eq(contacts.organisationId, organisationId), inArray(contacts.id, owned)),
                )
                .returning({ id: contacts.id, email: contacts.email });
              affected = deleted.map((r) => r.id);
              await eraseContactWebhookData(tx, organisationId, affected);
              // Connected systems hear about bulk erasure too (AUD-243).
              await emitWebhookEvents(
                tx,
                organisationId,
                deleted.map((c) => ({
                  type: 'contact.deleted' as const,
                  data: { contact: { id: c.id, email: c.email } },
                })),
              );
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
