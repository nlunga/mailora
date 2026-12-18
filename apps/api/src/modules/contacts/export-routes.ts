import { Readable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { contactListQuerySchema, csvLine, type SubscriptionStatus } from '@mailora/shared';
import {
  audienceMemberships,
  contacts,
  contactTags,
  customFields,
  tags,
} from '../../db/schema/index.js';
import { recordAudit } from '../../lib/audit.js';
import { parseInput } from '../../lib/errors.js';
import { clientMeta, requireAuth, userRateLimitKey } from '../../lib/http.js';
import { inActiveOrganisation } from '../../lib/organisation-scope.js';
import { contactFilterConditions } from './filters.js';
import { requireOwned } from './service.js';
import {
  savedDefinition,
  segmentTimeoutError,
  segmentWhere,
  setSegmentTimeout,
} from '../segments/service.js';

const exportQuerySchema = contactListQuerySchema.pick({
  search: true,
  audienceId: true,
  tagId: true,
  segmentId: true,
  state: true,
});

/** Contacts read per transaction while streaming an export. */
export const EXPORT_PAGE_SIZE = 1_000;

/**
 * Stream contacts matching the list filters as CSV. Pages are read with a
 * keyset cursor, each in its own short transaction that re-checks the
 * caller's permission, so memory stays flat however large the list. The file
 * is not a point-in-time snapshot: contacts changed mid-export may appear in
 * their old or new form.
 */
export async function exportRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/api/contacts/export.csv',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: userRateLimitKey } } },
    async (request, reply) => {
      const auth = await requireAuth(request);
      const query = parseInput(exportQuerySchema, request.query);
      const ip = clientMeta(request).ipAddress;
      let first = true;

      const page = (cursor: { createdAt: string; id: string } | null) =>
        inActiveOrganisation(app.db, auth, 'contacts:export', async ({ tx, organisationId }) => {
          const fields = await tx
            .select({ id: customFields.id, key: customFields.key })
            .from(customFields)
            .where(eq(customFields.organisationId, organisationId))
            .orderBy(asc(customFields.createdAt), asc(customFields.id));
          if (first) {
            if (query.audienceId) {
              await requireOwned(tx, organisationId, 'audience', [query.audienceId], 'audienceId');
            }
            // Record who exported which slice of the list, never the search text.
            await recordAudit(tx, {
              organisationId,
              actorUserId: auth.user.id,
              action: 'contacts.exported',
              metadata: {
                audienceId: query.audienceId ?? null,
                tagId: query.tagId ?? null,
                segmentId: query.segmentId ?? null,
                state: query.state ?? null,
                searched: Boolean(query.search),
              },
              ipAddress: ip,
            });
          }
          const where = contactFilterConditions(organisationId, query);
          if (query.segmentId) {
            // Re-evaluated per page: refuses to continue if the segment now
            // names something deleted, rather than widening mid-file.
            const definition = await savedDefinition(tx, organisationId, query.segmentId);
            where.push(await segmentWhere(tx, organisationId, definition));
            await setSegmentTimeout(tx);
          }
          if (cursor) {
            where.push(
              sql`(${contacts.createdAt}, ${contacts.id}) < (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)`,
            );
          }
          const rows = await tx
            .select({
              id: contacts.id,
              email: contacts.email,
              firstName: contacts.firstName,
              lastName: contacts.lastName,
              emailStatus: contacts.emailStatus,
              attributes: contacts.attributes,
              createdAt: contacts.createdAt,
              sortKey: sql<string>`${contacts.createdAt}::text`,
            })
            .from(contacts)
            .where(and(...where))
            .orderBy(desc(contacts.createdAt), desc(contacts.id))
            .limit(EXPORT_PAGE_SIZE)
            .catch((err: unknown) => {
              throw segmentTimeoutError(err) ?? err;
            });
          const ids = rows.map((r) => r.id);
          const tagNames = new Map<string, string[]>();
          const statuses = new Map<string, SubscriptionStatus>();
          if (ids.length > 0) {
            const tagRows = await tx
              .select({ contactId: contactTags.contactId, name: tags.name })
              .from(contactTags)
              .innerJoin(
                tags,
                and(
                  eq(tags.organisationId, contactTags.organisationId),
                  eq(tags.id, contactTags.tagId),
                ),
              )
              .where(
                and(
                  eq(contactTags.organisationId, organisationId),
                  inArray(contactTags.contactId, ids),
                ),
              )
              .orderBy(sql`lower(${tags.name})`);
            for (const t of tagRows)
              tagNames.set(t.contactId, [...(tagNames.get(t.contactId) ?? []), t.name]);
            if (query.audienceId) {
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
              for (const m of memberships) statuses.set(m.contactId, m.status);
            }
          }
          first = false;
          return { fields, rows, tagNames, statuses };
        });

      // The first page runs before any bytes are sent, so a refusal (403, a
      // foreign audience) is a normal JSON error rather than a broken download.
      const initial = await page(null);
      const fields = initial.fields;
      const header = [
        'email',
        'first_name',
        'last_name',
        'email_status',
        ...(query.audienceId ? ['audience_status'] : []),
        'tags',
        'created_at',
        ...fields.map((f) => f.key),
      ];
      const toLine = (p: typeof initial, r: (typeof initial.rows)[number]) =>
        csvLine([
          r.email,
          r.firstName,
          r.lastName,
          r.emailStatus,
          ...(query.audienceId ? [p.statuses.get(r.id) ?? ''] : []),
          (p.tagNames.get(r.id) ?? []).join('; '),
          r.createdAt.toISOString(),
          // Columns follow the field list read with the first page.
          ...fields.map((f) => {
            const v = r.attributes[f.id];
            return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
              ? v
              : '';
          }),
        ]);

      async function* body() {
        // BOM: lets Excel open the UTF-8 file with accents intact.
        yield `\uFEFF${csvLine(header)}`;
        let current = initial;
        for (;;) {
          for (const r of current.rows) yield toLine(current, r);
          const last = current.rows[current.rows.length - 1];
          if (!last || current.rows.length < EXPORT_PAGE_SIZE) return;
          current = await page({ createdAt: last.sortKey, id: last.id });
        }
      }

      const date = new Date().toISOString().slice(0, 10);
      reply
        .header('content-disposition', `attachment; filename="contacts-${date}.csv"`)
        .header('cache-control', 'no-store')
        .type('text/csv; charset=utf-8');
      return reply.send(Readable.from(body()));
    },
  );
}
