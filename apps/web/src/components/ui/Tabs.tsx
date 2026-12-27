import { useRef, type KeyboardEvent, type ReactNode } from 'react';

/**
 * A tab list with the keyboard of the WAI-ARIA tabs pattern (AUD-134): one tab in the
 * tab order, arrow keys, Home and End move and select (automatic activation). Each tab
 * controls the panel that `tabPanelProps` gives the same `id` and value.
 */
export function TabList<T extends string>({
  id,
  label,
  tabs,
  value,
  onChange,
  className,
  tabClassName,
}: {
  id: string;
  label: string;
  tabs: ReadonlyArray<{ value: T; label: ReactNode }>;
  value: T;
  onChange: (value: T) => void;
  className?: string;
  tabClassName: (selected: boolean) => string;
}) {
  const list = useRef<HTMLDivElement>(null);
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = tabs.length - 1;
    const next =
      e.key === 'ArrowRight'
        ? index === last
          ? 0
          : index + 1
        : e.key === 'ArrowLeft'
          ? index === 0
            ? last
            : index - 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? last
              : null;
    if (next === null) return;
    e.preventDefault();
    onChange(tabs[next]!.value);
    list.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  };
  return (
    <div ref={list} role="tablist" aria-label={label} className={className}>
      {tabs.map((t, i) => {
        const selected = t.value === value;
        return (
          <button
            key={t.value}
            type="button"
            role="tab"
            id={`${id}-tab-${t.value}`}
            aria-controls={`${id}-panel-${t.value}`}
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            className={tabClassName(selected)}
            onClick={() => onChange(t.value)}
            onKeyDown={(e) => onKeyDown(e, i)}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
}

/** The panel of the selected tab: labelled by it, and reachable by Tab from the list. */
export const tabPanelProps = (id: string, value: string) => ({
  role: 'tabpanel' as const,
  id: `${id}-panel-${value}`,
  'aria-labelledby': `${id}-tab-${value}`,
  tabIndex: 0,
});
