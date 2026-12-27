import type { FastifyInstance } from 'fastify';
import { and, desc, eq, gt, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  EXPORT_LIMITS,
  createExportSchema,
  hasPermission,
  type ExportRequest,
  type ExportSummary,
} from '@mailora/shared';
import { dataExports } from '../../db/schema/index.js';
import { QUEUES, type DataExportJob } from '../../jobs/queue.js';
import { transactionExecutor } from '../../jobs/tx-executor.js';
import { recordAudit } from '../../lib/audit.js';
import { AppError, forbidden, notFound, parseInput } from '../../lib/errors.js';
import { clientMeta, requireAuth, userRateLimitKey } from '../../lib/http.js';
import { inActiveOrganisation, type OrganisationScope } from '../../lib/organisation-scope.js';
import { contactExportAuditMetadata } from '../contacts/export-routes.js';
import { requireOwned } from '../contacts/service.js';
import { savedDefinition } from '../segments/service.js';
import {
  EXPORT_PERMISSIONS,
  exportFileName,
  exportNames,
  exportParams,
  toSummary,
} from './service.js';

const idParams = z.object({ id: z.uuid() });
const limited = (max: number) => ({
  config: { rateLimit: { max, timeWindow: '1 minute', keyGenerator: userRateLimitKey } },
});

/** Checks what the request names now, so a mistake is a 4xx here and not a failed file later. */
async function checkRequest(scope: OrganisationScope, request: ExportRequest): Promise<void> {
  const { tx, organisationId } = scope;
  if (request.kind === 'contacts') {
    const f = request.filters;
    if (f.audienceId)
      await requireOwned(tx, organisationId, 'audience', [f.audienceId], 'audienceId');
    if (f.tagId) await requireOwned(tx, organisationId, 'tag', [f.tagId], 'tagId');
    if (f.segmentId) await savedDefinition(tx, organisationId, f.segmentId);
  } else if (request.kind === 'campaign_activity') {
    const [c] = (
      await tx.execute<{ id: string }>(
        sql`select id from campaigns where organisation_id = ${organisationId} and id = ${request.campaignId}`,
      )
    ).rows;
    if (!c) throw notFound('Campaign not found.');
  }
}

/**
 * What asking for an export records. "Asked for", not "exported": the file
 * may yet fail; `export.downloaded` records each download.
 */
function auditEntryFor(request: ExportRequest, exportId: string) {
  switch (request.kind) {
    case 'contacts':
      return {
        action: 'contacts.export_requested',
        targetType: 'data_export',
        targetId: exportId,
        metadata: contactExportAuditMetadata(request.filters),
      };
    case 'campaign_activity':
      return {
        action: 'campaign.activity_export_requested',
        targetType: 'campaign',
        targetId: request.campaignId,
        metadata: { exportId },
      };
    case 'audit':
      return {
        action: 'audit.export_requested',
        targetType: 'data_export',
        targetId: exportId,
        metadata: {
          category: request.filters.category ?? null,
          memberFilter: Boolean(request.filters.actorUserId),
          from: request.filters.from ?? null,
          to: request.filters.to ?? null,
        },
      };
  }
}

/**
 * Background exports (slice B, ADR-0025). Each export is its requester's
 * alone: row-level security matches both the organisation and the person,
 * and every route checks again that they may still read what it holds.
 */
export async function dataExportRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/exports', limited(60), async (request): Promise<{ items: ExportSummary[] }> => {
    const auth = await requireAuth(request);
    return inActiveOrganisation(
      app.db,
      auth,
      'organisation:read',
      async ({ tx, organisationId, userId }) => {
        const rows = await tx
          .select()
          .from(dataExports)
          .where(
            and(
              eq(dataExports.organisationId, organisationId),
              eq(dataExports.requestedBy, userId),
              gt(
                dataExports.createdAt,
                sql`now() - make_interval(days => ${EXPORT_LIMITS.listDays})`,
              ),
            ),
          )
          .orderBy(desc(dataExports.createdAt), desc(dataExports.id))
          .limit(100);
        const names = await exportNames(tx, organisationId, rows);
        return { items: rows.map((r) => toSummary(r, names)) };
      },
    );
  });

  app.post('/api/exports', limited(10), async (request, reply): Promise<ExportSummary> => {
    const auth = await requireAuth(request);
    const input = parseInput(createExportSchema, request.body);
    const ip = clientMeta(request).ipAddress;
    const permissions = EXPORT_PERMISSIONS[input.kind];
    const summary = await inActiveOrganisation(app.db, auth, permissions[0]!, async (scope) => {
      if (!permissions.every((p) => hasPermission(scope.role, p))) throw forbidden();
      const { tx, organisationId, userId } = scope;
      await checkRequest(scope, input);
      // One person's waiting exports are counted under a lock, so two
      // requests at once cannot both slip under the limit.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('data_exports:' || ${userId}))`);
      const [{ n, kept } = { n: 0, kept: 0 }] = (
        await tx.execute<{ n: number; kept: number }>(sql`
            select count(*) filter (where status in ('queued', 'running'))::int as n,
                   count(*) filter (where status in ('queued', 'running', 'ready'))::int as kept
            from data_exports
            where organisation_id = ${organisationId} and requested_by = ${userId}`)
      ).rows;
      if (n >= EXPORT_LIMITS.maxUnfinishedPerUser) {
        throw new AppError(
          429,
          'TOO_MANY_EXPORTS',
          `You have ${n} exports being built. Wait for one to finish, then try again.`,
        );
      }
      if (kept >= EXPORT_LIMITS.maxKeptPerUser) {
        throw new AppError(
          429,
          'TOO_MANY_EXPORTS',
          `You have ${kept} exports. Remove some you no longer need from Exports, then try again.`,
        );
      }
      const [row] = await tx
        .insert(dataExports)
        .values({
          organisationId,
          requestedBy: userId,
          kind: input.kind,
          params: exportParams(input),
          fileName: exportFileName(input.kind),
        })
        .returning();
      await recordAudit(tx, {
        organisationId,
        actorUserId: userId,
        ...auditEntryFor(input, row!.id),
        ipAddress: ip,
      });
      const job: DataExportJob = { organisationId, exportId: row!.id, userId };
      // Queued in the same transaction: no export without its job, nor a job without its row.
      await app.jobs.send(QUEUES.dataExport.name, job, { db: transactionExecutor(tx) });
      return toSummary(row!, await exportNames(tx, organisationId, [row!]));
    });
    reply.code(202);
    return summary;
  });

  app.get('/api/exports/:id/download', limited(30), async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const ip = clientMeta(request).ipAddress;
    const row = await inActiveOrganisation(
      app.db,
      auth,
      'organisation:read',
      async ({ tx, organisationId, userId, role }) => {
        const [found] = await tx
          .select()
          .from(dataExports)
          .where(
            and(
              eq(dataExports.id, id),
              eq(dataExports.organisationId, organisationId),
              eq(dataExports.requestedBy, userId),
            ),
          )
          .limit(1);
        if (!found) throw notFound('Export not found.');
        // A role changed since it was asked for: what it holds is no longer theirs to read.
        if (!EXPORT_PERMISSIONS[found.kind].every((p) => hasPermission(role, p))) throw forbidden();
        if (found.status !== 'ready' || !found.storageKey || !found.expiresAt) {
          throw new AppError(409, 'EXPORT_NOT_READY', 'This export is not ready to download.');
        }
        if (found.expiresAt.getTime() <= Date.now()) {
          throw new AppError(410, 'EXPORT_EXPIRED', 'This export has expired. Ask for a new one.');
        }
        return found;
      },
    );
    const file = await app.exportStore.open(row.storageKey!);
    if (!file) {
      throw new AppError(
        410,
        'EXPORT_EXPIRED',
        'This export is no longer available. Ask for a new one.',
      );
    }
    // Recorded once there is a file to send, under the same checks again.
    try {
      await inActiveOrganisation(
        app.db,
        auth,
        'organisation:read',
        async ({ tx, organisationId, userId }) => {
          await recordAudit(tx, {
            organisationId,
            actorUserId: userId,
            action: 'export.downloaded',
            targetType: 'data_export',
            targetId: id,
            metadata: { kind: row.kind, rows: row.rowCount },
            ipAddress: ip,
          });
        },
      );
    } catch (err) {
      file.stream.destroy();
      throw err;
    }
    reply
      .header('content-disposition', `attachment; filename="${row.fileName}"`)
      .header('cache-control', 'no-store')
      .header('x-content-type-options', 'nosniff')
      .type('text/csv; charset=utf-8');
    if (file.size !== null) reply.header('content-length', String(file.size));
    return reply.send(file.stream);
  });

  app.delete('/api/exports/:id', limited(30), async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const key = await inActiveOrganisation(
      app.db,
      auth,
      'organisation:read',
      async ({ tx, organisationId, userId }) => {
        const [deleted] = await tx
          .delete(dataExports)
          .where(
            and(
              eq(dataExports.id, id),
              eq(dataExports.organisationId, organisationId),
              eq(dataExports.requestedBy, userId),
            ),
          )
          .returning({ storageKey: dataExports.storageKey });
        if (!deleted) throw notFound('Export not found.');
        return deleted.storageKey;
      },
    );
    // After the commit: a failed deletion is caught by the hourly sweep of strays.
    if (key)
      await app.exportStore
        .delete(key)
        .catch((err: unknown) => request.log.warn({ err }, 'export file not deleted'));
    reply.code(204);
  });
}
