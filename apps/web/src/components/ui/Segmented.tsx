import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

/** A switch between a few views of the same thing: one pressed button in a group. */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  className,
}: {
  label: string;
  options: ReadonlyArray<{ value: T; label: ReactNode }>;
  value: T;
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <div role="group" aria-label={label} className={cn(segmentedClass, className)}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={segmentClass(o.value === value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** The same look for tab lists and radio groups, which keep their own roles. */
export const segmentedClass =
  'inline-flex w-fit max-w-full gap-0.5 overflow-x-auto rounded-md bg-ink-100 p-0.5';

export const segmentClass = (selected: boolean) =>
  cn(
    'inline-flex h-8 items-center justify-center gap-1.5 rounded-[7px] px-3 text-sm font-medium whitespace-nowrap transition-colors',
    selected ? 'bg-white text-ink-900 shadow-sm' : 'text-ink-600 hover:text-ink-900',
  );
