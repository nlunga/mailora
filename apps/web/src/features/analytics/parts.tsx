import { useState } from 'react';
import { Link } from 'react-router';
import { CAMPAIGN_STATUS_LABELS, type CampaignPerformanceRow } from '@mailora/shared';
import { Badge } from '../../components/ui/Badge';
import { SelectField } from '../../components/ui/SelectField';
import { TextField } from '../../components/ui/TextField';
import { buttonClass } from '../../components/ui/button-styles';
import { cn } from '../../lib/cn';
import { PRESETS, presetRange, rangeProblem, type DateRange } from './range';

export const numberFormat = new Intl.NumberFormat();

export function percent(rate: number | null): string {
  if (rate === null) return '—';
  return `${(rate * 100).toFixed(rate > 0 && rate < 0.01 ? 2 : 1)}%`;
}

/**
 * Change against the previous period. For rates, the difference in
 * percentage points; for counts, the relative change. Null when there is
 * nothing to compare with.
 */
export function delta(
  current: number | null,
  previous: number | null,
  kind: 'count' | 'rate',
): { text: string; direction: 'up' | 'down' | 'flat' } | null {
  if (current === null || previous === null) return null;
  if (kind === 'rate') {
    const points = (current - previous) * 100;
    if (Math.abs(points) < 0.05) return { text: 'no change', direction: 'flat' };
    return {
      text: `${points > 0 ? '+' : '−'}${Math.abs(points).toFixed(1)} pts`,
      direction: points > 0 ? 'up' : 'down',
    };
  }
  if (previous === 0) return current === 0 ? { text: 'no change', direction: 'flat' } : null;
  const change = (current - previous) / previous;
  if (Math.abs(change) < 0.005) return { text: 'no change', direction: 'flat' };
  return {
    text: `${change > 0 ? '+' : '−'}${Math.abs(change * 100).toFixed(0)}%`,
    direction: change > 0 ? 'up' : 'down',
  };
}

/**
 * A headline figure with its change on the previous period. `goodWhen`
 * says whether a rise is good news (opens) or bad (bounces), so the change
 * is coloured by meaning; the arrow and the words carry it without colour.
 */
export function KpiTile({
  label,
  value,
  change,
  goodWhen = 'up',
  hint,
  noChangeText = 'No earlier figures to compare',
  spark,
  compact = false,
}: {
  label: string;
  value: string;
  change: ReturnType<typeof delta>;
  goodWhen?: 'up' | 'down';
  hint?: string;
  /** Shown when there is no change to report (a live count has no previous period). */
  noChangeText?: string;
  /** The figure's shape over the period, drawn as dots. Decorative: say in `hint` what it counts. */
  spark?: number[];
  /** A quieter cell for a strip of figures inside one card. */
  compact?: boolean;
}) {
  const good = change && change.direction !== 'flat' && change.direction === goodWhen;
  const bad = change && change.direction !== 'flat' && change.direction !== goodWhen;
  return (
    <div
      className={cn(
        'flex min-w-0 flex-col bg-white p-4',
        !compact && 'rounded-lg border border-ink-200 shadow-xs',
      )}
    >
      <p className="text-sm font-medium text-ink-600">{label}</p>
      <div className="mt-1 flex items-end justify-between gap-3">
        <p
          className={cn(
            'font-semibold tracking-[-0.02em] text-ink-900 tabular-nums',
            compact ? 'text-xl' : 'text-[1.75rem] leading-9',
          )}
        >
          {value}
        </p>
        {spark && <DotSpark values={spark} />}
      </div>
      <p
        className={cn(
          'mt-1 text-xs',
          good ? 'text-success-700' : bad ? 'text-danger-700' : 'text-ink-500',
        )}
      >
        {change ? (
          <>
            <span aria-hidden="true">
              {change.direction === 'up' ? '↑ ' : change.direction === 'down' ? '↓ ' : ''}
            </span>
            {change.text} <span className="text-ink-500">vs previous period</span>
          </>
        ) : (
          <span className="text-ink-500">{noChangeText}</span>
        )}
      </p>
      {hint && <p className="mt-1 text-xs text-ink-500">{hint}</p>}
    </div>
  );
}

const SPARK = { columns: 14, rows: 6 };

/** Totals of consecutive days, so any period fits the same number of columns. */
export function sparkColumns(values: number[], columns = SPARK.columns): number[] {
  if (values.length <= columns) return values;
  const out = Array<number>(columns).fill(0);
  values.forEach((v, i) => {
    out[Math.floor((i * columns) / values.length)]! += v;
  });
  return out;
}

function DotSpark({ values }: { values: number[] }) {
  const columns = sparkColumns(values);
  const max = Math.max(...columns);
  if (!(max > 0)) return null;
  return (
    <svg
      viewBox={`0 0 ${columns.length * 6} ${SPARK.rows * 6}`}
      className="h-9 w-auto shrink-0"
      aria-hidden="true"
    >
      {columns.map((v, x) =>
        Array.from({ length: SPARK.rows }, (_, y) => (
          <circle
            key={`${x}-${y}`}
            cx={x * 6 + 3}
            cy={(SPARK.rows - y) * 6 - 3}
            r={2}
            className={y < Math.ceil((v / max) * SPARK.rows) ? 'fill-brand-500' : 'fill-ink-100'}
          />
        )),
      )}
    </svg>
  );
}

/** Preset or custom date range; a custom range applies once it is valid. */
export function RangePicker({
  value,
  onChange,
}: {
  value: DateRange & { preset: string };
  onChange: (r: DateRange & { preset: string }) => void;
}) {
  const [draft, setDraft] = useState<DateRange>(value);
  const problem = value.preset === 'custom' ? rangeProblem(draft) : null;
  return (
    <div className="flex flex-wrap items-end gap-3">
      <SelectField
        label="Date range"
        value={value.preset}
        options={PRESETS}
        onChange={(e) => {
          const preset = e.target.value;
          if (preset === 'custom') {
            setDraft(value);
            onChange({ ...value, preset });
          } else {
            onChange({ ...presetRange(Number(preset)), preset });
          }
        }}
        className="w-44"
      />
      {value.preset === 'custom' && (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!rangeProblem(draft)) onChange({ ...draft, preset: 'custom' });
          }}
        >
          <TextField
            label="From"
            type="date"
            value={draft.from}
            onChange={(e) => setDraft({ ...draft, from: e.target.value })}
          />
          <TextField
            label="To"
            type="date"
            value={draft.to}
            onChange={(e) => setDraft({ ...draft, to: e.target.value })}
          />
          <button
            type="submit"
            disabled={Boolean(problem)}
            className={buttonClass({ variant: 'secondary' })}
          >
            Apply
          </button>
          {problem && <p className="w-full text-sm text-danger-700">{problem}</p>}
        </form>
      )}
    </div>
  );
}

/** Campaign figures in a table; opens and clicks are estimates of people. */
export function PerformanceTable({
  rows,
  selectable,
  selected = [],
  onToggle,
  maxSelected = 4,
}: {
  rows: CampaignPerformanceRow[];
  selectable?: boolean;
  selected?: string[];
  onToggle?: (id: string) => void;
  maxSelected?: number;
}) {
  const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="border-b border-ink-100 text-xs text-ink-500">
          <tr>
            {selectable && (
              <th scope="col" className="px-5 py-2 font-medium">
                <span className="sr-only">Compare</span>
              </th>
            )}
            <th scope="col" className="px-5 py-2 font-medium">
              Campaign
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              Sent
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              Opened (est.)
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              Clicked (est.)
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              Bounced
            </th>
            <th scope="col" className="px-5 py-2 text-right font-medium">
              Unsubscribed
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-ink-100 tabular-nums">
          {rows.map((r) => {
            const checked = selected.includes(r.id);
            return (
              <tr key={r.id}>
                {selectable && (
                  <td className="px-5 py-2.5">
                    <input
                      type="checkbox"
                      aria-label={`Compare ${r.name}`}
                      checked={checked}
                      disabled={!checked && selected.length >= maxSelected}
                      onChange={() => onToggle?.(r.id)}
                      className="size-4 rounded border-ink-300 accent-brand-600"
                    />
                  </td>
                )}
                <td className="px-5 py-2.5">
                  <Link
                    to={`/app/campaigns/${r.id}`}
                    className="font-medium text-ink-900 hover:text-brand-700 hover:underline"
                  >
                    {r.name}
                  </Link>
                  <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-ink-500">
                    {r.startedAt && <span>{dateFormat.format(new Date(r.startedAt))}</span>}
                    {r.audienceName && <span>{r.audienceName}</span>}
                    {r.status !== 'completed' && <Badge>{CAMPAIGN_STATUS_LABELS[r.status]}</Badge>}
                  </div>
                </td>
                <td className="px-3 py-2.5 text-right">{numberFormat.format(r.totals.sent)}</td>
                <td className="px-3 py-2.5 text-right">{percent(r.rates.openRate)}</td>
                <td className="px-3 py-2.5 text-right">{percent(r.rates.clickRate)}</td>
                <td className="px-3 py-2.5 text-right">{percent(r.rates.bounceRate)}</td>
                <td className="px-5 py-2.5 text-right">{percent(r.rates.unsubscribeRate)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export const ESTIMATE_NOTE =
  'Opens and clicks are estimates of people: opens loaded by Apple Mail Privacy Protection and clicks from link scanners are left out, and some readers block images.';
