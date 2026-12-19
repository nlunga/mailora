import { useState } from 'react';
import {
  ANALYTICS_LIMITS,
  type CampaignPerformanceRow,
  type EngagementRates,
} from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Card } from '../../components/ui/Card';
import { PageHeader } from '../../components/ui/PageHeader';
import { Spinner } from '../../components/ui/Spinner';
import { exportUrls, useAudienceReport, useCampaignPerformance } from './api';
import { ESTIMATE_NOTE, numberFormat, percent, PerformanceTable, RangePicker } from './parts';
import { presetRange, rangeLabel } from './range';

const exportLink =
  'inline-flex h-10 items-center rounded-md border border-ink-200 bg-white px-4 text-sm font-medium text-ink-800 shadow-xs hover:bg-ink-50';

export default function AnalyticsPage() {
  const [range, setRange] = useState({ ...presetRange(30), preset: '30' });
  const [selected, setSelected] = useState<string[]>([]);
  const campaigns = useCampaignPerformance(range);
  const audiences = useAudienceReport(range);
  const toggle = (id: string) =>
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const compared = (campaigns.data ?? []).filter((c) => selected.includes(c.id));

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Reports"
        description="How your campaigns and audiences performed. Mailora measures what recipients' mail apps report back; it cannot see inbox placement."
        actions={
          <RangePicker
            value={range}
            onChange={(r) => {
              setRange(r);
              setSelected([]);
            }}
          />
        }
      />
      <p className="-mt-3 text-sm text-ink-500">
        Campaigns that started sending {rangeLabel(range)}. {ESTIMATE_NOTE}
      </p>

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink-100 px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-ink-900">Campaign performance</h2>
            <p className="mt-0.5 text-sm text-ink-500">
              Tick up to {ANALYTICS_LIMITS.compareMax} campaigns to compare them side by side.
            </p>
          </div>
          <a href={exportUrls.campaigns(range)} download className={exportLink}>
            Export CSV
          </a>
        </div>
        {campaigns.isPending && (
          <div className="flex justify-center py-8 text-ink-500">
            <Spinner className="size-5" label="Loading campaigns" />
          </div>
        )}
        {campaigns.isError && (
          <div className="p-5">
            <Alert tone="danger">{campaigns.error.message}</Alert>
          </div>
        )}
        {campaigns.data &&
          (campaigns.data.length === 0 ? (
            <p className="px-5 py-6 text-sm text-ink-500">No campaigns were sent in this period.</p>
          ) : (
            <PerformanceTable
              rows={campaigns.data}
              selectable
              selected={selected}
              onToggle={toggle}
              maxSelected={ANALYTICS_LIMITS.compareMax}
            />
          ))}
      </Card>

      {compared.length >= 2 && <Comparison rows={compared} />}

      <Card className="overflow-hidden">
        <div className="border-b border-ink-100 px-5 py-4">
          <h2 className="text-base font-semibold text-ink-900">Audiences</h2>
          <p className="mt-0.5 text-sm text-ink-500">
            Membership now, growth in this period, and engagement with campaigns sent to each
            audience.
          </p>
        </div>
        {audiences.isError && (
          <div className="p-5">
            <Alert tone="danger">{audiences.error.message}</Alert>
          </div>
        )}
        {audiences.data && audiences.data.length === 0 && (
          <p className="px-5 py-6 text-sm text-ink-500">You have no audiences yet.</p>
        )}
        {audiences.data && audiences.data.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-ink-100 text-xs text-ink-500">
                <tr>
                  <th scope="col" className="px-5 py-2 font-medium">
                    Audience
                  </th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">
                    Subscribed
                  </th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">
                    Joined
                  </th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">
                    Left
                  </th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">
                    Campaigns
                  </th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">
                    Open rate (est.)
                  </th>
                  <th scope="col" className="px-5 py-2 text-right font-medium">
                    Click rate (est.)
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-100 tabular-nums">
                {audiences.data.map((a) => (
                  <tr key={a.id}>
                    <th scope="row" className="px-5 py-2.5 font-medium text-ink-900">
                      {a.name}
                    </th>
                    <td className="px-3 py-2.5 text-right">{numberFormat.format(a.subscribed)}</td>
                    <td className="px-3 py-2.5 text-right">
                      {numberFormat.format(a.newSubscriptions)}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      {numberFormat.format(a.unsubscribesInPeriod)}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      {numberFormat.format(a.campaignsSent)}
                    </td>
                    <td className="px-3 py-2.5 text-right">{percent(a.openRate)}</td>
                    <td className="px-5 py-2.5 text-right">{percent(a.clickRate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

const COMPARED: Array<{ key: keyof EngagementRates; label: string; best: 'high' | 'low' }> = [
  { key: 'openRate', label: 'Open rate (estimated)', best: 'high' },
  { key: 'clickRate', label: 'Click rate (estimated)', best: 'high' },
  { key: 'clickToOpenRate', label: 'Clicks among openers', best: 'high' },
  { key: 'bounceRate', label: 'Bounce rate', best: 'low' },
  { key: 'unsubscribeRate', label: 'Unsubscribe rate', best: 'low' },
  { key: 'complaintRate', label: 'Complaint rate', best: 'low' },
];

/** The ticked campaigns side by side; the best figure on each row is marked in words. */
function Comparison({ rows }: { rows: CampaignPerformanceRow[] }) {
  return (
    <Card className="overflow-hidden">
      <h2 className="border-b border-ink-100 px-5 py-4 text-base font-semibold text-ink-900">
        Comparison
      </h2>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-ink-100 text-xs text-ink-500">
            <tr>
              <th scope="col" className="px-5 py-2 font-medium">
                <span className="sr-only">Figure</span>
              </th>
              {rows.map((r) => (
                <th
                  key={r.id}
                  scope="col"
                  className="px-3 py-2 text-right font-medium text-ink-800 last:pr-5"
                >
                  {r.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-ink-100 tabular-nums">
            <tr>
              <th scope="row" className="px-5 py-2.5 font-normal text-ink-600">
                Sent
              </th>
              {rows.map((r) => (
                <td key={r.id} className="px-3 py-2.5 text-right last:pr-5">
                  {numberFormat.format(r.totals.sent)}
                </td>
              ))}
            </tr>
            {COMPARED.map((m) => {
              const values = rows.map((r) => r.rates[m.key]).filter((v): v is number => v !== null);
              const best = values.length
                ? m.best === 'high'
                  ? Math.max(...values)
                  : Math.min(...values)
                : null;
              const tied = values.filter((v) => v === best).length > 1;
              return (
                <tr key={m.key}>
                  <th scope="row" className="px-5 py-2.5 font-normal text-ink-600">
                    {m.label}
                  </th>
                  {rows.map((r) => {
                    const v = r.rates[m.key];
                    const isBest = v !== null && v === best && !tied && values.length > 1;
                    return (
                      <td
                        key={r.id}
                        className={`px-3 py-2.5 text-right last:pr-5 ${isBest ? 'font-semibold text-ink-900' : ''}`}
                      >
                        {percent(v)}
                        {isBest && (
                          <span className="ml-1 text-xs font-normal text-ink-500">best</span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
