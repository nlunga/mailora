import { describe, expect, it } from 'vitest';
import { assessWarnings, type ResourceSnapshot } from './monitoring.js';

const GB = 1024 ** 3;

function healthy(): ResourceSnapshot {
  return {
    at: new Date(0).toISOString(),
    host: {
      hostname: 'h',
      cpuCount: 2,
      loadAverage: [0.5, 0.5, 0.5],
      memoryTotalBytes: 2 * GB,
      memoryAvailableBytes: 1 * GB,
      uptimeSeconds: 1,
    },
    process: { kind: 'api', rssBytes: 1, heapUsedBytes: 1, uptimeSeconds: 1 },
    disk: { path: '/', totalBytes: 40 * GB, availableBytes: 20 * GB },
    database: {
      connections: 10,
      activeConnections: 1,
      maxConnections: 100,
      sizeBytes: 1,
      pool: null,
    },
    queues: [{ name: 'campaigns.deliver', queued: 3, active: 1, failed: 0, oldestReadySeconds: 5 }],
    failedJobsLastHour: 0,
    workers: [
      {
        id: 'w',
        host: 'h',
        pid: 1,
        version: null,
        startedAt: '',
        lastSeenAt: '',
        stale: false,
        rssBytes: 1,
        heapUsedBytes: 1,
      },
    ],
    email: {
      provider: 'smtp',
      sentLastHour: 0,
      sent24h: 1000,
      hardBounced24h: 10,
      complained24h: 0,
      status: 'ok',
    },
    errorsLastHour: 0,
    warnings: [],
  };
}

const keys = (s: ResourceSnapshot) => assessWarnings(s).map((w) => `${w.key}:${w.level}`);

describe('resource warnings', () => {
  it('says nothing when all is well', () => {
    expect(assessWarnings(healthy())).toEqual([]);
  });

  it('warns on memory at 15% available and is critical under 5%', () => {
    const s = healthy();
    s.host.memoryAvailableBytes = 0.16 * s.host.memoryTotalBytes;
    expect(keys(s)).toEqual([]);
    s.host.memoryAvailableBytes = 0.14 * s.host.memoryTotalBytes;
    expect(keys(s)).toEqual(['memory:warning']);
    s.host.memoryAvailableBytes = 0.04 * s.host.memoryTotalBytes;
    expect(keys(s)).toEqual(['memory:critical']);
  });

  it('warns on disk over 85% used and is critical over 95%', () => {
    const s = healthy();
    s.disk = { path: '/', totalBytes: 100, availableBytes: 16 };
    expect(keys(s)).toEqual([]);
    s.disk.availableBytes = 14;
    expect(keys(s)).toEqual(['disk:warning']);
    s.disk.availableBytes = 4;
    expect(keys(s)).toEqual(['disk:critical']);
    s.disk = null;
    expect(keys(s)).toEqual([]);
  });

  it('warns on load, connections, backlog, failures, errors and a missing worker', () => {
    const s = healthy();
    s.host.loadAverage = [9, 4.1, 1];
    s.database.connections = 81;
    s.queues[0]!.oldestReadySeconds = 15 * 60 + 1;
    s.failedJobsLastHour = 1;
    s.errorsLastHour = 2;
    s.workers[0]!.stale = true;
    expect(keys(s)).toEqual([
      'cpu:warning',
      'db_connections:warning',
      'queue_backlog:warning',
      'failed_jobs:warning',
      'worker_down:critical',
      'server_errors:warning',
    ]);
  });

  it('does not count a backlog on an empty queue or a load exactly at the limit', () => {
    const s = healthy();
    s.host.loadAverage = [0, 4, 0];
    s.queues[0] = { ...s.queues[0]!, queued: 0, oldestReadySeconds: 9999 };
    expect(keys(s)).toEqual([]);
  });

  it('judges bounce and complaint rates only with enough mail sent', () => {
    const s = healthy();
    s.email.hardBounced24h = 51; // 5.1%
    s.email.complained24h = 2; // 0.2%
    expect(keys(s)).toEqual(['email_bounces:warning', 'email_complaints:warning']);
    s.email.sent24h = 199;
    expect(keys(s)).toEqual([]);
    s.email.sent24h = 1000;
    s.email.hardBounced24h = 50;
    s.email.complained24h = 1;
    expect(keys(s)).toEqual([]);
  });
});
