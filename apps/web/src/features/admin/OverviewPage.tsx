import { Link } from 'react-router';
import { Alert } from '../../components/ui/Alert';
import { PageHeader } from '../../components/ui/PageHeader';
import { Spinner } from '../../components/ui/Spinner';
import { AdminError } from './AdminLayout';
import { useMonitoring, useOverview, useSending } from './api';
import { number, Stat } from './shared';

function SendingChart() {
  const sending = useSending();
  if (!sending.data) return null;
  const { hourly, last24h } = sending.data;
  const max = Math.max(1, ...hourly.map((h) => h.sent));
  return (
    <section className="rounded-lg border border-ink-200 bg-white p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-ink-900">Sending, last 24 hours</h2>
        <p className="text-sm text-ink-500">
          {number(last24h.sent)} sent · {number(last24h.bounced)} bounced ·{' '}
          {number(last24h.complained)} complaints
        </p>
      </div>
      {hourly.length === 0 ? (
        <p className="mt-4 text-sm text-ink-500">Nothing sent in the last 24 hours.</p>
      ) : (
        <div
          className="mt-4 flex h-28 items-end gap-1"
          role="img"
          aria-label="Messages sent per hour"
        >
          {hourly.map((h) => (
            <div
              key={h.hour}
              title={`${new Date(h.hour).toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit' })}: ${number(h.sent)}`}
              className="flex-1 rounded-t bg-brand-500"
              style={{ height: `${Math.max(4, (h.sent / max) * 100)}%` }}
            />
          ))}
        </div>
      )}
      {sending.data.sendingNow.length > 0 && (
        <div className="mt-4">
          <h3 className="text-xs font-medium tracking-wide text-ink-500 uppercase">In progress</h3>
          <ul className="mt-2 divide-y divide-ink-100 text-sm">
            {sending.data.sendingNow.map((c) => (
              <li key={c.campaignId} className="flex justify-between gap-2 py-1.5">
                <Link
                  to={`/admin/organisations/${c.organisationId}`}
                  className="text-brand-700 hover:underline"
                >
                  {c.organisationName}
                </Link>
                <span className="text-ink-500">
                  {c.status}
                  {c.pauseCause ? ` (${c.pauseCause.replace('_', ' ')})` : ''}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

export default function OverviewPage() {
  const overview = useOverview();
  const monitoring = useMonitoring();
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Overview" description="The platform at a glance." />
      {monitoring.data && monitoring.data.warnings.length > 0 && (
        <Alert
          tone={monitoring.data.warnings.some((w) => w.level === 'critical') ? 'danger' : 'warning'}
        >
          <p className="font-medium">
            {monitoring.data.warnings.length} resource warning
            {monitoring.data.warnings.length === 1 ? '' : 's'}
          </p>
          <ul className="mt-1 list-disc pl-5">
            {monitoring.data.warnings.map((w) => (
              <li key={w.key}>{w.message}</li>
            ))}
          </ul>
          <Link to="/admin/monitoring" className="mt-1 inline-block font-medium underline">
            Open the monitor
          </Link>
        </Alert>
      )}
      {overview.isError && <AdminError error={overview.error} />}
      {overview.isPending && <Spinner label="Loading" />}
      {overview.data && (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <Stat
            label="Organisations"
            value={number(overview.data.organisations.active)}
            hint={`${number(overview.data.organisations.suspended)} suspended`}
          />
          <Stat
            label="Users"
            value={number(overview.data.users.total)}
            hint={`${number(overview.data.users.newLast7Days)} new this week · ${number(overview.data.users.locked)} locked`}
          />
          <Stat label="Contacts (estimate)" value={number(overview.data.contactsEstimate)} />
          <Stat
            label="Paid subscriptions"
            value={number(
              Object.entries(overview.data.plans)
                .filter(([k]) => k !== 'free')
                .reduce((n, [, v]) => n + v, 0),
            )}
            hint={`${number(overview.data.pastDue)} past due · ${number(overview.data.errorsLast24h)} errors in 24 h`}
          />
        </div>
      )}
      <SendingChart />
    </div>
  );
}
