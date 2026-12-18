import { forwardRef, useId, type InputHTMLAttributes, type ReactNode } from 'react';
import { cn } from '../../lib/cn';

export interface TextFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  /** Visually hide the label (it stays available to assistive technology). */
  hideLabel?: boolean;
  hint?: ReactNode;
  error?: string;
}

/** Labelled input with hint and error text wired up for assistive technology. */
export const TextField = forwardRef<HTMLInputElement, TextFieldProps>(function TextField(
  { label, hideLabel, hint, error, id, className, ...rest },
  ref,
) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const hintId = hint ? `${inputId}-hint` : undefined;
  const errorId = error ? `${inputId}-error` : undefined;

  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label
        htmlFor={inputId}
        className={cn('text-sm font-medium text-ink-800', hideLabel && 'sr-only')}
      >
        {label}
      </label>
      <input
        ref={ref}
        id={inputId}
        aria-invalid={error ? true : undefined}
        aria-describedby={[errorId, hintId].filter(Boolean).join(' ') || undefined}
        className={cn(
          'h-10 rounded-md border bg-white px-3 text-sm text-ink-900 shadow-xs transition-colors placeholder:text-ink-400',
          'focus:outline-none focus:ring-4',
          error
            ? 'border-danger-600 focus:ring-danger-50'
            : 'border-ink-200 hover:border-ink-300 focus:border-brand-500 focus:ring-brand-100',
        )}
        {...rest}
      />
      {error ? (
        <p id={errorId} className="text-sm text-danger-700">
          {error}
        </p>
      ) : (
        hint && (
          <p id={hintId} className="text-sm text-ink-500">
            {hint}
          </p>
        )
      )}
    </div>
  );
});
