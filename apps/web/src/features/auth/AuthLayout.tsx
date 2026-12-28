import type { ReactNode } from 'react';
import { Logo } from '../../components/ui/Logo';

/** An envelope in a field of dots: the mark drawn the way the dashboard draws its figures. */
const FIELD = Array.from({ length: 23 * 31 }, (_, i) => {
  const x = i % 23;
  const y = Math.floor(i / 23);
  const inside = x >= 3 && x <= 19 && y >= 10 && y <= 21;
  const edge = inside && (x === 3 || x === 19 || y === 10 || y === 21);
  const flap = inside && y - 10 === 8 - Math.abs(x - 11);
  return { x, y, lit: edge || flap };
});

function DotEnvelope() {
  return (
    <svg
      viewBox="0 0 230 310"
      preserveAspectRatio="xMidYMid slice"
      className="absolute inset-0 size-full"
      aria-hidden="true"
    >
      {FIELD.map((d) => (
        <circle
          key={`${d.x}-${d.y}`}
          cx={d.x * 10 + 5}
          cy={d.y * 10 + 5}
          r={d.lit ? 2.6 : 1}
          className={d.lit ? 'fill-brand-400' : 'fill-ink-700'}
        />
      ))}
    </svg>
  );
}

export function AuthLayout({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string;
  subtitle?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="min-h-screen bg-ink-50 p-2 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,42%)]">
      <main className="flex min-h-[calc(100vh-1rem)] flex-col px-4 py-6 sm:px-10">
        <Logo />
        <div className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center py-10">
          <h1 className="text-[1.75rem] leading-tight font-semibold tracking-[-0.025em] text-balance text-ink-900">
            {title}
          </h1>
          {subtitle && <p className="mt-2 text-sm text-ink-600">{subtitle}</p>}
          <div className="mt-8">{children}</div>
          {footer && <div className="mt-8 text-sm text-ink-600">{footer}</div>}
        </div>
      </main>
      <aside className="relative hidden overflow-hidden rounded-xl bg-ink-900 lg:block">
        <DotEnvelope />
      </aside>
    </div>
  );
}
