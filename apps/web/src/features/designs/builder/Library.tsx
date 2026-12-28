import type { ReactNode } from 'react';
import { Icon, type IconName } from '../../../components/ui/Icon';
import { cn } from '../../../lib/cn';
import { EMAIL_BLOCK_TYPES, type EmailBlockType } from '@mailora/shared';
import { BLOCK_HINTS, BLOCK_LABELS, LAYOUTS, SECTIONS } from './blocks';
import { dispatchDrop, startDrag } from './Canvas';
import { useBuilder } from './context';
import { insertionTarget, type DragPayload } from './drop';
import { SavedSectionsGroup } from './reuse';

const BLOCK_ICONS: Record<EmailBlockType, IconName> = {
  heading: 'heading',
  text: 'text',
  image: 'image',
  button: 'button',
  divider: 'divider',
  spacer: 'spacer',
  social: 'share',
  menu: 'menu',
  video: 'play',
  html: 'code',
  rss: 'rss',
};

function LibraryItem({
  payload,
  title,
  hint,
  icon,
  tile = false,
}: {
  payload: DragPayload;
  title: string;
  hint: string;
  icon: ReactNode;
  /** A square with the name under the icon, for the grids of blocks and layouts. */
  tile?: boolean;
}) {
  const { state, dispatch, setDrag, setDropTarget } = useBuilder();
  return (
    <li>
      <button
        type="button"
        draggable
        onDragStart={(e) => startDrag(e, payload, setDrag)}
        onDragEnd={() => {
          setDrag(null);
          setDropTarget(null);
        }}
        onClick={() =>
          dispatchDrop(dispatch, payload, insertionTarget(state.doc, state.selection, payload))
        }
        className={cn(
          'flex w-full cursor-grab items-center rounded-md border border-ink-200 bg-white shadow-xs transition hover:border-ink-400 hover:shadow-sm focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:outline-none active:cursor-grabbing',
          tile
            ? 'h-20 flex-col justify-center gap-2 px-1 text-center'
            : 'gap-2.5 px-2.5 py-2 text-left',
        )}
        aria-label={`Add ${title}`}
        title={`${hint}. Drag onto the email, or click to add after the selection.`}
      >
        <span
          aria-hidden="true"
          className={cn(
            'flex shrink-0 items-center justify-center text-ink-700',
            !tile && 'size-7 rounded-sm bg-ink-100',
          )}
        >
          {icon}
        </span>
        <span className="min-w-0 max-w-full">
          <span className={cn('block font-medium text-ink-900', tile ? 'text-xs' : 'text-sm')}>
            {title}
          </span>
          {!tile && <span className="block truncate text-xs text-ink-500">{hint}</span>}
        </span>
      </button>
    </li>
  );
}

function Group({
  title,
  grid = false,
  children,
}: {
  title: string;
  grid?: boolean;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2 px-3 py-3">
      <h2 className="px-1 text-sm font-semibold text-ink-900">{title}</h2>
      <ul className={grid ? 'grid grid-cols-2 gap-2' : 'flex flex-col gap-1.5'}>{children}</ul>
    </section>
  );
}

export function Library() {
  const { allowRss } = useBuilder();
  return (
    <div className="flex flex-col">
      <p className="px-4 pt-3 text-xs text-ink-500">
        Drag onto the email, or click to add after the selected item.
      </p>
      <section className="flex flex-col gap-2 pt-3">
        <h2 className="px-4 text-sm font-semibold text-ink-900">Saved sections</h2>
        <SavedSectionsGroup />
      </section>
      <Group title="Blocks" grid>
        {/* RSS posts belong to RSS campaigns only (ADR-0029). */}
        {EMAIL_BLOCK_TYPES.filter((type) => type !== 'rss' || allowRss).map((type) => (
          <LibraryItem
            key={type}
            payload={{ kind: 'new-block', blockType: type }}
            title={BLOCK_LABELS[type]}
            hint={BLOCK_HINTS[type]}
            icon={<Icon name={BLOCK_ICONS[type]} className="size-5" />}
            tile
          />
        ))}
      </Group>
      <Group title="Sections">
        {SECTIONS.map((s) => (
          <LibraryItem
            key={s.key}
            payload={{ kind: 'section', key: s.key }}
            title={s.label}
            hint={s.hint}
            icon={<Icon name="section" className="size-4" />}
          />
        ))}
      </Group>
      <Group title="Layouts" grid>
        {LAYOUTS.map((l) => (
          <LibraryItem
            key={l.key}
            payload={{ kind: 'layout', widths: l.widths }}
            title={l.label}
            hint="Empty columns to fill with blocks"
            tile
            icon={
              <span className="flex h-5 w-8 gap-0.5">
                {(typeof l.widths === 'number' ? Array<number>(l.widths).fill(1) : l.widths).map(
                  (w, i) => (
                    <span key={i} className="rounded-[1px] bg-ink-500" style={{ flex: w }} />
                  ),
                )}
              </span>
            }
          />
        ))}
      </Group>
    </div>
  );
}
