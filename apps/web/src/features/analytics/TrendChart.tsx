import { useState } from 'react';
import { dayLabel } from './range';

const numberFormat = new Intl.NumberFormat();

/**
 * Series colours: the first two slots of the validated reference palette
 * (blue, orange; CVD-separated). Orange sits under 3:1 on white, so the
 * chart always has a legend, a dashed second line and a table view.
 */
export const SERIES_COLOURS = ['#257de0', '#f47230'] as const;

export interface TrendSeries<T> {
  key: keyof T & string;
  label: string;
}

/** Round up to a tidy axis maximum (1, 2 or 5 × a power of ten). */
export function niceMax(value: number): number {
  if (value <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(value));
  return ([1, 2, 5, 10].find((m) => m * p >= value) ?? 10) * p;
}

/**
 * Figures per day on one axis: thin bars for a single series, 2px lines for
 * two. Pointing at a day shows its figures; the same data is offered as a
 * table for keyboard and screen reader users.
 */
export function TrendChart<T extends { day: string }>({
  title,
  days,
  series,
  kind,
}: {
  title: string;
  days: T[];
  series: Array<TrendSeries<T>>;
  kind: 'bars' | 'lines';
}) {
  const [active, setActive] = useState<number | null>(null);
  const width = 460;
  const height = 180;
  const top = 8;
  const bottom = 22;
  const left = 44;
  const value = (d: T, key: keyof T) => Number(d[key] ?? 0);
  const max = niceMax(Math.max(0, ...days.flatMap((d) => series.map((s) => value(d, s.key)))));
  const slot = (width - left) / Math.max(1, days.length);
  const y = (v: number) => top + (height - top - bottom) * (1 - v / max);
  const cx = (i: number) => left + i * slot + slot / 2;
  const shown = active !== null ? days[active] : null;
  const barWidth = Math.max(2, Math.min(18, slot - 4));
  const ticks = days.length > 2 ? [0, Math.floor((days.length - 1) / 2), days.length - 1] : [0];

  return (
    <figure className="m-0">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-sm font-semibold text-ink-900">{title}</span>
        {series.length > 1 && (
          <span className="flex gap-4 text-xs text-ink-600" aria-hidden="true">
            {series.map((s, i) => (
              <span key={s.key} className="inline-flex items-center gap-1.5">
                <svg width="18" height="8">
                  <line
                    x1="1"
                    x2="17"
                    y1="4"
                    y2="4"
                    stroke={SERIES_COLOURS[i]}
                    strokeWidth="2"
                    strokeDasharray={i === 1 ? '4 3' : undefined}
                    strokeLinecap="round"
                  />
                </svg>
                {s.label}
              </span>
            ))}
          </span>
        )}
      </figcaption>
      <div className="mt-1 h-5 text-xs text-ink-700" aria-live="polite">
        {shown ? (
          <>
            <span className="font-medium text-ink-900">{dayLabel(shown.day)}</span>
            {series.map((s) => (
              <span key={s.key}>
                {' · '}
                {numberFormat.format(value(shown, s.key))} {s.label.toLowerCase()}
              </span>
            ))}
          </>
        ) : (
          <span className="text-ink-500">Point at a day for its figures.</span>
        )}
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-auto w-full"
        role="img"
        aria-label={`${title}, per day; the table below has the figures.`}
        onMouseLeave={() => setActive(null)}
      >
        {[0, max / 2, max].map((v) => (
          <g key={v}>
            <line
              x1={left}
              x2={width}
              y1={y(v)}
              y2={y(v)}
              className="stroke-ink-100"
              strokeWidth={1}
            />
            <text x={left - 6} y={y(v) + 3} textAnchor="end" className="fill-ink-500 text-[11px]">
              {numberFormat.format(v)}
            </text>
          </g>
        ))}
        {active !== null && kind === 'lines' && (
          <line
            x1={cx(active)}
            x2={cx(active)}
            y1={top}
            y2={height - bottom}
            className="stroke-ink-300"
            strokeWidth={1}
          />
        )}
        {kind === 'bars' &&
          days.map((d, i) => {
            const v = value(d, series[0]!.key);
            const h = Math.max(height - bottom - y(v), 2);
            return v > 0 ? (
              <rect
                key={d.day}
                x={cx(i) - barWidth / 2}
                y={height - bottom - h}
                width={barWidth}
                height={h}
                rx={Math.min(4, barWidth / 2)}
                className={active === i ? 'fill-brand-700' : 'fill-brand-500'}
              />
            ) : null;
          })}
        {kind === 'lines' &&
          series.map((s, si) => (
            <g key={s.key}>
              <polyline
                fill="none"
                stroke={SERIES_COLOURS[si]}
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
                strokeDasharray={si === 1 ? '5 4' : undefined}
                points={days.map((d, i) => `${cx(i)},${y(value(d, s.key))}`).join(' ')}
              />
              {active !== null && days[active] && (
                <circle
                  cx={cx(active)}
                  cy={y(value(days[active], s.key))}
                  r={4}
                  fill={SERIES_COLOURS[si]}
                  stroke="white"
                  strokeWidth={2}
                />
              )}
            </g>
          ))}
        {/* Hit targets: the full column for each day. */}
        {days.map((d, i) => (
          <rect
            key={d.day}
            x={left + i * slot}
            y={top}
            width={slot}
            height={height - top - bottom}
            fill="transparent"
            onMouseEnter={() => setActive(i)}
          />
        ))}
        {ticks.map((i) => (
          <text
            key={i}
            x={i === 0 ? left : i === days.length - 1 ? width : cx(i)}
            y={height - 6}
            textAnchor={i === 0 ? 'start' : i === days.length - 1 ? 'end' : 'middle'}
            className="fill-ink-500 text-[11px]"
          >
            {days[i] ? dayLabel(days[i].day) : ''}
          </text>
        ))}
      </svg>
      <details className="mt-2 text-sm">
        <summary className="cursor-pointer text-brand-700 hover:underline">Show as a table</summary>
        <div className="mt-2 max-h-72 overflow-auto">
          <table className="w-full text-left">
            <thead className="text-xs text-ink-500">
              <tr>
                <th scope="col" className="py-1 font-medium">
                  Day
                </th>
                {series.map((s) => (
                  <th key={s.key} scope="col" className="py-1 text-right font-medium">
                    {s.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-ink-100 tabular-nums">
              {days.map((d) => (
                <tr key={d.day}>
                  <th scope="row" className="py-1 font-normal">
                    {dayLabel(d.day)}
                  </th>
                  {series.map((s) => (
                    <td key={s.key} className="py-1 text-right">
                      {numberFormat.format(value(d, s.key))}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
