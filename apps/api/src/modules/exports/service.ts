/**
 * Background exports (slice B, ADR-0025): what each kind needs, how it is
 * described, and how the worker builds its file.
 */
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { mkdir, mkdtemp, readdir, rm, stat, statfs } from 'node:fs/promises';
import path from 'node:path';
import { and, eq, sql } from 'drizzle-orm';
import {
  AUDIT_CATEGORY_LABELS,
  EXPORT_KIND_LABELS,
  EXPORT_LIMITS,
  auditFiltersSchema,
  contactExportFiltersSchema,
  type ExportKind,
  type ExportRequest,
  type ExportSummary,
  type Permission,
} from '@mailora/shared';
import type { Database, Transaction } from '../../db/client.js';
import { dataExports } from '../../db/schema/index.js';
import { withTenant } from '../../db/tenant.js';
import { QUEUES, type DataExportJob, type JobSender } from '../../jobs/queue.js';
import { transactionExecutor } from '../../jobs/tx-executor.js';
import { AppError } from '../../lib/errors.js';
import { asMember } from '../../lib/organisation-scope.js';
import { newExportKey, type ExportStore } from '../../lib/storage/exports.js';
import {
  auditCsv,
  campaignActivityCsv,
  contactsCsv,
  type CsvLines,
  type Scoped,
} from './sources.js';

/** What the person must still be allowed to do, when it is built and when it is downloaded. */
export const EXPORT_PERMISSIONS: Record<ExportKind, readonly Permission[]> = {
  contacts: ['contacts:export'],
  campaign_activity: ['contacts:export', 'analytics:read'],
  audit: ['audit:read'],
};

export type ExportRow = typeof dataExports.$inferSelect;

/** The request as stored: filters or the campaign, nothing else. */
export function exportParams(request: ExportRequest): Record<string, unknown> {
  switch (request.kind) {
    case 'contacts':
    case 'audit':
      return { filters: request.filters };
    case 'campaign_activity':
      return { campaignId: request.campaignId };
  }
}

export function exportFileName(kind: ExportKind, now = new Date()): string {
  const day = now.toISOString().slice(0, 10);
  return `${kind.replace(/_/g, '-')}-${day}.csv`;
}

/** Names read alongside the list, so a description needs no query per row. */
export interface ExportNames {
  audiences: Map<string, string>;
  tags: Map<string, string>;
  segments: Map<string, string>;
  campaigns: Map<string, string>;
}

export function describeExport(row: ExportRow, names: ExportNames): string {
  const params = row.params;
  if (row.kind === 'campaign_activity') {
    return names.campaigns.get(String(params.campaignId)) ?? 'A deleted campaign';
  }
  if (row.kind === 'contacts') {
    const f = contactExportFiltersSchema.safeParse(params.filters);
    if (!f.success) return 'Contacts';
    const parts: string[] = [];
    if (f.data.audienceId)
      parts.push(names.audiences.get(f.data.audienceId) ?? 'a deleted audience');
    if (f.data.segmentId)
      parts.push(`segment ${names.segments.get(f.data.segmentId) ?? '(deleted)'}`);
    if (f.data.tagId) parts.push(`tag ${names.tags.get(f.data.tagId) ?? '(deleted)'}`);
    if (f.data.state) parts.push(f.data.state);
    if (f.data.search || params.searched === true) parts.push('a search');
    return parts.length ? `Contacts: ${parts.join(', ')}` : 'All contacts';
  }
  const f = auditFiltersSchema.safeParse(params.filters);
  if (!f.success) return 'Audit log';
  const parts: string[] = [];
  if (f.data.category) parts.push(AUDIT_CATEGORY_LABELS[f.data.category]);
  if (f.data.actorUserId) parts.push('one member');
  if (f.data.from || f.data.to) parts.push(`${f.data.from ?? 'start'} to ${f.data.to ?? 'today'}`);
  return parts.length ? `Audit log: ${parts.join(', ')}` : 'The whole audit log';
}

export function toSummary(row: ExportRow, names: ExportNames): ExportSummary {
  return {
    id: row.id,
    kind: row.kind,
    label: EXPORT_KIND_LABELS[row.kind],
    description: describeExport(row, names),
    status: row.status,
    fileName: row.fileName,
    rows: row.rowCount,
    bytes: row.byteSize,
    error: row.error,
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
    expiresAt: row.expiresAt?.toISOString() ?? null,
  };
}

export async function exportNames(
  tx: Transaction,
  organisationId: string,
  rows: ExportRow[],
): Promise<ExportNames> {
  const ids = {
    audiences: new Set<string>(),
    tags: new Set<string>(),
    segments: new Set<string>(),
    campaigns: new Set<string>(),
  };
  for (const r of rows) {
    if (r.kind === 'campaign_activity') ids.campaigns.add(String(r.params.campaignId));
    if (r.kind === 'contacts') {
      const f = contactExportFiltersSchema.safeParse(r.params.filters);
      if (f.success) {
        if (f.data.audienceId) ids.audiences.add(f.data.audienceId);
        if (f.data.tagId) ids.tags.add(f.data.tagId);
        if (f.data.segmentId) ids.segments.add(f.data.segmentId);
      }
    }
  }
  const read = async (table: 'audiences' | 'tags' | 'segments' | 'campaigns', set: Set<string>) => {
    const out = new Map<string, string>();
    if (set.size === 0) return out;
    const list = [...set].filter((v) => /^[0-9a-f-]{36}$/i.test(v));
    if (list.length === 0) return out;
    const { rows: found } = await tx.execute<{ id: string; name: string }>(
      sql`select id, name from ${sql.identifier(table)}
          where organisation_id = ${organisationId}
            and id in (${sql.join(
              list.map((v) => sql`${v}::uuid`),
              sql`, `,
            )})`,
    );
    for (const f of found) out.set(f.id, f.name);
    return out;
  };
  return {
    audiences: await read('audiences', ids.audiences),
    tags: await read('tags', ids.tags),
    segments: await read('segments', ids.segments),
    campaigns: await read('campaigns', ids.campaigns),
  };
}

/** The file's lines, for a stored request, read on the requester's behalf through `scoped`. */
export async function linesFor(row: ExportRow, scoped: Scoped): Promise<CsvLines> {
  switch (row.kind) {
    case 'contacts':
      return contactsCsv(scoped, contactExportFiltersSchema.parse(row.params.filters ?? {}));
    case 'campaign_activity':
      return campaignActivityCsv(scoped, String(row.params.campaignId));
    case 'audit':
      return auditCsv(scoped, auditFiltersSchema.parse(row.params.filters ?? {}));
  }
}

const GENERIC_FAILURE = 'Something went wrong building this export. Try again.';
const INTERRUPTED =
  'The export was stopped before it finished (it took too long, or Mailora restarted). Ask for it again.';
const NO_SPACE = 'There is not enough storage space for exports right now. Try again later.';

/** A build that should stop at once, without blaming the person (see `buildExport`). */
class StopBuild extends Error {
  constructor(readonly outcome: 'interrupted' | 'gone') {
    super(outcome);
  }
}

export interface BuildDeps {
  db: Database;
  store: ExportStore;
  jobs: JobSender;
  /** Aborted by the queue when the job expires (an hour) or the worker stops. */
  signal?: AbortSignal | undefined;
  /** Largest file allowed, in bytes; default `EXPORT_LIMITS.maxMegabytes`. */
  maxBytes?: number | undefined;
  /** Free space the exports volume must keep, in bytes; default 1 GB. */
  minFreeBytes?: number | undefined;
  /** For tests: runs before each page is read. */
  beforePage?: (() => Promise<void>) | undefined;
}

export type BuildOutcome =
  | { status: 'ready'; rows: number; bytes: number }
  | { status: 'failed'; reason: string }
  | { status: 'skipped'; reason: string };

const MB = 1024 * 1024;

async function freeBytes(dir: string): Promise<number> {
  const s = await statfs(dir);
  return Number(s.bavail) * Number(s.bsize);
}

/**
 * The stored request, without the contacts search text once it is no longer
 * needed: it is often an email address, and the audit log records only that
 * there was a search.
 */
const paramsAfterBuild = sql`case when ${dataExports.params} #> '{filters,search}' is null
  then ${dataExports.params}
  else (${dataExports.params} #- '{filters,search}') || '{"searched": true}'::jsonb end`;

/**
 * Build one export: claim it, write its CSV to a work file page by page (each
 * page re-checking the requester and that the export is still wanted), store
 * the file, then mark it ready and email its owner. A refusal or limit marks
 * it failed in words the owner can read; nothing is retried.
 */
export async function buildExport(deps: BuildDeps, job: DataExportJob): Promise<BuildOutcome> {
  const who = { organisationId: job.organisationId, userId: job.userId };
  const row = await withTenant(deps.db, who, async (tx) => {
    const [claimed] = await tx
      .update(dataExports)
      .set({ status: 'running', startedAt: new Date() })
      .where(and(eq(dataExports.id, job.exportId), eq(dataExports.status, 'queued')))
      .returning();
    return claimed ?? null;
  });
  if (!row) return { status: 'skipped', reason: 'not waiting' };

  const fail = async (message: string) => {
    await withTenant(deps.db, who, (tx) =>
      tx
        .update(dataExports)
        .set({
          status: 'failed',
          error: message.slice(0, 300),
          finishedAt: new Date(),
          params: paramsAfterBuild,
        })
        .where(and(eq(dataExports.id, row.id), eq(dataExports.status, 'running'))),
    );
    return { status: 'failed' as const, reason: message };
  };

  const maxBytes = deps.maxBytes ?? EXPORT_LIMITS.maxMegabytes * MB;
  const minFree = deps.minFreeBytes ?? 1024 * MB;
  const key = newExportKey();
  let dir: string | null = null;
  let stored = false;
  try {
    await mkdir(deps.store.workDir, { recursive: true, mode: 0o700 });
    dir = await mkdtemp(path.join(deps.store.workDir, 'build-'));
    const file = path.join(dir, 'export.csv');

    // Every page: still wanted, still allowed, still room.
    const scoped: Scoped = async (fn) => {
      await deps.beforePage?.();
      if (deps.signal?.aborted) throw new StopBuild('interrupted');
      if ((await freeBytes(deps.store.workDir)) < minFree)
        throw new AppError(507, 'NO_SPACE', NO_SPACE);
      return asMember(deps.db, who, EXPORT_PERMISSIONS[row.kind], async (scope) => {
        const [current] = await scope.tx
          .select({ status: dataExports.status })
          .from(dataExports)
          .where(eq(dataExports.id, row.id));
        if (current?.status !== 'running') throw new StopBuild('gone');
        return fn(scope);
      });
    };

    let count = -1; // the header is not a row
    let bytes = 0;
    const lines = await linesFor(row, scoped);
    const counted = async function* () {
      for await (const line of lines) {
        bytes += Buffer.byteLength(line);
        if (bytes > maxBytes) {
          throw new AppError(
            413,
            'EXPORT_TOO_LARGE',
            `This export would be larger than ${Math.round(maxBytes / MB)} MB. Narrow it with filters and ask again.`,
          );
        }
        count += 1;
        yield line;
      }
    };
    // pipeline: an error on either side (a full disk, a refused page) rejects here.
    await pipeline(Readable.from(counted()), createWriteStream(file, { mode: 0o600 }));
    const size = (await stat(file)).size;
    await deps.store.put(key, file, size);
    stored = true;

    const done = await withTenant(deps.db, who, async (tx) => {
      const [updated] = await tx
        .update(dataExports)
        .set({
          status: 'ready',
          storageKey: key,
          rowCount: count,
          byteSize: size,
          finishedAt: new Date(),
          expiresAt: sql`now() + make_interval(days => ${EXPORT_LIMITS.keepDays})`,
          params: paramsAfterBuild,
        })
        .where(and(eq(dataExports.id, row.id), eq(dataExports.status, 'running')))
        .returning({ id: dataExports.id });
      if (!updated) return false;
      await deps.jobs.send(
        QUEUES.platformEmail.name,
        { kind: 'export-ready', ...who, exportId: row.id },
        { db: transactionExecutor(tx) },
      );
      return true;
    });
    if (!done) {
      // Deleted (or stopped) while it was being built: keep nothing.
      await deps.store.delete(key);
      return { status: 'skipped', reason: 'removed while building' };
    }
    return { status: 'ready', rows: count, bytes: size };
  } catch (err) {
    if (stored) await deps.store.delete(key).catch(() => undefined);
    if (err instanceof StopBuild) {
      if (err.outcome === 'gone') return { status: 'skipped', reason: 'removed while building' };
      return await fail(INTERRUPTED);
    }
    if (err instanceof AppError) return await fail(err.message);
    await fail(GENERIC_FAILURE).catch(() => undefined);
    throw err;
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}

/** For the hourly cleanup: expire ready files past their time and delete them. */
export async function expireExports(
  db: Database,
  store: ExportStore,
): Promise<{ expired: number; purged: number; strays: number }> {
  let expired = 0;
  for (;;) {
    const { rows } = await db.execute<{ id: string; storage_key: string }>(
      sql`select * from app_expire_exports(500)`,
    );
    for (const r of rows) {
      // A failed deletion is caught by the sweep of strays below on a later run.
      await store.delete(r.storage_key).catch(() => undefined);
    }
    expired += rows.length;
    if (rows.length < 500) break;
  }
  const [purge] = (
    await db.execute<{ n: number }>(
      sql`select app_purge_old_exports(${EXPORT_LIMITS.listDays}) as n`,
    )
  ).rows;
  // Nothing may be kept past its time: any file older than the keeping period
  // and a day is a stray (a crash between storing and recording, or a failed
  // deletion), whatever any row says.
  let strays = 0;
  const cutoff = new Date(Date.now() - (EXPORT_LIMITS.keepDays + 1) * 86_400_000);
  for await (const key of store.list(cutoff)) {
    await store.delete(key).catch(() => undefined);
    strays += 1;
  }
  // Work folders a crashed build left behind (a build lasts at most an hour).
  const dayAgo = Date.now() - 86_400_000;
  for (const name of await readdir(store.workDir).catch(() => [] as string[])) {
    if (!name.startsWith('build-')) continue;
    const dir = path.join(store.workDir, name);
    const info = await stat(dir).catch(() => null);
    if (info && info.mtimeMs < dayAgo) await rm(dir, { recursive: true, force: true });
  }
  return { expired, purged: purge?.n ?? 0, strays };
}
