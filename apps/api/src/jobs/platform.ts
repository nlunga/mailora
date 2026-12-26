/**
 * Platform jobs (ADR-0017): the worker's heartbeat, and the five-minute
 * monitor that emails administrators about new resource warnings.
 */
import os from 'node:os';
import { sql } from 'drizzle-orm';
import type { Database, Executor } from '../db/client.js';
import { workerHeartbeats } from '../db/schema/index.js';
import { collectSnapshot } from '../modules/admin/monitoring.js';
import { QUEUES, type JobSender, type PlatformEmailJob } from './queue.js';
import { transactionExecutor } from './tx-executor.js';

/** Each warning is emailed at most this often while it lasts. */
export const ALERT_REPEAT_HOURS = 6;
/** Server errors are kept this long. */
export const PLATFORM_ERROR_RETENTION_DAYS = 14;

export interface HeartbeatInfo {
  id: string;
  startedAt: Date;
  version: string | null;
}

export function newHeartbeatInfo(version: string | null): HeartbeatInfo {
  return { id: `${os.hostname()}:${process.pid}`, startedAt: new Date(), version };
}

export async function writeHeartbeat(db: Database, info: HeartbeatInfo): Promise<void> {
  const memory = process.memoryUsage();
  const values = {
    host: os.hostname(),
    pid: process.pid,
    version: info.version,
    startedAt: info.startedAt,
    lastSeenAt: new Date(),
    rssBytes: memory.rss,
    heapUsedBytes: memory.heapUsed,
    hostMemoryTotal: os.totalmem(),
    hostMemoryFree: os.freemem(),
    loadAverage: os.loadavg()[0] ?? 0,
    cpuCount: os.cpus().length || 1,
  };
  await db
    .insert(workerHeartbeats)
    .values({ id: info.id, ...values })
    .onConflictDoUpdate({ target: workerHeartbeats.id, set: values });
}

/** Remove this worker's row on a clean shutdown, so it does not show as stale. */
export async function clearHeartbeat(db: Database, info: HeartbeatInfo): Promise<void> {
  await db.execute(sql`delete from worker_heartbeats where id = ${info.id}`);
}

export interface MonitorDeps {
  db: Database;
  jobs: JobSender;
  provider: string;
  diskPath: string;
}

export interface MonitorOutcome {
  warnings: number;
  alerted: number;
  purged: number;
}

/**
 * The warnings to email now: one slot per warning and level, each sent at
 * most every ALERT_REPEAT_HOURS. A warning that turns critical is sent at
 * once; a critical one sent recently also covers its warning.
 */
export async function claimAlertSlots<W extends { key: string; level: string }>(
  db: Executor,
  warnings: W[],
): Promise<W[]> {
  const slot = (w: W) => `${w.key}:${w.level}`;
  const due = new Set(
    (
      await db.execute<{ key: string }>(sql`
        insert into platform_alert_state (key, last_sent_at)
        select k, now() from json_array_elements_text(${JSON.stringify(warnings.map(slot))}::json) as k
        where not (k like '%:warning' and exists (
          select 1 from platform_alert_state c
          where c.key = left(k, -length(':warning')) || ':critical'
            and c.last_sent_at >= now() - make_interval(hours => ${ALERT_REPEAT_HOURS})))
        on conflict (key) do update set last_sent_at = now()
        where platform_alert_state.last_sent_at
              < now() - make_interval(hours => ${ALERT_REPEAT_HOURS})
        returning key`)
    ).rows.map((r) => r.key),
  );
  return warnings.filter((w) => due.has(slot(w)));
}

export async function handlePlatformMonitor(deps: MonitorDeps): Promise<MonitorOutcome> {
  const snapshot = await collectSnapshot(deps.db, {
    processKind: 'worker',
    provider: deps.provider,
    diskPath: deps.diskPath,
  });
  const [purge] = (
    await deps.db.execute<{ n: number }>(
      sql`select app_purge_platform(${PLATFORM_ERROR_RETENTION_DAYS}) as n`,
    )
  ).rows;

  let alerted = 0;
  if (snapshot.warnings.length > 0) {
    // Claimed in the transaction that queues the email, so a failed send does
    // not silence the warning for the repeat window.
    alerted = await deps.db.transaction(async (tx) => {
      const alerts = await claimAlertSlots(tx, snapshot.warnings);
      if (alerts.length === 0) return 0;
      const job: PlatformEmailJob = { kind: 'platform-alert', alerts };
      await deps.jobs.send(QUEUES.platformEmail.name, job, { db: transactionExecutor(tx) });
      return alerts.length;
    });
  }
  return { warnings: snapshot.warnings.length, alerted, purged: Number(purge?.n ?? 0) };
}

/** How often each worker reports in. */
export const HEARTBEAT_SECONDS = 30;
