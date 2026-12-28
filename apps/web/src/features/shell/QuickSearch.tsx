import { useId, useState } from 'react';
import { useNavigate } from 'react-router';
import { Dialog } from '../../components/ui/Dialog';
import { Icon } from '../../components/ui/Icon';
import { cn } from '../../lib/cn';
import { useSession } from '../auth/session';
import { findDestinations, type Destination } from './nav';

/**
 * Jump to any page by name (Ctrl or ⌘ + K). A combobox: focus stays in the
 * field, arrow keys move through the list and Enter opens the marked page.
 */
export function QuickSearch({ onClose }: { onClose: () => void }) {
  const id = useId();
  const navigate = useNavigate();
  const permissions = useSession().activeOrganisation?.permissions ?? [];
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const results = findDestinations(query, permissions);
  const active = results[Math.min(index, results.length - 1)];
  const optionId = (to: string) => `${id}-${to}`;

  const open = (d: Destination) => {
    onClose();
    if (d.external) window.open(d.to, '_blank', 'noopener');
    else navigate(d.to);
  };
  const move = (next: number) => {
    const at = (next + results.length) % results.length;
    setIndex(at);
    document.getElementById(optionId(results[at]!.to))?.scrollIntoView?.({ block: 'nearest' });
  };

  return (
    <Dialog title="Go to a page" onClose={onClose}>
      <div className="flex flex-col gap-3">
        <div className="relative">
          <Icon name="search" className="absolute top-3 left-3 text-ink-500" />
          <input
            autoFocus
            type="text"
            role="combobox"
            aria-label="Search pages"
            aria-expanded="true"
            aria-controls={`${id}-list`}
            aria-activedescendant={active ? optionId(active.to) : undefined}
            autoComplete="off"
            placeholder="Campaigns, billing, import…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setIndex(0);
            }}
            onKeyDown={(e) => {
              if (results.length === 0) return;
              const at = Math.min(index, results.length - 1);
              if (e.key === 'ArrowDown') move(at + 1);
              else if (e.key === 'ArrowUp') move(at - 1);
              else if (e.key === 'Enter' && active) open(active);
              else return;
              e.preventDefault();
            }}
            className="h-10.5 w-full rounded-md border border-ink-300 bg-white pr-3 pl-10 text-sm text-ink-900 placeholder:text-ink-500 focus:border-brand-500 focus:ring-4 focus:ring-brand-100 focus:outline-none"
          />
        </div>
        <ul
          id={`${id}-list`}
          role="listbox"
          aria-label="Pages"
          className="-mx-2 h-80 overflow-y-auto"
        >
          {results.map((d) => (
            <li
              key={d.to}
              id={optionId(d.to)}
              role="option"
              aria-selected={d === active}
              onClick={() => open(d)}
              onMouseMove={() => setIndex(results.indexOf(d))}
              className={cn(
                'flex cursor-pointer items-center gap-3 rounded-md px-3 py-2 text-sm',
                d === active ? 'bg-ink-100 text-ink-900' : 'text-ink-700',
              )}
            >
              <Icon name={d.icon} className={d === active ? 'text-brand-600' : 'text-ink-500'} />
              <span className="flex-1 font-medium">{d.label}</span>
              <span className="text-xs text-ink-500">{d.group}</span>
            </li>
          ))}
        </ul>
        <p
          role="status"
          className={results.length ? 'sr-only' : '-mt-80 pb-60 text-sm text-ink-600'}
        >
          {results.length
            ? `${results.length} ${results.length === 1 ? 'page' : 'pages'}`
            : `No page matches “${query.trim()}”.`}
        </p>
      </div>
    </Dialog>
  );
}
