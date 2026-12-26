import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { PageHeader } from '../../components/ui/PageHeader';
import { Spinner } from '../../components/ui/Spinner';
import { timeAgo } from '../../lib/time';
import { AdminError } from './AdminLayout';
import { useErrors, useMonitoring } from './api';
import { formatBytes, formatDate, formatDuration, Meter, number, Stat } from './shared';

const EMAIL_TONE = { ok: 'success', degraded: 'warning', idle: 'neutral' } as const;

export default function MonitoringPage() {
  const monitoring = useMonitoring();
  const errors = useErrors();
  const s = monitoring.data;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Monitoring"
        description={
          s
            ? `Host ${s.host.hostname} · refreshed every 15 seconds · last at ${new Date(s.at).toLocaleTimeString('en-ZA')}`
            : 'Resources, queues, workers and sending.'
        }
      />
      {monitoring.isError && <AdminError error={monitoring.error} />}
      {monitoring.isPending && <Spinner label="Loading" />}
      {s && (
        <>
          {s.warnings.length === 0 ? (
            <Alert tone="success">No resource warnings.</Alert>
          ) : (
            <Alert tone={s.warnings.some((w) => w.level === 'critical') ? 'danger' : 'warning'}>
              <ul className="list-disc pl-5">
                {s.warnings.map((w) => (
                  <li key={w.key}>
                    <span className="font-medium">
                      {w.level === 'critical' ? 'Critical' : 'Warning'}:
                    </span>{' '}
                    {w.message}
                  </li>
                ))}
              </ul>
            </Alert>
          )}

          <section className="grid gap-4 rounded-lg border border-ink-200 bg-white p-4 md:grid-cols-2">
            <h2 className="text-sm font-semibold text-ink-900 md:col-span-2">Server</h2>
            <Meter
              label="Memory in use"
              used={s.host.memoryTotalBytes - s.host.memoryAvailableBytes}
              total={s.host.memoryTotalBytes}
              detail={`${formatBytes(s.host.memoryAvailableBytes)} free of ${formatBytes(s.host.memoryTotalBytes)}`}
            />
            {s.disk ? (
              <Meter
                label={`Disk (${s.disk.path})`}
                used={s.disk.totalBytes - s.disk.availableBytes}
                total={s.disk.totalBytes}
                detail={`${formatBytes(s.disk.availableBytes)} free of ${formatBytes(s.disk.totalBytes)}`}
              />
            ) : (
              <p className="text-sm text-ink-500">Disk usage is not available.</p>
            )}
            <Meter
              label="CPU load (5 min)"
              used={s.host.loadAverage[1]}
              total={s.host.cpuCount * 2}
              detail={`${s.host.loadAverage.map((l) => l.toFixed(2)).join(' / ')} on ${s.host.cpuCount} CPU(s)`}
            />
            <Meter
              label="Database connections"
              used={s.database.connections}
              total={s.database.maxConnections}
              detail={`${s.database.connections} of ${s.database.maxConnections} (${s.database.activeConnections} busy for Mailora)`}
            />
            <p className="text-sm text-ink-600">
              API process: {formatBytes(s.process.rssBytes)} memory, up{' '}
              {formatDuration(s.process.uptimeSeconds)}
              {s.database.pool &&
                ` · pool ${s.database.pool.total} open, ${s.database.pool.idle} idle, ${s.database.pool.waiting} waiting`}
            </p>
            <p className="text-sm text-ink-600">
              Database about {formatBytes(s.database.sizeBytes)} · server up{' '}
              {formatDuration(s.host.uptimeSeconds)}
            </p>
          </section>

          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <Stat
              label="Email provider"
              value={<Badge tone={EMAIL_TONE[s.email.status]}>{s.email.status}</Badge>}
              hint={s.email.provider.toUpperCase()}
            />
            <Stat
              label="Sent, last hour"
              value={number(s.email.sentLastHour)}
              hint={`${number(s.email.sent24h)} in 24 h`}
            />
            <Stat label="Failed jobs, last hour" value={number(s.failedJobsLastHour)} />
            <Stat label="Server errors, last hour" value={number(s.errorsLastHour)} />
          </div>

          <section className="rounded-lg border border-ink-200 bg-white p-4">
            <h2 className="text-sm font-semibold text-ink-900">Workers</h2>
            {s.workers.length === 0 ? (
              <p className="mt-2 text-sm text-danger-700">
                No worker has reported in. Campaigns, emails and automations are not being
                processed.
              </p>
            ) : (
              <table className="mt-2 w-full text-left text-sm">
                <thead className="text-xs text-ink-500">
                  <tr>
                    <th className="px-2 py-1 first:pl-0 last:pr-0 font-medium">Worker</th>
                    <th className="px-2 py-1 first:pl-0 last:pr-0 font-medium">Status</th>
                    <th className="px-2 py-1 first:pl-0 last:pr-0 font-medium">Memory</th>
                    <th className="px-2 py-1 first:pl-0 last:pr-0 font-medium">Last seen</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink-100">
                  {s.workers.map((w) => (
                    <tr key={w.id}>
                      <td className="px-2 py-1.5 first:pl-0 last:pr-0">{w.id}</td>
                      <td className="px-2 py-1.5 first:pl-0 last:pr-0">
                        <Badge tone={w.stale ? 'danger' : 'success'}>
                          {w.stale ? 'not responding' : 'running'}
                        </Badge>
                      </td>
                      <td className="px-2 py-1.5 first:pl-0 last:pr-0 tabular-nums">
                        {formatBytes(w.rssBytes)}
                      </td>
                      <td className="px-2 py-1.5 first:pl-0 last:pr-0">{timeAgo(w.lastSeenAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <section className="rounded-lg border border-ink-200 bg-white p-4">
            <h2 className="text-sm font-semibold text-ink-900">Job queues</h2>
            <table className="mt-2 w-full text-left text-sm">
              <thead className="text-xs text-ink-500">
                <tr>
                  <th className="px-2 py-1 first:pl-0 last:pr-0 font-medium">Queue</th>
                  <th className="px-2 py-1 first:pl-0 last:pr-0 text-right font-medium">Waiting</th>
                  <th className="px-2 py-1 first:pl-0 last:pr-0 text-right font-medium">Running</th>
                  <th className="px-2 py-1 first:pl-0 last:pr-0 text-right font-medium">
                    Failed (kept)
                  </th>
                  <th className="px-2 py-1 first:pl-0 last:pr-0 text-right font-medium">
                    Oldest waiting
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-100 tabular-nums">
                {s.queues.map((q) => (
                  <tr key={q.name}>
                    <td className="px-2 py-1.5 first:pl-0 last:pr-0">{q.name}</td>
                    <td className="px-2 py-1.5 first:pl-0 last:pr-0 text-right">
                      {number(q.queued)}
                    </td>
                    <td className="px-2 py-1.5 first:pl-0 last:pr-0 text-right">
                      {number(q.active)}
                    </td>
                    <td className="px-2 py-1.5 first:pl-0 last:pr-0 text-right">
                      {number(q.failed)}
                    </td>
                    <td className="px-2 py-1.5 first:pl-0 last:pr-0 text-right">
                      {q.queued > 0 ? formatDuration(q.oldestReadySeconds) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}

      <section className="rounded-lg border border-ink-200 bg-white p-4">
        <h2 className="text-sm font-semibold text-ink-900">Recent server errors</h2>
        <p className="text-xs text-ink-500">Kept for 14 days. Details are in the server logs.</p>
        {errors.data && errors.data.data.length === 0 && (
          <p className="mt-2 text-sm text-ink-500">None.</p>
        )}
        {errors.data && errors.data.data.length > 0 && (
          <table className="mt-2 w-full text-left text-sm">
            <thead className="text-xs text-ink-500">
              <tr>
                <th className="px-2 py-1 first:pl-0 last:pr-0 font-medium">When</th>
                <th className="px-2 py-1 first:pl-0 last:pr-0 font-medium">Source</th>
                <th className="px-2 py-1 first:pl-0 last:pr-0 font-medium">Error</th>
                <th className="px-2 py-1 first:pl-0 last:pr-0 font-medium">Where</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ink-100">
              {errors.data.data.map((e) => (
                <tr key={e.id}>
                  <td className="px-2 py-1.5 first:pl-0 last:pr-0 whitespace-nowrap">
                    {formatDate(e.occurredAt)}
                  </td>
                  <td className="px-2 py-1.5 first:pl-0 last:pr-0">{e.source}</td>
                  <td className="px-2 py-1.5 first:pl-0 last:pr-0">
                    <code className="text-xs">{e.code}</code>
                    {e.message && <span className="text-ink-600"> {e.message}</span>}
                  </td>
                  <td className="px-2 py-1.5 first:pl-0 last:pr-0 text-ink-600">
                    {e.route ?? '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
