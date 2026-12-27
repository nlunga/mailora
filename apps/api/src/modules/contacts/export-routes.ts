import { Readable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { contactListQuerySchema, type ContactExportFilters } from '@mailora/shared';
import { recordAudit } from '../../lib/audit.js';
import { parseInput } from '../../lib/errors.js';
import { clientMeta, requireAuth, userRateLimitKey } from '../../lib/http.js';
import { inActiveOrganisation } from '../../lib/organisation-scope.js';
import { contactsCsv } from '../exports/sources.js';

const exportQuerySchema = contactListQuerySchema.pick({
  search: true,
  audienceId: true,
  tagId: true,
  segmentId: true,
  state: true,
});

export { EXPORT_PAGE_SIZE } from '../exports/sources.js';

/** What an export of contacts records: which slice of the list, never the search text. */
export function contactExportAuditMetadata(query: ContactExportFilters) {
  return {
    audienceId: query.audienceId ?? null,
    tagId: query.tagId ?? null,
    segmentId: query.segmentId ?? null,
    state: query.state ?? null,
    searched: Boolean(query.search),
  };
}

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
      const lines = await contactsCsv(
        (fn) => inActiveOrganisation(app.db, auth, 'contacts:export', fn),
        query,
        // Record who exported which slice of the list, never the search text.
        ({ tx, organisationId }) =>
          recordAudit(tx, {
            organisationId,
            actorUserId: auth.user.id,
            action: 'contacts.exported',
            metadata: contactExportAuditMetadata(query),
            ipAddress: ip,
          }),
      );
      const date = new Date().toISOString().slice(0, 10);
      reply
        .header('content-disposition', `attachment; filename="contacts-${date}.csv"`)
        .header('cache-control', 'no-store')
        .type('text/csv; charset=utf-8');
      return reply.send(Readable.from(lines));
    },
  );
}
