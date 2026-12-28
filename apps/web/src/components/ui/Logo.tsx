import { cn } from '../../lib/cn';

/** `inverse` is for dark backgrounds. */
export function Logo({ className, inverse }: { className?: string; inverse?: boolean }) {
  return (
    <span className={cn('inline-flex', className)}>
      <span
        className={cn(
          'inline-flex items-center gap-2 font-semibold tracking-tight',
          inverse ? 'text-white' : 'text-ink-900',
        )}
      >
        <svg viewBox="0 0 32 32" className="size-7" aria-hidden="true">
          <rect
            width="32"
            height="32"
            rx="8"
            fill={inverse ? 'var(--color-ink-700)' : 'var(--color-ink-900)'}
          />
          <path
            d="M8 11.5 16 17l8-5.5M9 10h14a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V11a1 1 0 0 1 1-1Z"
            fill="none"
            stroke="var(--color-brand-400)"
            strokeWidth="2"
            strokeLinejoin="round"
          />
        </svg>
        <span className="text-lg">Mailora</span>
      </span>
    </span>
  );
}
