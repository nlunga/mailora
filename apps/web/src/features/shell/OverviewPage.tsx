import { useState } from 'react';
import { Link } from 'react-router';
import { formatRevenue, type AnalyticsActivity, type AnalyticsOverview } from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Card } from '../../components/ui/Card';
import { PageHeader } from '../../components/ui/PageHeader';
import { Spinner } from '../../components/ui/Spinner';
import { timeAgo } from '../../lib/time';
import { useCan, useSession } from '../auth/session';
import { useAnalyticsOverview } from '../analytics/api';
import {
  delta,
  ESTIMATE_NOTE,
  KpiTile,
  numberFormat,
  percent,
  PerformanceTable,
  RangePicker,
} from '../analytics/parts';
import { presetRange, rangeLabel } from '../analytics/range';
import { TrendChart } from '../analytics/TrendChart';

/** Organisations a platform administrator suspended (ADR-0017): say so, rather than hide them. */
function SuspendedNotices() {
  const me = useSession();
  return (
    <>
      {me.suspendedOrganisations?.map((s) => (
        <Alert key={s.id} tone="warning">
          <span className="font-medium">{s.name} is suspended.</span> A Mailora administrator has
          paused this organisation: sending and its forms are stopped, and nothing has been deleted.
          Contact support to have it reactivated.
        </Alert>
      ))}
    </>
  );
}

export default function OverviewPage() {
  const me = useSession();
  const org = me.activeOrganisation;
  const firstName = me.user.name.split(' ')[0];

  if (!org) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title={`Welcome, ${firstName}`} />
        <SuspendedNotices />
        <Card className="p-8 text-center">
          <h2 className="text-base font-semibold text-ink-900">You are not in an organisation</h2>
          <p className="mx-auto mt-1 max-w-sm text-sm text-ink-500">
            Create an organisation to start managing audiences and campaigns, or ask a colleague to
            invite you.
          </p>
          <Link
            to="/app/organisations/new"
            className="mt-5 inline-flex h-10 items-center rounded-md bg-brand-600 px-4 text-sm font-medium text-white shadow-xs hover:bg-brand-700"
          >
            Create organisation
          </Link>
        </Card>
      </div>
    );
  }
  return (
    <>
      {me.suspendedOrganisations && (
        <div className="mb-6">
          <SuspendedNotices />
        </div>
      )}
      <Dashboard firstName={firstName ?? ''} orgName={org.name} />
    </>
  );
}

function Dashboard({ firstName, orgName }: { firstName: string; orgName: string }) {
  const canRead = useCan('analytics:read');
  const [range, setRange] = useState({ ...presetRange(30), preset: '30' });
  const overview = useAnalyticsOverview(range, canRead);
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={`Welcome, ${firstName}`}
        description={`You're working in ${orgName}.`}
        actions={canRead ? <RangePicker value={range} onChange={setRange} /> : undefined}
      />
      {!canRead && (
        <Alert tone="info">
          Your role does not include reports. Ask an admin if you need them.
        </Alert>
      )}
      {canRead && overview.isPending && (
        <div className="flex justify-center py-12 text-ink-500">
          <Spinner className="size-5" label="Loading your figures" />
        </div>
      )}
      {overview.isError && <Alert tone="danger">{overview.error.message}</Alert>}
      {overview.data && <Figures data={overview.data} />}
    </div>
  );
}

function Figures({ data }: { data: AnalyticsOverview }) {
  const { current: c, previous: p } = data;
  const nothingYet = c.sent === 0 && p.sent === 0 && data.contacts.total === 0;
  return (
    <>
      <p className="-mt-3 text-sm text-ink-500">
        {rangeLabel(c)}, compared with {rangeLabel(p)}. Rates are for campaigns that started in each
        period.{' '}
        {data.refreshedAt && (
          <>Figures as of {timeAgo(data.refreshedAt)}; they refresh every few minutes.</>
        )}
      </p>
      {nothingYet && (
        <Card className="p-6">
          <h2 className="text-base font-semibold text-ink-900">Nothing to report yet</h2>
          <p className="mt-1 text-sm text-ink-500">
            Add contacts and send your first campaign; its opens, clicks and unsubscribes will
            appear here.
          </p>
          <div className="mt-4 flex gap-3 text-sm">
            <Link to="/app/contacts" className="font-medium text-brand-700 hover:underline">
              Add contacts
            </Link>
            <Link to="/app/campaigns" className="font-medium text-brand-700 hover:underline">
              Create a campaign
            </Link>
          </div>
        </Card>
      )}
      <section aria-label="Key figures" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <KpiTile
          label="Emails sent"
          value={numberFormat.format(c.sent)}
          change={delta(c.sent, p.sent, 'count')}
          hint={`${numberFormat.format(c.campaignsSent)} campaigns`}
        />
        <KpiTile
          label="Open rate (estimated)"
          value={percent(c.rates.openRate)}
          change={delta(c.rates.openRate, p.rates.openRate, 'rate')}
        />
        <KpiTile
          label="Click rate (estimated)"
          value={percent(c.rates.clickRate)}
          change={delta(c.rates.clickRate, p.rates.clickRate, 'rate')}
        />
        <KpiTile
          label="Active subscribers"
          value={numberFormat.format(data.contacts.activeSubscribers)}
          change={null}
          noChangeText="As of now"
          hint={`${numberFormat.format(c.newSubscriptions)} subscribed · ${numberFormat.format(
            c.unsubscribedContacts,
          )} unsubscribed in this period`}
        />
        <KpiTile
          label="Bounce rate"
          value={percent(c.rates.bounceRate)}
          change={delta(c.rates.bounceRate, p.rates.bounceRate, 'rate')}
          goodWhen="down"
        />
        <KpiTile
          label="Unsubscribe rate"
          value={percent(c.rates.unsubscribeRate)}
          change={delta(c.rates.unsubscribeRate, p.rates.unsubscribeRate, 'rate')}
          goodWhen="down"
        />
        <KpiTile
          label="Complaint rate"
          value={percent(c.rates.complaintRate)}
          change={delta(c.rates.complaintRate, p.rates.complaintRate, 'rate')}
          goodWhen="down"
        />
        <KpiTile
          label="Contacts"
          value={numberFormat.format(data.contacts.total)}
          change={null}
          noChangeText="As of now"
          hint={`${numberFormat.format(c.newContacts)} added in this period`}
        />
      </section>
      {(data.revenue.current.orders > 0 || data.revenue.previous.orders > 0) && (
        <section
          aria-label="Orders and revenue"
          className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3"
        >
          <KpiTile
            label="Orders"
            value={numberFormat.format(data.revenue.current.orders)}
            change={delta(data.revenue.current.orders, data.revenue.previous.orders, 'count')}
            hint="Sent to Mailora by your shop"
          />
          <KpiTile
            label="Revenue"
            value={formatRevenue(data.revenue.current.revenue)}
            change={null}
            noChangeText={`Previous period: ${formatRevenue(data.revenue.previous.revenue)}`}
          />
          <KpiTile
            label="Revenue from campaigns"
            value={formatRevenue(data.revenue.current.attributedRevenue)}
            change={null}
            noChangeText={`${numberFormat.format(data.revenue.current.attributedOrders)} orders within 5 days of a click`}
          />
        </section>
      )}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <TrendChart
            title="Emails sent"
            kind="bars"
            days={data.days}
            series={[{ key: 'sent', label: 'Sent' }]}
          />
        </Card>
        <Card className="p-5">
          <TrendChart
            title="People who opened and clicked"
            kind="lines"
            days={data.days}
            series={[
              { key: 'humanOpens', label: 'Opened' },
              { key: 'humanClicks', label: 'Clicked' },
            ]}
          />
          <p className="mt-2 text-xs text-ink-500">{ESTIMATE_NOTE}</p>
        </Card>
      </div>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <Card className="overflow-hidden">
          <div className="flex items-center justify-between border-b border-ink-100 px-5 py-4">
            <h2 className="text-base font-semibold text-ink-900">Campaigns in this period</h2>
            <Link
              to="/app/analytics"
              className="text-sm font-medium text-brand-700 hover:underline"
            >
              All reports
            </Link>
          </div>
          {data.campaigns.length === 0 ? (
            <p className="px-5 py-6 text-sm text-ink-500">No campaigns were sent in this period.</p>
          ) : (
            <PerformanceTable rows={data.campaigns} />
          )}
        </Card>
        <Card className="overflow-hidden">
          <h2 className="border-b border-ink-100 px-5 py-4 text-base font-semibold text-ink-900">
            Recent activity
          </h2>
          {data.activity.length === 0 ? (
            <p className="px-5 py-6 text-sm text-ink-500">Nothing has happened yet.</p>
          ) : (
            <ul className="divide-y divide-ink-100">
              {data.activity.map((a) => (
                <ActivityItem key={`${a.action}-${a.at}-${a.targetId}`} item={a} />
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}

function ActivityItem({ item }: { item: AnalyticsActivity }) {
  const target =
    item.targetType === 'campaign' && item.targetId
      ? `/app/campaigns/${item.targetId}`
      : item.targetType === 'sending_domain' && item.targetId
        ? `/app/deliverability/domains/${item.targetId}`
        : null;
  return (
    <li className="px-5 py-3 text-sm">
      <p className="text-ink-800">{item.label}</p>
      {item.name && (
        <p className="truncate text-ink-600">
          {target ? (
            <Link to={target} className="hover:text-brand-700 hover:underline">
              {item.name}
            </Link>
          ) : (
            item.name
          )}
        </p>
      )}
      <p className="text-xs text-ink-400">{timeAgo(item.at)}</p>
    </li>
  );
}
