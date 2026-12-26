/**
 * Resource monitoring (brief 2.9, ADR-0017). One snapshot of the host, the
 * database, the job queues, the workers and sending, with warnings when a
 * resource runs low. The admin portal shows it; the worker checks it every
 * five minutes and emails the administrators about new warnings.
 *
 * Everything here is cheap: a handful of catalogue queries and counters kept
 * by pg-boss itself. Nothing scans tenant tables beyond an indexed hour.
 */
import { statfs } from 'node:fs/promises';
import os from 'node:os';
import { sql } from 'drizzle-orm';
import type { Database } from '../../db/client.js';

export interface QueueStat {
  name: string;
  queued: number;
  active: number;
  failed: number;
  oldestReadySeconds: number;
}

export interface WorkerStat {
  id: string;
  host: string;
  pid: number;
  version: string | null;
  startedAt: string;
  lastSeenAt: string;
  stale: boolean;
  rssBytes: number;
  heapUsedBytes: number;
}

export interface ResourceWarning {
  key: WarningKey;
  level: 'warning' | 'critical';
  message: string;
}

export type WarningKey =
  | 'memory'
  | 'disk'
  | 'cpu'
  | 'db_connections'
  | 'queue_backlog'
  | 'failed_jobs'
  | 'worker_down'
  | 'server_errors'
  | 'email_bounces'
  | 'email_complaints';

export interface ResourceSnapshot {
  at: string;
  host: {
    hostname: string;
    cpuCount: number;
    loadAverage: [number, number, number];
    memoryTotalBytes: number;
    memoryAvailableBytes: number;
    uptimeSeconds: number;
  };
  /** The process taking the snapshot (the API in the portal, the worker in alerts). */
  process: {
    kind: 'api' | 'worker';
    rssBytes: number;
    heapUsedBytes: number;
    uptimeSeconds: number;
  };
  disk: { path: string; totalBytes: number; availableBytes: number } | null;
  database: {
    connections: number;
    activeConnections: number;
    maxConnections: number;
    sizeBytes: number;
    pool: { total: number; idle: number; waiting: number } | null;
  };
  queues: QueueStat[];
  failedJobsLastHour: number;
  workers: WorkerStat[];
  email: {
    provider: string;
    sentLastHour: number;
    sent24h: number;
    hardBounced24h: number;
    complained24h: number;
    status: 'ok' | 'degraded' | 'idle';
  };
  errorsLastHour: number;
  warnings: ResourceWarning[];
}

/** Thresholds: documented in docs/PERFORMANCE_STRATEGY.md (resource warnings). */
export const THRESHOLDS = {
  memoryAvailableWarn: 0.15,
  memoryAvailableCritical: 0.05,
  diskUsedWarn: 0.85,
  diskUsedCritical: 0.95,
  /** 5-minute load average per CPU. */
  loadPerCpuWarn: 2,
  dbConnectionsWarn: 0.8,
  /** A job ready to run for this long means the workers are not keeping up. */
  queueOldestReadySeconds: 15 * 60,
  workerStaleSeconds: 120,
  /** Rates over the last 24 hours, once at least `minSent` were sent. */
  minSent: 200,
  hardBounceRate: 0.05,
  complaintRate: 0.001,
} as const;

export interface SnapshotOptions {
  processKind: 'api' | 'worker';
  provider: string;
  diskPath: string;
  pool?: { totalCount: number; idleCount: number; waitingCount: number };
  now?: number;
}

const toNumber = (v: unknown) => Number(v ?? 0) || 0;

/** The host's memory available to programs: MemAvailable on Linux, free memory elsewhere. */
async function availableMemory(): Promise<number> {
  if (process.platform === 'linux') {
    try {
      const { readFile } = await import('node:fs/promises');
      const match = /^MemAvailable:\s+(\d+) kB/m.exec(await readFile('/proc/meminfo', 'utf8'));
      if (match) return Number(match[1]) * 1024;
    } catch {
      // Fall through to os.freemem().
    }
  }
  return os.freemem();
}

export async function collectSnapshot(
  db: Database,
  options: SnapshotOptions,
): Promise<ResourceSnapshot> {
  const now = options.now ?? Date.now();
  const memory = process.memoryUsage();
  const load = os.loadavg() as [number, number, number];

  let disk: ResourceSnapshot['disk'] = null;
  try {
    const s = await statfs(options.diskPath);
    disk = {
      path: options.diskPath,
      totalBytes: s.blocks * s.bsize,
      availableBytes: s.bavail * s.bsize,
    };
  } catch {
    disk = null;
  }

  const [connections] = (
    await db.execute<{ total: string; active: string; max: string; size: string }>(sql`
      select count(*) as total,
             -- Other roles' state is hidden without pg_read_all_stats: count ours.
             count(*) filter (where state = 'active' and usename = current_user) as active,
             current_setting('max_connections') as max,
             -- An estimate from the planner's page counts: pg_database_size()
             -- stats every file and took seconds on a busy disk.
             (select sum(relpages)::bigint * current_setting('block_size')::bigint
                from pg_class) as size
      from pg_stat_activity where datname = current_database()`)
  ).rows;

  // Counters pg-boss keeps per queue (refreshed by its supervisor).
  const queues = (
    await db.execute<{
      name: string;
      queued: number;
      active: number;
      failed: number;
      oldest: number;
    }>(sql`
      select name, coalesce(queued_count, 0) as queued, coalesce(active_count, 0) as active,
             coalesce(failed_count, 0) as failed, coalesce(ready_oldest_seconds, 0) as oldest
      from pgboss.queue order by name`)
  ).rows.map((q): QueueStat => ({
    name: q.name,
    queued: toNumber(q.queued),
    active: toNumber(q.active),
    failed: toNumber(q.failed),
    oldestReadySeconds: toNumber(q.oldest),
  }));

  const [failedJobs] = (
    await db.execute<{ n: string }>(sql`
      select count(*) as n from pgboss.job
      where state = 'failed' and completed_on > now() - interval '1 hour'`)
  ).rows;

  const workers = (
    await db.execute<{
      id: string;
      host: string;
      pid: number;
      version: string | null;
      started_at: Date;
      last_seen_at: Date;
      rss_bytes: string;
      heap_used_bytes: string;
    }>(sql`
      -- A worker that stopped is shown as not responding for 15 minutes, then
      -- dropped; worker_down still fires when none is fresh (rows go after a day).
      select id, host, pid, version, started_at, last_seen_at, rss_bytes, heap_used_bytes
      from worker_heartbeats where last_seen_at > now() - interval '15 minutes'
      order by last_seen_at desc limit 20`)
  ).rows.map((w): WorkerStat => ({
    id: w.id,
    host: w.host,
    pid: w.pid,
    version: w.version,
    startedAt: new Date(w.started_at).toISOString(),
    lastSeenAt: new Date(w.last_seen_at).toISOString(),
    stale: now - new Date(w.last_seen_at).getTime() > THRESHOLDS.workerStaleSeconds * 1000,
    rssBytes: toNumber(w.rss_bytes),
    heapUsedBytes: toNumber(w.heap_used_bytes),
  }));

  const [hour] = (
    await db.execute<{ sent: string }>(sql`select sent from app_platform_sending_health(60)`)
  ).rows;
  const [day] = (
    await db.execute<{ sent: string; bounced: string; complained: string }>(
      sql`select sent, bounced, complained from app_platform_sending_health(1440)`,
    )
  ).rows;
  const [errors] = (await db.execute<{ n: string }>(sql`select app_platform_error_count(60) as n`))
    .rows;

  const sent24h = toNumber(day?.sent);
  const hardBounced24h = toNumber(day?.bounced);
  const complained24h = toNumber(day?.complained);
  const sentLastHour = toNumber(hour?.sent);
  const failedJobsLastHour = toNumber(failedJobs?.n);

  const snapshot: ResourceSnapshot = {
    at: new Date(now).toISOString(),
    host: {
      hostname: os.hostname(),
      cpuCount: os.cpus().length || 1,
      loadAverage: load,
      memoryTotalBytes: os.totalmem(),
      memoryAvailableBytes: await availableMemory(),
      uptimeSeconds: Math.round(os.uptime()),
    },
    process: {
      kind: options.processKind,
      rssBytes: memory.rss,
      heapUsedBytes: memory.heapUsed,
      uptimeSeconds: Math.round(process.uptime()),
    },
    disk,
    database: {
      connections: toNumber(connections?.total),
      activeConnections: toNumber(connections?.active),
      maxConnections: toNumber(connections?.max),
      sizeBytes: toNumber(connections?.size),
      pool: options.pool
        ? {
            total: options.pool.totalCount,
            idle: options.pool.idleCount,
            waiting: options.pool.waitingCount,
          }
        : null,
    },
    queues,
    failedJobsLastHour,
    workers,
    email: {
      provider: options.provider,
      sentLastHour,
      sent24h,
      hardBounced24h,
      complained24h,
      status: 'ok',
    },
    errorsLastHour: toNumber(errors?.n),
    warnings: [],
  };
  snapshot.warnings = assessWarnings(snapshot);
  snapshot.email.status = snapshot.warnings.some((w) => w.key.startsWith('email_'))
    ? 'degraded'
    : sent24h === 0
      ? 'idle'
      : 'ok';
  return snapshot;
}

const pct = (n: number) => `${Math.round(n * 100)}%`;
const gb = (n: number) => `${(n / 1024 ** 3).toFixed(1)} GB`;

/** Warnings for a snapshot. Pure, so the thresholds are tested directly. */
export function assessWarnings(s: ResourceSnapshot): ResourceWarning[] {
  const out: ResourceWarning[] = [];
  const t = THRESHOLDS;

  if (s.host.memoryTotalBytes > 0) {
    const available = s.host.memoryAvailableBytes / s.host.memoryTotalBytes;
    if (available < t.memoryAvailableWarn) {
      out.push({
        key: 'memory',
        level: available < t.memoryAvailableCritical ? 'critical' : 'warning',
        message: `Only ${pct(available)} of the server's memory is available (${gb(s.host.memoryAvailableBytes)} of ${gb(s.host.memoryTotalBytes)}).`,
      });
    }
  }
  if (s.disk && s.disk.totalBytes > 0) {
    const used = 1 - s.disk.availableBytes / s.disk.totalBytes;
    if (used > t.diskUsedWarn) {
      out.push({
        key: 'disk',
        level: used > t.diskUsedCritical ? 'critical' : 'warning',
        message: `The disk is ${pct(used)} full (${gb(s.disk.availableBytes)} left).`,
      });
    }
  }
  const loadPerCpu = s.host.loadAverage[1] / s.host.cpuCount;
  if (loadPerCpu > t.loadPerCpuWarn) {
    out.push({
      key: 'cpu',
      level: 'warning',
      message: `The 5-minute load average is ${s.host.loadAverage[1].toFixed(1)} on ${s.host.cpuCount} CPU(s).`,
    });
  }
  if (s.database.maxConnections > 0) {
    const used = s.database.connections / s.database.maxConnections;
    if (used > t.dbConnectionsWarn) {
      out.push({
        key: 'db_connections',
        level: used >= 0.95 ? 'critical' : 'warning',
        message: `${s.database.connections} of ${s.database.maxConnections} database connections are in use.`,
      });
    }
  }
  const backlog = s.queues.filter(
    (q) => q.queued > 0 && q.oldestReadySeconds > t.queueOldestReadySeconds,
  );
  if (backlog.length > 0) {
    out.push({
      key: 'queue_backlog',
      level: 'warning',
      message: `Jobs have waited over ${t.queueOldestReadySeconds / 60} minutes in: ${backlog.map((q) => q.name).join(', ')}.`,
    });
  }
  if (s.failedJobsLastHour > 0) {
    out.push({
      key: 'failed_jobs',
      level: 'warning',
      message: `${s.failedJobsLastHour} background job(s) failed for good in the last hour.`,
    });
  }
  if (!s.workers.some((w) => !w.stale)) {
    out.push({
      key: 'worker_down',
      level: 'critical',
      message: 'No background worker has reported in the last two minutes: nothing is being sent.',
    });
  }
  if (s.errorsLastHour > 0) {
    out.push({
      key: 'server_errors',
      level: 'warning',
      message: `${s.errorsLastHour} server error(s) were recorded in the last hour.`,
    });
  }
  if (s.email.sent24h >= t.minSent) {
    const bounceRate = s.email.hardBounced24h / s.email.sent24h;
    if (bounceRate > t.hardBounceRate) {
      out.push({
        key: 'email_bounces',
        level: 'warning',
        message: `${(bounceRate * 100).toFixed(1)}% of the last day's messages hard-bounced.`,
      });
    }
    const complaintRate = s.email.complained24h / s.email.sent24h;
    if (complaintRate > t.complaintRate) {
      out.push({
        key: 'email_complaints',
        level: 'warning',
        message: `${(complaintRate * 100).toFixed(2)}% of the last day's messages drew a spam complaint.`,
      });
    }
  }
  return out;
}
