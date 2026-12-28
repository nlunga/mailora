import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

export type TileTone = 'neutral' | 'brand' | 'blue' | 'violet' | 'green' | 'yellow';

const tones: Record<TileTone, string> = {
  neutral: 'bg-ink-100 text-ink-700',
  brand: 'bg-brand-50 text-brand-700',
  blue: 'bg-blue-tint text-blue-ink',
  violet: 'bg-violet-tint text-violet-ink',
  green: 'bg-success-50 text-success-700',
  yellow: 'bg-warning-50 text-warning-700',
};

/** A tinted square behind an icon. The tint says what kind of thing it is. */
export function IconTile({
  tone = 'neutral',
  size = 'md',
  className,
  children,
}: {
  tone?: TileTone;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex shrink-0 items-center justify-center',
        size === 'sm' && 'size-7 rounded-sm',
        size === 'md' && 'size-9 rounded-md',
        size === 'lg' && 'size-12 rounded-lg',
        tones[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}
