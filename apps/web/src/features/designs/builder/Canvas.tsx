import { memo, useCallback, type CSSProperties, type DragEvent, type ReactNode } from 'react';
import {
  EMAIL_FONTS,
  type Box,
  type EmailBlock,
  type EmailColumn,
  type EmailRow,
  type EmailSettings,
  type SocialNetwork,
} from '@mailora/shared';
import { cn } from '../../../lib/cn';
import { BLOCK_LABELS } from './blocks';
import { DEVICE_WIDTHS, useBuilder, useStable } from './context';
import { EditableText } from './EditableText';
import { BarHost } from './FloatingBar';
import { applyDrop, isBlockPayload, type DragPayload, type DropTarget } from './drop';
import {
  duplicateBlock,
  duplicateRow,
  moveBlock,
  moveRow,
  removeBlock,
  removeRow,
  rowIndex,
  updateBlock,
  findBlock,
  parentsOf,
  type BuilderAction,
  type Selection,
} from './model';

/** The backgrounds the email renderer (MJML) puts behind the icons. */
const SOCIAL_COLOURS: Record<SocialNetwork, string> = {
  facebook: '#3b5998',
  x: '#000000',
  instagram: '#3f729b',
  linkedin: '#0077b5',
  youtube: '#eb3323',
  pinterest: '#bd081c',
  github: '#000000',
  web: '#4bade9',
};

const HEADING_SIZES = { 1: 32, 2: 24, 3: 20 } as const;
const padding = (b: Box) => `${b.top}px ${b.right}px ${b.bottom}px ${b.left}px`;
const font = (key: keyof typeof EMAIL_FONTS | undefined, fallback: keyof typeof EMAIL_FONTS) =>
  EMAIL_FONTS[key ?? fallback].stack;

export const DRAG_MIME = 'application/x-mailora-builder';

/** Start dragging: the payload lives in the builder (dataTransfer is unreadable during dragover). */
export function startDrag(
  e: DragEvent,
  payload: DragPayload,
  setDrag: (payload: DragPayload | null) => void,
) {
  setDrag(payload);
  e.dataTransfer.effectAllowed =
    payload.kind === 'block' || payload.kind === 'row' ? 'move' : 'copy';
  e.dataTransfer.setData(DRAG_MIME, payload.kind);
  // Firefox needs some text data to start a drag.
  e.dataTransfer.setData('text/plain', '');
}

/** The index among `selector` children of `container` that a pointer at `y` falls before. */
function indexAt(container: Element, selector: string, y: number): number {
  const items = Array.from(container.querySelectorAll(`:scope > ${selector}`));
  for (let i = 0; i < items.length; i++) {
    const r = items[i]!.getBoundingClientRect();
    if (y < r.top + r.height / 2) return i;
  }
  return items.length;
}

function sameTarget(a: DropTarget | null, b: DropTarget): boolean {
  if (!a || a.kind !== b.kind || a.index !== b.index) return false;
  return a.kind === 'rows' || (b.kind === 'column' && a.columnId === b.columnId);
}

export function Canvas() {
  const {
    state,
    dispatch,
    device,
    getDrag,
    setDrag,
    dropTarget,
    setDropTarget,
    readOnly,
    issuesById,
  } = useBuilder();
  const { settings, rows } = state.doc;
  // Each row gets the selection and drop target only when they concern it,
  // so the other (memoised) rows skip re-rendering.
  const selection = state.selection;
  const selectedRowId = selection ? parentsOf(state.doc, selection.id).rowId : null;
  const dropRowId =
    dropTarget?.kind === 'column' ? parentsOf(state.doc, dropTarget.columnId).rowId : null;
  const mobile = device === 'mobile';
  const frameWidth = DEVICE_WIDTHS[device] || undefined;

  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    const payload = getDrag();
    if (!payload || readOnly) return;
    e.preventDefault();
    const list = e.currentTarget.querySelector('[data-rows]');
    if (!list) return;
    const target: DropTarget = { kind: 'rows', index: indexAt(list, '[data-row-id]', e.clientY) };
    if (!sameTarget(dropTarget, target)) setDropTarget(target);
  };
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const payload = getDrag();
    const target = dropTarget;
    setDrag(null);
    setDropTarget(null);
    if (!payload || !target || readOnly) return;
    dispatchDrop(dispatch, payload, target);
  };

  return (
    <div
      // Room above the first block for its bar, which takes two lines on a phone.
      className="min-h-full px-4 pt-20 pb-8 sm:pt-12"
      style={{ backgroundColor: settings.backgroundColor }}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropTarget(null);
      }}
      onClick={() => dispatch({ type: 'select', selection: null })}
    >
      <div
        className={cn(
          'mx-auto transition-[width]',
          frameWidth !== undefined && 'rounded-lg ring-1 ring-ink-300/60',
        )}
        style={{ width: frameWidth, maxWidth: '100%' }}
      >
        <div
          data-rows
          className="mx-auto"
          style={{
            width: mobile ? '100%' : settings.width,
            maxWidth: '100%',
            fontFamily: font(settings.fontFamily, 'arial'),
            fontSize: settings.fontSize,
            lineHeight: settings.lineHeight,
            color: settings.textColor,
          }}
        >
          {rows.length === 0 && (
            <div className="rounded-md border-2 border-dashed border-ink-300 bg-white/80 px-6 py-16 text-center font-sans text-sm text-ink-500">
              {readOnly
                ? 'This email is empty.'
                : 'Drag a section or block here from the left, or click one to add it.'}
            </div>
          )}
          {rows.map((row, i) => (
            <RowSlot
              key={row.id}
              index={i}
              active={dropTarget?.kind === 'rows' && dropTarget.index === i}
            >
              <RowView
                row={row}
                settings={settings}
                mobile={mobile}
                selection={selectedRowId === row.id ? selection : null}
                dropTarget={dropRowId === row.id ? dropTarget : null}
                issuesById={issuesById}
              />
            </RowSlot>
          ))}
          {dropTarget?.kind === 'rows' && dropTarget.index === rows.length && rows.length > 0 && (
            <DropLine />
          )}
        </div>
      </div>
    </div>
  );
}

export function dispatchDrop(
  dispatch: React.Dispatch<BuilderAction>,
  payload: DragPayload,
  target: DropTarget,
) {
  dispatch({ type: 'edit', apply: (doc) => applyDrop(doc, payload, target) });
}

function DropLine() {
  return <div aria-hidden="true" className="my-0.5 h-1 rounded-full bg-brand-500" />;
}

function RowSlot({
  index: _index,
  active,
  children,
}: {
  index: number;
  active: boolean;
  children: ReactNode;
}) {
  return (
    <>
      {active && <DropLine />}
      {children}
    </>
  );
}

const RowView = memo(function RowView({
  row,
  settings,
  mobile,
  selection,
  dropTarget,
  issuesById,
}: {
  row: EmailRow;
  settings: EmailSettings;
  mobile: boolean;
  /** The selection, if it is this row or inside it. */
  selection: Selection;
  /** The drop target, if it is a column of this row. */
  dropTarget: DropTarget | null;
  issuesById: Map<string, unknown[]>;
}) {
  const { dispatch, readOnly, setDrag } = useStable();
  const selected = selection?.kind === 'row' && selection.id === row.id;
  const hidden =
    (mobile && row.visibility === 'desktop') || (!mobile && row.visibility === 'mobile');
  const stack = mobile && row.stackOnMobile;
  const issues = issuesById.get(row.id)?.length ?? 0;

  return (
    <div
      data-row-id={row.id}
      className={cn(
        'group/row relative outline-offset-[-1px] focus-visible:outline-2 focus-visible:outline-brand-700',
        selected
          ? 'outline-2 outline-brand-500'
          : !readOnly && 'hover:outline hover:outline-1 hover:outline-brand-300',
        hidden && 'opacity-40',
      )}
      style={{
        backgroundColor:
          row.backgroundColor ?? (row.fullWidth ? undefined : settings.contentBackgroundColor),
      }}
      tabIndex={readOnly ? undefined : 0}
      role="group"
      aria-label={`${row.name || 'Section'}${row.showIf ? ', shown to some contacts' : ''}${selected ? ' (selected)' : ''}`}
      onFocus={(e) => {
        // Keyboard users select a section by tabbing to it.
        if (e.target === e.currentTarget && !selected) {
          dispatch({ type: 'select', selection: { kind: 'row', id: row.id } });
        }
      }}
      onClick={(e) => {
        e.stopPropagation();
        dispatch({ type: 'select', selection: { kind: 'row', id: row.id } });
      }}
    >
      <BarHost
        align="right"
        bar={
          selected &&
          !readOnly && (
            <ItemToolbar
              label={row.name || 'Section'}
              dragPayload={{ kind: 'row', id: row.id }}
              setDrag={setDrag}
              onMove={(dir) =>
                dispatch({
                  type: 'edit',
                  apply: (d) => moveRow(d, row.id, rowIndex(d, row.id) + (dir === 'up' ? -1 : 2)),
                })
              }
              onDuplicate={() =>
                dispatch({
                  type: 'edit',
                  apply: (d) => {
                    const r = duplicateRow(d, row.id);
                    return { doc: r.doc, select: { kind: 'row', id: r.id } };
                  },
                })
              }
              onDelete={() => dispatch({ type: 'edit', apply: (d) => removeRow(d, row.id) })}
            />
          )
        }
      >
        {hidden && (
          <span className="absolute top-1 left-1 z-10 rounded bg-ink-800 px-1.5 py-0.5 font-sans text-[10px] font-medium text-white">
            Hidden on {mobile ? 'mobile' : 'desktop'}
          </span>
        )}
        {row.showIf && (
          <span
            className={cn(
              'absolute right-1 z-10 rounded bg-brand-700 px-1.5 py-0.5 font-sans text-[10px] font-medium text-white',
              issues > 0 ? 'top-6' : 'top-1',
            )}
          >
            Shown to some contacts
          </span>
        )}
        {issues > 0 && <IssueDot count={issues} />}
        <div
          className={cn('flex', stack ? 'flex-col' : 'flex-row')}
          style={{ padding: padding(row.padding) }}
        >
          {row.columns.map((column) => (
            <ColumnView
              key={column.id}
              column={column}
              settings={settings}
              width={stack ? '100%' : `${column.width ?? 100 / row.columns.length}%`}
              selection={selection}
              dropTarget={dropTarget}
              issuesById={issuesById}
            />
          ))}
        </div>
      </BarHost>
    </div>
  );
});

function ColumnView({
  column,
  settings,
  width,
  selection,
  dropTarget,
  issuesById,
}: {
  column: EmailColumn;
  settings: EmailSettings;
  width: string;
  selection: Selection;
  dropTarget: DropTarget | null;
  issuesById: Map<string, unknown[]>;
}) {
  const { dispatch, readOnly, getDrag, setDrag, setDropTarget } = useStable();
  const selected = selection?.kind === 'column' && selection.id === column.id;
  const activeIndex =
    dropTarget?.kind === 'column' && dropTarget.columnId === column.id ? dropTarget.index : null;

  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    const payload = getDrag();
    if (!payload || readOnly || !isBlockPayload(payload)) return; // rows are handled by the canvas
    e.preventDefault();
    e.stopPropagation();
    const target: DropTarget = {
      kind: 'column',
      columnId: column.id,
      index: indexAt(e.currentTarget, '[data-block-id]', e.clientY),
    };
    if (!sameTarget(dropTarget, target)) setDropTarget(target);
  };
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    const payload = getDrag();
    if (!payload || !isBlockPayload(payload)) return;
    e.preventDefault();
    e.stopPropagation();
    const target = dropTarget;
    setDrag(null);
    setDropTarget(null);
    if (target && !readOnly) dispatchDrop(dispatch, payload, target);
  };

  return (
    <div
      data-column-id={column.id}
      className={cn(
        'relative min-h-12 min-w-0 outline-offset-[-1px] focus-visible:outline-2 focus-visible:outline-brand-700',
        selected && 'outline-2 outline-dashed outline-brand-500',
        column.verticalAlign === 'middle' && 'self-center',
        column.verticalAlign === 'bottom' && 'self-end',
      )}
      style={{
        width,
        flex: `0 0 ${width}`,
        backgroundColor: column.backgroundColor,
        padding: padding(column.padding),
      }}
      tabIndex={readOnly ? undefined : 0}
      role="group"
      aria-label={`Column${selected ? ' (selected)' : ''}`}
      onFocus={(e) => {
        if (e.target === e.currentTarget && !selected) {
          dispatch({ type: 'select', selection: { kind: 'column', id: column.id } });
        }
      }}
      onClick={(e) => {
        e.stopPropagation();
        dispatch({ type: 'select', selection: { kind: 'column', id: column.id } });
      }}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      {column.blocks.length === 0 && (
        <div
          data-empty-column
          className={cn(
            'm-2 flex min-h-16 items-center justify-center rounded border border-dashed font-sans text-xs',
            activeIndex !== null
              ? 'border-brand-500 bg-brand-50 text-brand-700'
              : 'border-ink-300 text-ink-400',
          )}
        >
          {readOnly ? 'Empty column' : 'Drop a block here'}
        </div>
      )}
      {column.blocks.map((block, i) => (
        <div key={block.id} data-block-id={block.id}>
          {activeIndex === i && <DropLine />}
          <BlockFrame
            block={block}
            settings={settings}
            selected={selection?.kind === 'block' && selection.id === block.id}
            issueCount={issuesById.get(block.id)?.length ?? 0}
          />
        </div>
      ))}
      {activeIndex !== null && activeIndex === column.blocks.length && column.blocks.length > 0 && (
        <DropLine />
      )}
    </div>
  );
}

function IssueDot({ count }: { count: number }) {
  return (
    <span
      className="absolute top-1 right-1 z-10 flex size-4 items-center justify-center rounded-full bg-warning-600 font-sans text-[10px] font-bold text-white"
      title={`${count} ${count === 1 ? 'issue' : 'issues'}`}
    >
      !
    </span>
  );
}

const BlockFrame = memo(function BlockFrame({
  block,
  settings,
  selected,
  issueCount: issues,
}: {
  block: EmailBlock;
  settings: EmailSettings;
  selected: boolean;
  issueCount: number;
}) {
  const { dispatch, readOnly, setDrag } = useStable();

  return (
    <div
      tabIndex={readOnly ? undefined : 0}
      role="group"
      aria-label={`${BLOCK_LABELS[block.type]} block${selected ? ' (selected)' : ''}`}
      // Focus anywhere in the block (tabbing to it or into its text) selects it.
      onFocus={() => {
        if (!selected) dispatch({ type: 'select', selection: { kind: 'block', id: block.id } });
      }}
      onKeyDown={(e) => {
        // Enter on the block itself starts editing its text, if it has any.
        if (e.key === 'Enter' && e.target === e.currentTarget) {
          const editor = e.currentTarget.querySelector<HTMLElement>('[contenteditable]');
          if (editor) {
            e.preventDefault();
            editor.focus();
          }
        }
      }}
      className={cn(
        'relative outline-offset-[-1px] focus-visible:outline-2 focus-visible:outline-brand-700',
        selected
          ? 'outline-2 outline-brand-600'
          : !readOnly && 'hover:outline hover:outline-1 hover:outline-brand-400',
      )}
      onClick={(e) => {
        e.stopPropagation();
        if (!selected) dispatch({ type: 'select', selection: { kind: 'block', id: block.id } });
      }}
    >
      <BarHost
        align="left"
        bar={
          selected &&
          !readOnly && (
            <ItemToolbar
              label={BLOCK_LABELS[block.type]}
              dragPayload={{ kind: 'block', id: block.id }}
              setDrag={setDrag}
              onMove={(dir) =>
                dispatch({
                  type: 'edit',
                  apply: (d) => {
                    const at = findBlock(d, block.id);
                    if (!at) return d;
                    const columnId = d.rows[at.row]!.columns[at.column]!.id;
                    return moveBlock(d, block.id, columnId, at.index + (dir === 'up' ? -1 : 2));
                  },
                })
              }
              onDuplicate={() =>
                dispatch({
                  type: 'edit',
                  apply: (d) => {
                    const r = duplicateBlock(d, block.id);
                    return { doc: r.doc, select: { kind: 'block', id: r.id } };
                  },
                })
              }
              onDelete={() => dispatch({ type: 'edit', apply: (d) => removeBlock(d, block.id) })}
            />
          )
        }
      >
        {issues > 0 && <IssueDot count={issues} />}
        <BlockContent block={block} settings={settings} />
      </BarHost>
    </div>
  );
});

function ItemToolbar({
  label,
  dragPayload,
  setDrag,
  onMove,
  onDuplicate,
  onDelete,
}: {
  label: string;
  dragPayload: DragPayload;
  setDrag: (payload: DragPayload | null) => void;
  onMove: (dir: 'up' | 'down') => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const btn =
    'flex h-7 min-w-7 items-center justify-center rounded px-1 text-white hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-white';
  const act = (action: () => void) => () => {
    const el = document.activeElement;
    if (el instanceof HTMLElement && el.isContentEditable) el.blur(); // Finish the text first.
    action();
  };
  return (
    <div
      className="flex grow items-center gap-0.5 self-stretch bg-brand-600 p-1 text-white"
      // Pressing a button leaves the text being edited alone until the click:
      // losing focus would take the formatting away and move the button.
      onMouseDown={(e) => {
        if ((e.target as Element).closest('button')) e.preventDefault();
      }}
    >
      <span
        draggable
        role="img"
        aria-label={`Drag ${label}`}
        title="Drag to move"
        className="cursor-grab px-1 select-none active:cursor-grabbing"
        onDragStart={(e) => startDrag(e, dragPayload, setDrag)}
        onDragEnd={() => setDrag(null)}
      >
        ⠿
      </span>
      <span className="pr-1 font-medium">{label}</span>
      <button
        type="button"
        className={btn}
        aria-label={`Move ${label} up`}
        title="Move up (Alt+↑)"
        onClick={act(() => onMove('up'))}
      >
        ↑
      </button>
      <button
        type="button"
        className={btn}
        aria-label={`Move ${label} down`}
        title="Move down (Alt+↓)"
        onClick={act(() => onMove('down'))}
      >
        ↓
      </button>
      <button
        type="button"
        className={btn}
        aria-label={`Duplicate ${label}`}
        title="Duplicate (Ctrl+D)"
        onClick={act(onDuplicate)}
      >
        ⧉
      </button>
      <button
        type="button"
        className={btn}
        aria-label={`Delete ${label}`}
        title="Delete (Del)"
        onClick={act(onDelete)}
      >
        ✕
      </button>
    </div>
  );
}

/** A close visual approximation of each block. The preview shows the real rendered email. */
function BlockContent({ block, settings }: { block: EmailBlock; settings: EmailSettings }) {
  const { dispatch, readOnly, mergeTags } = useStable();
  const edit = useCallback(
    (patch: Partial<EmailBlock>, group: string) =>
      dispatch({
        type: 'edit',
        apply: (d) => updateBlock(d, block.id, patch),
        group: `${group}:${block.id}`,
      }),
    [dispatch, block.id],
  );
  const onHistory = (kind: 'undo' | 'redo') => dispatch({ type: kind });
  const onEscape = () => dispatch({ type: 'select', selection: { kind: 'block', id: block.id } });
  const wrap: CSSProperties = { padding: padding(block.padding) };

  switch (block.type) {
    case 'heading': {
      const style: CSSProperties = {
        margin: 0,
        textAlign: block.align,
        color: block.color ?? settings.textColor,
        fontFamily: font(block.fontFamily ?? settings.headingFontFamily, settings.fontFamily),
        fontSize: block.fontSize ?? HEADING_SIZES[block.level],
        fontWeight: block.fontWeight ?? 700,
        lineHeight: block.lineHeight ?? 1.25,
        letterSpacing: block.letterSpacing,
      };
      return (
        <div style={wrap}>
          <EditableText
            mode="inline"
            label={`Heading ${block.level} text`}
            value={block.text}
            onChange={(text) => edit({ text }, 'heading')}
            style={style}
            linkColor={settings.linkColor}
            readOnly={readOnly}
            mergeTags={mergeTags}
            onHistory={onHistory}
            onEscape={onEscape}
          />
        </div>
      );
    }
    case 'text':
      return (
        <div style={wrap}>
          <EditableText
            mode="rich"
            label="Text"
            value={block.content}
            onChange={(content) => edit({ content }, 'text')}
            style={{
              textAlign: block.align,
              color: block.color ?? settings.textColor,
              fontFamily: font(block.fontFamily, settings.fontFamily),
              fontSize: block.fontSize ?? settings.fontSize,
              lineHeight: block.lineHeight ?? settings.lineHeight,
              letterSpacing: block.letterSpacing,
            }}
            className="[&>*:last-child]:!mb-0"
            linkColor={settings.linkColor}
            readOnly={readOnly}
            mergeTags={mergeTags}
            onHistory={onHistory}
            onEscape={onEscape}
          />
        </div>
      );
    case 'image':
      return (
        <div style={{ ...wrap, textAlign: block.align }}>
          <ImageView
            src={block.src}
            alt={block.alt}
            width={block.width}
            radius={block.borderRadius}
            label="Add an image address in the panel on the right"
          />
        </div>
      );
    case 'video':
      return (
        <div style={{ ...wrap, textAlign: block.align }}>
          <span className="relative inline-block max-w-full">
            <ImageView
              src={block.thumbnailSrc}
              alt={block.alt}
              width={block.width}
              radius={0}
              label="Add a thumbnail and video link"
            />
            <span
              aria-hidden="true"
              className="absolute inset-0 m-auto flex size-12 items-center justify-center rounded-full bg-black/60 text-xl text-white"
            >
              ▶
            </span>
          </span>
        </div>
      );
    case 'button':
      return (
        <div style={{ ...wrap, textAlign: block.align }}>
          <span
            className="inline-block"
            style={{
              backgroundColor: block.backgroundColor,
              color: block.textColor,
              borderRadius: block.borderRadius,
              fontSize: block.fontSize,
              fontWeight: block.fontWeight,
              fontFamily: font(settings.fontFamily, 'arial'),
              padding: `${block.paddingY}px ${block.paddingX}px`,
              width: block.fullWidth ? '100%' : undefined,
              textAlign: 'center',
              lineHeight: 1.2,
            }}
          >
            <EditableText
              mode="plain"
              label="Button label"
              value={block.label}
              maxLength={100}
              onChange={(label) => edit({ label }, 'label')}
              readOnly={readOnly}
              onHistory={onHistory}
              onEscape={onEscape}
            />
          </span>
        </div>
      );
    case 'divider':
      return (
        <div
          style={{
            ...wrap,
            display: 'flex',
            justifyContent:
              block.align === 'left'
                ? 'flex-start'
                : block.align === 'right'
                  ? 'flex-end'
                  : 'center',
          }}
        >
          <hr
            style={{
              width: `${block.width}%`,
              border: 0,
              borderTop: `${block.thickness}px ${block.style} ${block.color}`,
              margin: 0,
            }}
          />
        </div>
      );
    case 'spacer':
      return (
        <div
          style={{ ...wrap, height: block.height }}
          className={cn(
            !readOnly &&
              'bg-[repeating-linear-gradient(45deg,transparent,transparent_6px,rgb(201_63_12/0.07)_6px,rgb(201_63_12/0.07)_12px)]',
          )}
        >
          <span className="sr-only">Spacer, {block.height} pixels</span>
        </div>
      );
    case 'social':
      return (
        <div style={{ ...wrap, textAlign: block.align }}>
          {block.items.length === 0 && (
            <span className="font-sans text-xs text-ink-500">Add social links in the panel</span>
          )}
          {block.items.map((item, i) => (
            <span
              key={i}
              title={item.network}
              className="mx-1 inline-flex items-center justify-center overflow-hidden rounded-[3px]"
              style={{
                width: block.iconSize,
                height: block.iconSize,
                backgroundColor: SOCIAL_COLOURS[item.network],
              }}
            >
              <img src={`/email-icons/v1/${item.network}.png`} alt="" className="size-full" />
            </span>
          ))}
        </div>
      );
    case 'menu':
      return (
        <div
          style={{
            ...wrap,
            textAlign: block.align,
            color: block.color ?? settings.linkColor,
            fontSize: block.fontSize ?? 14,
          }}
        >
          {block.items.length === 0 && (
            <span className="font-sans text-xs text-ink-500">Add links in the panel</span>
          )}
          {block.items.map((item, i) => (
            <span key={i} className="mx-2 inline-block">
              {item.label || 'Link'}
            </span>
          ))}
        </div>
      );
    case 'rss':
      return (
        <div style={wrap}>
          <div className="rounded border border-dashed border-brand-300 bg-brand-50/40 p-3 font-sans">
            <p className="text-xs font-semibold text-ink-700">RSS posts</p>
            <p className="mt-1 text-xs text-ink-600">
              Each issue shows the feed’s new posts here: the title
              {block.showSummary ? ', the first lines' : ''}
              {block.buttonLabel ? ` and a “${block.buttonLabel}” button` : ', linked'}. The preview
              shows sample posts.
            </p>
          </div>
        </div>
      );
    case 'html':
      // Never injected into the app: the sanitised result is visible in the preview.
      return (
        <div style={wrap}>
          <div className="rounded border border-ink-200 bg-ink-50 p-3 font-sans">
            <p className="text-xs font-semibold text-ink-700">HTML block</p>
            <pre className="mt-1 max-h-24 overflow-hidden font-mono text-[11px] whitespace-pre-wrap text-ink-500">
              {block.html.slice(0, 300) || 'Empty'}
            </pre>
            <p className="mt-1 text-[11px] text-ink-500">Shown sanitised in the preview.</p>
          </div>
        </div>
      );
  }
}

function ImageView({
  src,
  alt,
  width,
  radius,
  label,
}: {
  src: string;
  alt: string;
  width?: number;
  radius: number;
  label: string;
}) {
  // Merge tags in an address are filled in at send time: show the placeholder until then.
  if (!src || src.includes('{{')) {
    return (
      <span
        className="inline-flex aspect-[2/1] w-full max-w-full flex-col items-center justify-center gap-1 rounded border border-dashed border-ink-300 bg-ink-50 font-sans text-xs text-ink-500"
        style={{ width: width ?? '100%' }}
      >
        <svg className="size-6 text-ink-400" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="3" y="5" width="18" height="14" rx="2" stroke="currentColor" strokeWidth="1.5" />
          <circle cx="9" cy="10" r="1.5" fill="currentColor" />
          <path d="m4 17 5-5 4 4 3-3 4 4" stroke="currentColor" strokeWidth="1.5" />
        </svg>
        {label}
      </span>
    );
  }
  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      draggable={false}
      className="inline-block h-auto max-w-full"
      style={{ width: width ?? '100%', borderRadius: radius }}
    />
  );
}
