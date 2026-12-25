import { useId, type ReactNode, type TextareaHTMLAttributes } from 'react';
import { cn } from '../../lib/cn';

export interface TextAreaFieldProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  label: string;
  hint?: ReactNode;
  error?: string;
}

/** Labelled multi-line input, wired up like TextField. */
export function TextAreaField({
  label,
  hint,
  error,
  id,
  className,
  rows = 3,
  ...rest
}: TextAreaFieldProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const hintId = hint ? `${inputId}-hint` : undefined;
  const errorId = error ? `${inputId}-error` : undefined;
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label htmlFor={inputId} className="text-sm font-medium text-ink-800">
        {label}
      </label>
      <textarea
        id={inputId}
        rows={rows}
        aria-invalid={error ? true : undefined}
        aria-describedby={[errorId, hintId].filter(Boolean).join(' ') || undefined}
        className={cn(
          'rounded-md border bg-white px-3 py-2 text-sm text-ink-900 shadow-xs transition-colors placeholder:text-ink-400',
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
}
