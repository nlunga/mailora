import { useState } from 'react';
import type { DeliverabilityDay } from '@mailora/shared';

const numberFormat = new Intl.NumberFormat();
const dayFormat = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});
const label = (day: string) => dayFormat.format(new Date(`${day}T00:00:00Z`));

/** Round up to a tidy axis maximum (1, 2 or 5 × a power of ten). */
function niceMax(value: number): number {
  if (value <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(value));
  return ([1, 2, 5, 10].find((m) => m * p >= value) ?? 10) * p;
}

/**
 * Emails sent per day: one series of thin bars with a hover readout, and
 * the same figures as a table for keyboard and screen reader users and
 * anyone who prefers numbers.
 */
export function SendsChart({ days }: { days: DeliverabilityDay[] }) {
  const [active, setActive] = useState<number | null>(null);
  const width = 600;
  const height = 160;
  const top = 8;
  const bottom = 20;
  const left = 36;
  const max = niceMax(Math.max(...days.map((d) => d.sent)));
  const slot = (width - left) / days.length;
  const barWidth = Math.max(2, slot - 4);
  const y = (v: number) => top + (height - top - bottom) * (1 - v / max);
  const shown = active !== null ? days[active] : null;

  return (
    <div>
      <div className="mb-2 h-5 text-sm text-ink-700" aria-live="polite">
        {shown ? (
          <>
            <span className="font-medium text-ink-900">{label(shown.day)}</span>:{' '}
            {numberFormat.format(shown.sent)} sent · {numberFormat.format(shown.hardBounces)} hard
            bounces · {numberFormat.format(shown.complaints)} complaints
          </>
        ) : (
          <span className="text-ink-500">Point at a day for its figures.</span>
        )}
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-40 w-full"
        role="img"
        aria-label={`Emails sent per day over the last ${days.length} days; the table below has the figures.`}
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
            <text x={left - 6} y={y(v) + 3} textAnchor="end" className="fill-ink-500 text-[10px]">
              {numberFormat.format(v)}
            </text>
          </g>
        ))}
        {days.map((d, i) => {
          const x = left + i * slot + (slot - barWidth) / 2;
          const h = height - bottom - y(d.sent);
          return (
            <g key={d.day} onMouseEnter={() => setActive(i)}>
              {/* Hit target: the full column, wider and taller than the bar. */}
              <rect
                x={left + i * slot}
                y={top}
                width={slot}
                height={height - top - bottom}
                fill="transparent"
              />
              {d.sent > 0 && (
                <rect
                  x={x}
                  y={height - bottom - Math.max(h, 2)}
                  width={barWidth}
                  height={Math.max(h, 2)}
                  rx={Math.min(4, barWidth / 2)}
                  className={active === i ? 'fill-brand-700' : 'fill-brand-500'}
                />
              )}
            </g>
          );
        })}
        {[0, Math.floor(days.length / 2), days.length - 1].map((i) => (
          <text
            key={i}
            x={left + i * slot + slot / 2}
            y={height - 6}
            textAnchor="middle"
            className="fill-ink-500 text-[10px]"
          >
            {days[i] ? label(days[i].day) : ''}
          </text>
        ))}
      </svg>
      <details className="mt-3 text-sm">
        <summary className="cursor-pointer text-brand-700 hover:underline">Show as a table</summary>
        <div className="mt-2 max-h-72 overflow-auto">
          <table className="w-full text-left">
            <thead className="text-xs text-ink-500">
              <tr>
                <th scope="col" className="py-1 font-medium">
                  Day
                </th>
                <th scope="col" className="py-1 text-right font-medium">
                  Sent
                </th>
                <th scope="col" className="py-1 text-right font-medium">
                  Hard bounces
                </th>
                <th scope="col" className="py-1 text-right font-medium">
                  Soft bounces
                </th>
                <th scope="col" className="py-1 text-right font-medium">
                  Complaints
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ink-100 tabular-nums">
              {days.map((d) => (
                <tr key={d.day}>
                  <th scope="row" className="py-1 font-normal">
                    {label(d.day)}
                  </th>
                  <td className="py-1 text-right">{numberFormat.format(d.sent)}</td>
                  <td className="py-1 text-right">{numberFormat.format(d.hardBounces)}</td>
                  <td className="py-1 text-right">{numberFormat.format(d.softBounces)}</td>
                  <td className="py-1 text-right">{numberFormat.format(d.complaints)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
