import { ExportButton } from '../exports/ExportButton';
import {
  CLIENT_LABELS,
  DEVICE_LABELS,
  formatRevenue,
  type CampaignReport,
  type CampaignTimelinePoint,
} from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Card } from '../../components/ui/Card';
import { Spinner } from '../../components/ui/Spinner';
import { timeAgo } from '../../lib/time';
import { useCan } from '../auth/session';
import { exportUrls, useCampaignReport } from '../analytics/api';
import { numberFormat, percent } from '../analytics/parts';
import { SERIES_COLOURS } from '../analytics/TrendChart';

const exportLink =
  'inline-flex h-9 items-center rounded-md border border-ink-200 bg-white px-3 text-sm font-medium text-ink-800 shadow-xs hover:bg-ink-50';

/** Engagement for a campaign that has started sending (ADR-0012). */
export function ReportCard({ campaignId, live }: { campaignId: string; live: boolean }) {
  const canExportActivity = useCan('contacts:export');
  const report = useCampaignReport(campaignId, true, live);
  return (
    <Card className="overflow-hidden">
      <section aria-labelledby="campaign-report-title">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-ink-100 px-5 py-4">
          <div>
            <h2 id="campaign-report-title" className="text-base font-semibold text-ink-900">
              Report
            </h2>
            {report.data && (
              <p className="mt-0.5 text-sm text-ink-500">
                Figures as of {timeAgo(report.data.refreshedAt)}; they refresh every few minutes.
              </p>
            )}
          </div>
          {report.data && (
            <div className="flex flex-wrap gap-2">
              <a href={exportUrls.report(campaignId)} download className={exportLink}>
                Export report
              </a>
              {canExportActivity && (
                <ExportButton
                  key={campaignId}
                  label="Export recipient activity"
                  request={{ kind: 'campaign_activity', campaignId }}
                />
              )}
            </div>
          )}
        </div>
        {report.isPending && (
          <div className="flex justify-center py-8 text-ink-500">
            <Spinner className="size-5" label="Loading report" />
          </div>
        )}
        {report.isError && (
          <div className="p-5">
            <Alert tone="danger">{report.error.message}</Alert>
          </div>
        )}
        {report.data && <Report r={report.data} />}
      </section>
    </Card>
  );
}

const people = (n: number) => `${numberFormat.format(n)} ${n === 1 ? 'person' : 'people'}`;

function Stat({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div>
      <dt className="text-xs text-ink-500">{label}</dt>
      <dd className="mt-0.5 text-lg font-semibold tabular-nums text-ink-900">{value}</dd>
      {detail && <dd className="text-xs text-ink-500">{detail}</dd>}
    </div>
  );
}

function Report({ r }: { r: CampaignReport }) {
  const t = r.totals;
  const automatedOpens = t.opensUnique - t.opensHumanUnique;
  return (
    <div className="flex flex-col gap-6 p-5">
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Stat
          label="Sent"
          value={numberFormat.format(t.sent)}
          detail={
            t.delivered === null
              ? 'Your provider does not report deliveries'
              : `${numberFormat.format(t.delivered)} confirmed delivered`
          }
        />
        <Stat
          label="Opened (estimated)"
          value={percent(r.rates.openRate)}
          detail={people(t.opensHumanUnique)}
        />
        <Stat
          label="Clicked (estimated)"
          value={percent(r.rates.clickRate)}
          detail={`${people(t.clicksHumanUnique)} · ${percent(r.rates.clickToOpenRate)} of openers`}
        />
        <Stat
          label="Unsubscribed"
          value={percent(r.rates.unsubscribeRate)}
          detail={people(t.unsubscribes)}
        />
        <Stat
          label="Bounced"
          value={percent(r.rates.bounceRate)}
          detail={`${numberFormat.format(t.hardBounces)} hard · ${numberFormat.format(
            t.softBounces,
          )} soft`}
        />
        <Stat
          label="Complaints"
          value={percent(r.rates.complaintRate)}
          detail={`${numberFormat.format(t.complaints)} marked as spam`}
        />
        <Stat
          label="Opens, all measured"
          value={numberFormat.format(t.opensUnique)}
          detail={`${numberFormat.format(automatedOpens)} by privacy proxies or scanners · ${numberFormat.format(
            t.opensTotal,
          )} in total`}
        />
        <Stat
          label="Clicks, all measured"
          value={numberFormat.format(t.clicksUnique)}
          detail={`${numberFormat.format(t.clicksTotal)} in total`}
        />
        {r.orders > 0 && (
          <Stat
            label="Revenue from orders"
            value={formatRevenue(r.revenue)}
            detail={`${numberFormat.format(r.orders)} ${r.orders === 1 ? 'order' : 'orders'} within 5 days of a click`}
          />
        )}
      </dl>
      {(!r.trackOpens || !r.trackClicks) && (
        <Alert tone="info">
          {!r.trackOpens && !r.trackClicks
            ? 'Open and click tracking were off for this campaign.'
            : !r.trackOpens
              ? 'Open tracking was off for this campaign; opens shown come from clicks.'
              : 'Click tracking was off for this campaign.'}
        </Alert>
      )}
      <p className="text-xs text-ink-500">
        “Estimated” figures leave out opens that Apple Mail Privacy Protection loads for the reader
        and clicks made by link scanners seconds after delivery. Some readers block images, so opens
        can also be undercounted; a click always counts as an open.
      </p>
      {r.timeline.length > 0 && <Timeline points={r.timeline} />}
      {r.links.length > 0 && (
        <section>
          <h3 className="text-sm font-semibold text-ink-900">Links</h3>
          <div className="mt-2 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-ink-100 text-xs text-ink-500">
                <tr>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Link
                  </th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">
                    People (estimated)
                  </th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">
                    Unique clicks
                  </th>
                  <th scope="col" className="py-2 pl-3 text-right font-medium">
                    Total clicks
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-100 tabular-nums">
                {r.links.map((l) => (
                  <tr key={l.idx}>
                    <td className="max-w-xs truncate py-2 pr-3" title={l.url}>
                      {l.url}
                    </td>
                    <td className="px-3 py-2 text-right">
                      {numberFormat.format(l.humanUniqueClicks)}
                    </td>
                    <td className="px-3 py-2 text-right">{numberFormat.format(l.uniqueClicks)}</td>
                    <td className="py-2 pl-3 text-right">{numberFormat.format(l.clicks)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      <div className="grid gap-6 sm:grid-cols-2">
        <Breakdown title="Devices" counts={r.devices} labels={DEVICE_LABELS} />
        <Breakdown title="Mail apps" counts={r.clients} labels={CLIENT_LABELS} />
      </div>
      {Object.keys(r.countries).length > 0 && <Countries counts={r.countries} />}
    </div>
  );
}

/** The most common countries; the rest are summed. */
const TOP_COUNTRIES = 10;

let regionNames: Intl.DisplayNames | null | undefined;
function countryName(code: string): string {
  if (regionNames === undefined) {
    try {
      regionNames = new Intl.DisplayNames(undefined, { type: 'region' });
    } catch {
      regionNames = null;
    }
  }
  try {
    return regionNames?.of(code) ?? code;
  } catch {
    return code;
  }
}

/**
 * People who opened or clicked, by country (ADR-0033), with the attribution
 * DB-IP's licence (CC BY 4.0) asks for.
 */
function Countries({ counts }: { counts: Record<string, number> }) {
  const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const top = sorted.slice(0, TOP_COUNTRIES);
  const rest = sorted.slice(TOP_COUNTRIES).reduce((n, [, v]) => n + v, 0);
  const shown: Record<string, number> = Object.fromEntries(top);
  const labels: Record<string, string> = Object.fromEntries(
    top.map(([code]) => [code, countryName(code)]),
  );
  if (rest > 0) {
    shown.other = rest;
    labels.other = 'Other countries';
  }
  return (
    <div>
      <Breakdown title="Countries (estimated)" counts={shown} labels={labels} pinLast="other" />
      <p className="mt-2 text-xs text-ink-500">
        People who opened or clicked, by where their connection came from. Opens through Apple Mail
        Privacy Protection and link scanners are left out.{' '}
        <a
          href="https://db-ip.com"
          target="_blank"
          rel="noreferrer"
          className="underline hover:text-ink-700"
        >
          IP geolocation by DB-IP <span className="sr-only">(opens in a new tab)</span>
        </a>
        .
      </p>
    </div>
  );
}

/** Share of opens per device or app, as labelled rows with a thin bar. */
function Breakdown({
  title,
  counts,
  labels,
  pinLast,
}: {
  title: string;
  counts: Record<string, number>;
  labels: Record<string, string>;
  /** A key listed last whatever its count, such as the sum of the rest. */
  pinLast?: string;
}) {
  const entries = Object.entries(counts).sort(
    (a, b) => Number(a[0] === pinLast) - Number(b[0] === pinLast) || b[1] - a[1],
  );
  const total = entries.reduce((n, [, v]) => n + v, 0);
  return (
    <section>
      <h3 className="text-sm font-semibold text-ink-900">{title}</h3>
      {total === 0 ? (
        <p className="mt-2 text-sm text-ink-500">No opens recorded yet.</p>
      ) : (
        <ul className="mt-2 flex flex-col gap-2">
          {entries.map(([key, value]) => (
            <li key={key} className="text-sm">
              <div className="flex justify-between gap-3">
                <span className="text-ink-700">{labels[key] ?? key}</span>
                <span className="tabular-nums text-ink-600">
                  {numberFormat.format(value)} · {percent(value / total)}
                </span>
              </div>
              <div className="mt-1 h-1.5 rounded-full bg-ink-100">
                <div
                  className="h-1.5 rounded-full bg-brand-500"
                  style={{ width: `${Math.max(2, (value / total) * 100)}%` }}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const hourFormat = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
});

/** First opens and clicks by people, hour by hour after sending began. */
function Timeline({ points }: { points: CampaignTimelinePoint[] }) {
  const width = 600;
  const height = 120;
  const max = Math.max(1, ...points.flatMap((p) => [p.opens, p.clicks]));
  const x = (i: number) => (points.length < 2 ? width / 2 : (i / (points.length - 1)) * width);
  const y = (v: number) => 6 + (height - 12) * (1 - v / max);
  const line = (key: 'opens' | 'clicks') => points.map((p, i) => `${x(i)},${y(p[key])}`).join(' ');
  return (
    <section>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold text-ink-900">Engagement over time</h3>
        <span className="flex gap-4 text-xs text-ink-600" aria-hidden="true">
          <span className="inline-flex items-center gap-1.5">
            <svg width="18" height="8">
              <line x1="1" x2="17" y1="4" y2="4" stroke={SERIES_COLOURS[0]} strokeWidth="2" />
            </svg>
            First opens
          </span>
          <span className="inline-flex items-center gap-1.5">
            <svg width="18" height="8">
              <line
                x1="1"
                x2="17"
                y1="4"
                y2="4"
                stroke={SERIES_COLOURS[1]}
                strokeWidth="2"
                strokeDasharray="4 3"
              />
            </svg>
            First clicks
          </span>
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="mt-2 h-28 w-full"
        role="img"
        aria-label="People opening and clicking per hour after sending began; the table below has the figures."
        preserveAspectRatio="none"
      >
        <line x1={0} x2={width} y1={height - 6} y2={height - 6} className="stroke-ink-100" />
        <polyline
          fill="none"
          stroke={SERIES_COLOURS[0]}
          strokeWidth={2}
          vectorEffect="non-scaling-stroke"
          points={line('opens')}
        />
        <polyline
          fill="none"
          stroke={SERIES_COLOURS[1]}
          strokeWidth={2}
          strokeDasharray="5 4"
          vectorEffect="non-scaling-stroke"
          points={line('clicks')}
        />
        {/* A line needs two hours; in the first hour after sending, show the point. */}
        {points.length === 1 && (
          <g data-testid="timeline-single-hour">
            <circle cx={x(0)} cy={y(points[0]!.opens)} r={4} fill={SERIES_COLOURS[0]} />
            <circle
              cx={x(0)}
              cy={y(points[0]!.clicks)}
              r={4}
              fill="white"
              stroke={SERIES_COLOURS[1]}
              strokeWidth={2}
            />
          </g>
        )}
      </svg>
      <details className="mt-2 text-sm">
        <summary className="cursor-pointer text-brand-700 hover:underline">Show as a table</summary>
        <div className="mt-2 max-h-60 overflow-auto">
          <table className="w-full text-left">
            <thead className="text-xs text-ink-500">
              <tr>
                <th scope="col" className="py-1 font-medium">
                  Hour
                </th>
                <th scope="col" className="py-1 text-right font-medium">
                  First opens
                </th>
                <th scope="col" className="py-1 text-right font-medium">
                  First clicks
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ink-100 tabular-nums">
              {points.map((p) => (
                <tr key={p.hour}>
                  <th scope="row" className="py-1 font-normal">
                    {hourFormat.format(new Date(p.hour))}
                  </th>
                  <td className="py-1 text-right">{numberFormat.format(p.opens)}</td>
                  <td className="py-1 text-right">{numberFormat.format(p.clicks)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}
