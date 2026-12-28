import { forwardRef, useId, type SelectHTMLAttributes } from 'react';
import { cn } from '../../lib/cn';

export interface SelectFieldProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label: string;
  /** Visually hide the label (it stays available to assistive technology). */
  hideLabel?: boolean;
  error?: string;
  options: ReadonlyArray<{ value: string; label: string }>;
}

/** Labelled native select: keyboard, screen-reader and mobile friendly by default. */
export const SelectField = forwardRef<HTMLSelectElement, SelectFieldProps>(function SelectField(
  { label, hideLabel, error, options, id, className, ...rest },
  ref,
) {
  const generatedId = useId();
  const selectId = id ?? generatedId;
  const errorId = error ? `${selectId}-error` : undefined;
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label
        htmlFor={selectId}
        className={cn('text-sm font-medium text-ink-800', hideLabel && 'sr-only')}
      >
        {label}
      </label>
      <select
        ref={ref}
        id={selectId}
        aria-invalid={error ? true : undefined}
        aria-describedby={errorId}
        className={cn(
          'h-10 rounded-md border bg-white pl-2.5 pr-9 text-sm text-ink-900 shadow-xs transition-colors',
          'focus:outline-none focus:ring-4 disabled:cursor-not-allowed disabled:bg-ink-50 disabled:text-ink-500',
          error
            ? 'border-danger-600 focus:ring-danger-50'
            : 'border-ink-300 hover:border-ink-400 focus:border-brand-500 focus:ring-brand-100',
        )}
        {...rest}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {error && (
        <p id={errorId} className="text-sm text-danger-700">
          {error}
        </p>
      )}
    </div>
  );
});
