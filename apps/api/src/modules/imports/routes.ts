import { Readable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  IMPORT_LIMITS,
  NO_CONTROL_CHARACTERS,
  OPEN_IMPORT_STATUSES,
  csvLine,
  importStartSchema,
  type ImportDetail,
  type ImportLimits,
  type ImportOptions,
  type ImportSummary,
  type Page,
} from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import { contactImportRows, contactImports, customFields, users } from '../../db/schema/index.js';
import { withTenant } from '../../db/tenant.js';
import { enqueueContactImport } from '../../jobs/queue.js';
import { recordAudit } from '../../lib/audit.js';
import { AppError, findPgError, notFound, parseInput } from '../../lib/errors.js';
import { clientMeta, requireAuth, userRateLimitKey } from '../../lib/http.js';
import { inActiveOrganisation } from '../../lib/organisation-scope.js';
import {
  TIMESTAMPTZ_TEXT,
  decodeCursor,
  encodeCursor,
  invalidCursor,
} from '../../lib/pagination.js';
import { lockForLimit, requireOwned } from '../contacts/service.js';
import { fileTooLarge, stageCsv, type StagedRow } from './staging.js';

const idParams = z.object({ id: z.uuid() });
const uploadQuery = z.object({
  fileName: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .regex(NO_CONTROL_CHARACTERS)
    .catch('contacts.csv')
    .default('contacts.csv'),
});
const listQuery = z.object({
  cursor: z.string().max(300).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

const importNotFound = () => notFound('Import not found.');
const ERROR_ROWS_PAGE = 1_000;
const STALE_UPLOAD_MS = 15 * 60 * 1000;
const FINISHED = ['completed', 'failed', 'cancelled'] as const;

type ImportRow = typeof contactImports.$inferSelect;

function toSummary(row: ImportRow, createdByName: string | null): ImportSummary {
  return {
    id: row.id,
    status: row.status,
    fileName: row.fileName,
    totalRows: row.totalRows,
    processedRows: row.processedRows,
    counts: {
      created: row.createdCount,
      updated: row.updatedCount,
      unchanged: row.unchangedCount,
      skipped: row.skippedCount,
      failed: row.failedCount,
    },
    createdByName,
    createdAt: row.createdAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
  };
}

function errorReportAvailable(row: ImportRow): boolean {
  return (
    (FINISHED as readonly string[]).includes(row.status) &&
    row.skippedCount + row.failedCount > 0 &&
    (!row.rowsExpireAt || row.rowsExpireAt > new Date())
  );
}

async function loadImport(tx: Transaction, organisationId: string, id: string, lock = false) {
  const query = tx
    .select({ row: contactImports, createdByName: users.name })
    .from(contactImports)
    .leftJoin(users, eq(users.id, contactImports.createdByUserId))
    .where(and(eq(contactImports.id, id), eq(contactImports.organisationId, organisationId)))
    .limit(1);
  const [found] = lock ? await query.for('update', { of: contactImports }) : await query;
  if (!found) throw importNotFound();
  return found;
}

async function toDetail(
  tx: Transaction,
  row: ImportRow,
  createdByName: string | null,
): Promise<ImportDetail> {
  const preview =
    row.status === 'uploaded'
      ? (
          await tx
            .select({ values: contactImportRows.values })
            .from(contactImportRows)
            .where(eq(contactImportRows.importId, row.id))
            .orderBy(asc(contactImportRows.rowNumber))
            .limit(IMPORT_LIMITS.previewRows)
        ).map((r) => r.values)
      : [];
  return {
    ...toSummary(row, createdByName),
    headers: row.headers,
    preview,
    options: row.options,
    startedAt: row.startedAt?.toISOString() ?? null,
    errorMessage: row.errorMessage,
    errorReportAvailable: errorReportAvailable(row),
  };
}

export async function importRoutes(app: FastifyInstance): Promise<void> {
  // The upload body is read as a stream by the route, never buffered. This
  // parser is scoped to this plugin, so no other route accepts text/csv.
  app.addContentTypeParser('text/csv', (_request, payload, done) => done(null, payload));

  // ---- Upload ---------------------------------------------------------------

  app.post(
    '/api/imports',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: userRateLimitKey } } },
    async (request, reply) => {
      const auth = await requireAuth(request);
      const { IMPORT_MAX_BYTES: maxBytes, IMPORT_MAX_ROWS: maxRows } = app.config;
      if (!request.headers['content-type']?.startsWith('text/csv')) {
        throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Upload a CSV file.');
      }
      const declared = Number(request.headers['content-length']);
      if (Number.isFinite(declared) && declared > maxBytes) throw fileTooLarge(maxBytes);
      const { fileName } = parseInput(uploadQuery, request.query);
      const meta = clientMeta(request);

      const { organisationId, importId } = await inActiveOrganisation(
        app.db,
        auth,
        'contacts:import',
        async ({ tx, organisationId }) => {
          await lockForLimit(tx, organisationId, 'imports');
          const [open] = await tx
            .select({ n: sql<number>`count(*)::int` })
            .from(contactImports)
            .where(
              and(
                eq(contactImports.organisationId, organisationId),
                inArray(contactImports.status, [...OPEN_IMPORT_STATUSES]),
              ),
            );
          if ((open?.n ?? 0) >= IMPORT_LIMITS.maxOpenImports) {
            throw new AppError(
              409,
              'LIMIT_REACHED',
              `Your organisation has ${IMPORT_LIMITS.maxOpenImports} imports in progress. Finish or discard one first.`,
            );
          }
          const [row] = await tx
            .insert(contactImports)
            .values({
              organisationId,
              createdByUserId: auth.user.id,
              fileName,
              headers: [],
              totalRows: 0,
              // An abandoned upload is purged after this.
              rowsExpireAt: sql`now() + ${`${IMPORT_LIMITS.unstartedRetentionHours} hours`}::interval`,
            })
            .returning({ id: contactImports.id });
          return { organisationId, importId: row!.id };
        },
      );

      // Each batch commits in its own short transaction, so a slow upload
      // never holds a transaction (or a pooled connection) open.
      const tenant = { organisationId, userId: auth.user.id };
      const writeBatch = (rows: StagedRow[]) =>
        withTenant(app.db, tenant, (tx) =>
          tx
            .insert(contactImportRows)
            .values(
              rows.map((r) => ({
                organisationId,
                importId,
                rowNumber: r.rowNumber,
                values: r.values,
                error: r.error ?? null,
              })),
            )
            .then(() => undefined),
        );
      try {
        const staged = await stageCsv(
          request.body as AsyncIterable<Buffer>,
          { maxBytes, maxRows },
          writeBatch,
        );
        const detail = await withTenant(app.db, tenant, async (tx) => {
          const [row] = await tx
            .update(contactImports)
            .set({ status: 'uploaded', headers: staged.headers, totalRows: staged.totalRows })
            .where(eq(contactImports.id, importId))
            .returning();
          await recordAudit(tx, {
            organisationId,
            actorUserId: auth.user.id,
            action: 'contacts.import_uploaded',
            targetType: 'contact_import',
            targetId: importId,
            metadata: { rows: staged.totalRows, columns: staged.headers.length },
            ipAddress: meta.ipAddress,
          });
          return toDetail(tx, row!, auth.user.name);
        });
        reply.code(201);
        return detail;
      } catch (err) {
        // Discard: the record and any staged rows are purged shortly.
        await withTenant(app.db, tenant, (tx) =>
          tx
            .update(contactImports)
            .set({ status: 'cancelled', completedAt: new Date(), rowsExpireAt: new Date() })
            .where(eq(contactImports.id, importId)),
        ).catch((cleanupErr: unknown) =>
          request.log.error(
            { err: cleanupErr },
            'failed to discard an import after a failed upload',
          ),
        );
        throw err;
      }
    },
  );

  // ---- Limits, list, detail ---------------------------------------------------

  app.get('/api/imports/limits', async (request): Promise<ImportLimits> => {
    const auth = await requireAuth(request);
    await inActiveOrganisation(app.db, auth, 'contacts:import', async () => undefined);
    return {
      maxBytes: app.config.IMPORT_MAX_BYTES,
      maxRows: app.config.IMPORT_MAX_ROWS,
      maxColumns: IMPORT_LIMITS.maxColumns,
    };
  });

  app.get('/api/imports', async (request) => {
    const auth = await requireAuth(request);
    const query = parseInput(listQuery, request.query);
    return inActiveOrganisation(
      app.db,
      auth,
      'contacts:import',
      async ({ tx, organisationId }): Promise<Page<ImportSummary>> => {
        const where = [eq(contactImports.organisationId, organisationId)];
        if (query.cursor) {
          const { key, id } = decodeCursor(query.cursor, TIMESTAMPTZ_TEXT);
          where.push(
            sql`(${contactImports.createdAt}, ${contactImports.id}) < (${key}::timestamptz, ${id}::uuid)`,
          );
        }
        const rows = await tx
          .select({
            row: contactImports,
            createdByName: users.name,
            sortKey: sql<string>`${contactImports.createdAt}::text`,
          })
          .from(contactImports)
          .leftJoin(users, eq(users.id, contactImports.createdByUserId))
          .where(and(...where))
          .orderBy(desc(contactImports.createdAt), desc(contactImports.id))
          .limit(query.limit + 1)
          .catch((err: unknown) => {
            const code = findPgError(err)?.code;
            if (code === '22007' || code === '22008') throw invalidCursor();
            throw err;
          });
        const page = rows.slice(0, query.limit);
        const last = page[page.length - 1];
        return {
          items: page.map((r) => toSummary(r.row, r.createdByName)),
          nextCursor:
            rows.length > query.limit && last ? encodeCursor(last.sortKey, last.row.id) : null,
        };
      },
    );
  });

  app.get('/api/imports/:id', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    return inActiveOrganisation(app.db, auth, 'contacts:import', async ({ tx, organisationId }) => {
      const { row, createdByName } = await loadImport(tx, organisationId, id);
      return toDetail(tx, row, createdByName);
    });
  });

  // ---- Start / cancel --------------------------------------------------------

  app.post('/api/imports/:id/start', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const input = parseInput(importStartSchema, request.body);
    const meta = clientMeta(request);
    const organisationId = await inActiveOrganisation(
      app.db,
      auth,
      'contacts:import',
      async ({ tx, organisationId }) => {
        const { row } = await loadImport(tx, organisationId, id, true);
        // An upload past its 24 hours may already be partly purged: starting it
        // would silently import only the rows that are left.
        if (row.status === 'uploaded' && row.rowsExpireAt && row.rowsExpireAt <= new Date()) {
          throw new AppError(
            409,
            'IMPORT_EXPIRED',
            'This upload has expired. Upload the file again.',
          );
        }
        if (row.status !== 'uploaded') {
          throw new AppError(
            409,
            'IMPORT_NOT_STARTABLE',
            'This import has already been started or discarded.',
          );
        }
        if (input.columns.length !== row.headers.length) {
          throw new AppError(400, 'VALIDATION_FAILED', 'Map every column of the file.', {
            columns: ['Map every column of the file'],
          });
        }
        const fieldIds = input.columns.flatMap((c) =>
          c?.startsWith('field:') ? [c.slice('field:'.length)] : [],
        );
        if (fieldIds.length > 0) {
          const found = await tx
            .select({ id: customFields.id })
            .from(customFields)
            .where(
              and(
                eq(customFields.organisationId, organisationId),
                inArray(customFields.id, fieldIds),
              ),
            );
          if (found.length !== fieldIds.length) {
            throw new AppError(
              400,
              'VALIDATION_FAILED',
              'A mapped custom field no longer exists.',
              {
                columns: ['A mapped custom field no longer exists'],
              },
            );
          }
        }
        if (input.audienceId) {
          await requireOwned(tx, organisationId, 'audience', [input.audienceId], 'audienceId');
        }
        await requireOwned(tx, organisationId, 'tag', input.tagIds, 'tagIds');
        const options: ImportOptions = {
          columns: input.columns,
          audienceId: input.audienceId,
          status: input.status,
          tagIds: input.tagIds,
          updateExisting: input.updateExisting,
        };
        await tx
          .update(contactImports)
          .set({ status: 'queued', options, rowsExpireAt: null, lastActivityAt: new Date() })
          .where(eq(contactImports.id, id));
        await recordAudit(tx, {
          organisationId,
          actorUserId: auth.user.id,
          action: 'contacts.import_started',
          targetType: 'contact_import',
          targetId: id,
          metadata: {
            audienceId: input.audienceId,
            status: input.audienceId ? input.status : null,
            consentAttested: input.audienceId && input.status === 'subscribed' ? true : undefined,
            tags: input.tagIds.length,
            updateExisting: input.updateExisting,
          },
          ipAddress: meta.ipAddress,
        });
        return organisationId;
      },
    );

    try {
      // null means pg-boss queued nothing (e.g. a singleton conflict).
      const jobId = await enqueueContactImport(app.jobs, { organisationId, importId: id });
      if (!jobId) throw new Error('job queue returned no job id');
    } catch (err) {
      request.log.error({ err }, 'failed to enqueue a contact import');
      // Put it back so the user can simply press Start again.
      await withTenant(app.db, { organisationId, userId: auth.user.id }, (tx) =>
        tx
          .update(contactImports)
          .set({
            status: 'uploaded',
            rowsExpireAt: sql`now() + ${`${IMPORT_LIMITS.unstartedRetentionHours} hours`}::interval`,
          })
          .where(and(eq(contactImports.id, id), eq(contactImports.status, 'queued'))),
      );
      throw new AppError(
        503,
        'QUEUE_UNAVAILABLE',
        'The import could not be started. Try again in a moment.',
      );
    }
    return { status: 'queued' };
  });

  app.post('/api/imports/:id/cancel', async (request) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    await inActiveOrganisation(app.db, auth, 'contacts:import', async ({ tx, organisationId }) => {
      // Waits for a running batch to commit (the worker holds this row lock).
      const { row } = await loadImport(tx, organisationId, id, true);
      // An upload still in progress cannot be cancelled, unless it is stale
      // (the API restarted mid-upload), so it does not hold a slot for a day.
      const staleUpload =
        row.status === 'uploading' && Date.now() - row.createdAt.getTime() > STALE_UPLOAD_MS;
      if (
        !(OPEN_IMPORT_STATUSES as readonly string[]).includes(row.status) ||
        (row.status === 'uploading' && !staleUpload)
      ) {
        throw new AppError(409, 'IMPORT_NOT_CANCELLABLE', 'This import has already finished.');
      }
      const started = row.status === 'queued' || row.status === 'processing';
      await tx
        .update(contactImports)
        .set({
          status: 'cancelled',
          completedAt: new Date(),
          // Discarded uploads go now; a stopped import keeps its error report.
          rowsExpireAt: started
            ? sql`now() + ${`${IMPORT_LIMITS.rowRetentionDays} days`}::interval`
            : new Date(),
        })
        .where(eq(contactImports.id, id));
      await recordAudit(tx, {
        organisationId,
        actorUserId: auth.user.id,
        action: started ? 'contacts.import_cancelled' : 'contacts.import_discarded',
        targetType: 'contact_import',
        targetId: id,
        metadata: { processedRows: row.processedRows },
        ipAddress: clientMeta(request).ipAddress,
      });
    });
    return { status: 'cancelled' };
  });

  // ---- Error report ----------------------------------------------------------

  app.get('/api/imports/:id/errors.csv', async (request, reply) => {
    const auth = await requireAuth(request);
    const { id } = parseInput(idParams, request.params);
    const page = (after: number) =>
      inActiveOrganisation(app.db, auth, 'contacts:import', async ({ tx, organisationId }) => {
        const { row } = await loadImport(tx, organisationId, id);
        if (!errorReportAvailable(row)) {
          throw notFound('There is no error report for this import, or it has expired.');
        }
        const rows = await tx
          .select({
            rowNumber: contactImportRows.rowNumber,
            values: contactImportRows.values,
            error: contactImportRows.error,
          })
          .from(contactImportRows)
          .where(
            and(
              eq(contactImportRows.importId, id),
              gt(contactImportRows.rowNumber, after),
              inArray(contactImportRows.outcome, ['failed', 'skipped']),
            ),
          )
          .orderBy(asc(contactImportRows.rowNumber))
          .limit(ERROR_ROWS_PAGE);
        return { imp: row, rows };
      });

    // The first page runs before any bytes are sent, so a refusal is a normal
    // JSON error rather than a broken download.
    const first = await page(0);
    const headers = first.imp.headers;
    const line = (r: (typeof first.rows)[number]) =>
      csvLine([r.rowNumber, r.error ?? '', ...headers.map((_, i) => r.values[i] ?? '')]);
    async function* body() {
      yield `\uFEFF${csvLine(['Row', 'Problem', ...headers])}`;
      let rows = first.rows;
      for (;;) {
        for (const r of rows) yield line(r);
        if (rows.length < ERROR_ROWS_PAGE) return;
        rows = (await page(rows[rows.length - 1]!.rowNumber)).rows;
      }
    }
    const base = first.imp.fileName
      .replace(/\.csv$/i, '')
      .replace(/[^\w.-]+/g, '_')
      .slice(0, 80);
    reply
      .header('content-disposition', `attachment; filename="${base || 'import'}-problems.csv"`)
      .header('cache-control', 'no-store')
      .type('text/csv; charset=utf-8');
    return reply.send(Readable.from(body()));
  });
}
