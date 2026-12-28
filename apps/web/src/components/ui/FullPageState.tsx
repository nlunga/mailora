import type { ReactNode } from 'react';
import { Spinner } from './Spinner';

export function FullPageLoading({ label = 'Loading' }: { label?: string }) {
  return (
    <div className="flex min-h-[50vh] items-center justify-center text-ink-500">
      <Spinner className="size-6" label={label} />
    </div>
  );
}

export function FullPageMessage({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mx-auto flex min-h-[50vh] max-w-md flex-col items-center justify-center gap-3 px-6 text-center">
      <h1 className="text-xl font-semibold tracking-tight text-ink-900">{title}</h1>
      {children && <div className="text-sm text-ink-600">{children}</div>}
    </div>
  );
}
