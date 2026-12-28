import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

type Tone = 'danger' | 'success' | 'warning' | 'info';

const tones: Record<Tone, string> = {
  danger: 'bg-danger-50 text-danger-700 border-danger-200',
  success: 'bg-success-50 text-success-700 border-success-600/20',
  warning: 'bg-warning-50 text-warning-700 border-warning-600/20',
  info: 'bg-blue-tint text-blue-ink border-blue-ink/15',
};

export function Alert({
  tone = 'info',
  className,
  children,
}: {
  tone?: Tone;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cn('rounded-md border px-3.5 py-3 text-sm', tones[tone], className)}
    >
      {children}
    </div>
  );
}
