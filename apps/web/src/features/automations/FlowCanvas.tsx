import { useEffect, useState, type ReactNode } from 'react';
import {
  NODE_LABELS,
  NODE_TYPES,
  type AutomationGraph,
  type AutomationIssue,
  type AutomationNode,
  type AutomationTrigger,
  type NodeType,
} from '@mailora/shared';
import { Icon, type IconName } from '../../components/ui/Icon';
import { IconTile, type TileTone } from '../../components/ui/IconTile';
import { useMenuKeyboard } from '../../lib/use-menu-keyboard';
import { cn } from '../../lib/cn';
import { canMove, slotKey, type Slot } from './graph';
import { describeNode, describeTrigger, type Lookups } from './labels';

export type Selection = 'trigger' | string | null;

const DRAG_TYPE = 'application/x-mailora-step';
const number = new Intl.NumberFormat();

/** Each kind of step has its own icon and tint, so a workflow reads at a glance. */
export const NODE_LOOK: Record<NodeType, { icon: IconName; tone: TileTone }> = {
  send_email: { icon: 'mail', tone: 'blue' },
  wait: { icon: 'clock', tone: 'yellow' },
  condition: { icon: 'branch', tone: 'violet' },
  add_tag: { icon: 'tag', tone: 'green' },
  remove_tag: { icon: 'tag', tone: 'green' },
  update_field: { icon: 'edit', tone: 'green' },
  subscribe: { icon: 'user-plus', tone: 'green' },
  unsubscribe: { icon: 'user-minus', tone: 'green' },
  webhook: { icon: 'link', tone: 'neutral' },
};

interface Props {
  graph: AutomationGraph;
  trigger: AutomationTrigger;
  lookups: Lookups;
  selected: Selection;
  onSelect: (s: Selection) => void;
  issues: AutomationIssue[];
  steps: Record<string, { current: number; done: number }>;
  readOnly: boolean;
  /** Add a step of this type into the slot. */
  onAdd: (slot: Slot, type: NodeType) => void;
  /** Move a step (drag and drop, or the keyboard "Move" mode). */
  onMove: (id: string, slot: Slot) => void;
  /** The step being moved with the keyboard, if any. */
  moving: string | null;
  onCancelMove: () => void;
}

/**
 * The workflow, top to bottom: the trigger, then each step with a "+" between
 * steps to add one, and a condition's branches side by side. Steps can be
 * dragged onto a "+"; the step panel's "Move" button does the same from the
 * keyboard.
 */
export function FlowCanvas(props: Props) {
  const { graph, trigger, lookups, selected, onSelect, readOnly, moving } = props;
  const [dragging, setDragging] = useState<string | null>(null);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const issuesByNode = new Map<string, AutomationIssue[]>();
  for (const i of props.issues) {
    if (!i.nodeId) continue;
    issuesByNode.set(i.nodeId, [...(issuesByNode.get(i.nodeId) ?? []), i]);
  }
  const triggerIssues = props.issues.filter(
    (i) => i.nodeId === null && i.code.startsWith('TRIGGER'),
  );

  useEffect(() => {
    if (!moving) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onCancelMove();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [moving, props]);

  const insertPoint = (slot: Slot, after?: string) => (
    <InsertPoint
      key={slotKey(slot)}
      slot={slot}
      after={after}
      readOnly={readOnly}
      movingId={moving ?? dragging}
      canDrop={(id) => canMove(graph, id, slot)}
      onAdd={(type) => props.onAdd(slot, type)}
      onDrop={(id) => {
        setDragging(null);
        props.onMove(id, slot);
      }}
      keyboardMove={moving !== null}
    />
  );

  const chain = (id: string | null, depth: number): ReactNode => {
    if (id === null) return <EndMarker />;
    const node = byId.get(id);
    if (!node || depth > 60) return <EndMarker />;
    const card = (
      <NodeCard
        node={node}
        description={describeNode(node, lookups, graph.nodes)}
        selected={selected === node.id}
        onSelect={() => onSelect(node.id)}
        issues={issuesByNode.get(node.id) ?? []}
        counts={props.steps[node.id]}
        draggable={!readOnly}
        moving={moving === node.id}
        onDragStart={() => setDragging(node.id)}
        onDragEnd={() => setDragging(null)}
      />
    );
    if (node.type === 'condition') {
      return (
        <>
          {card}
          <div className="grid w-full grid-cols-2 gap-4 pt-2">
            {(['yes', 'no'] as const).map((branch) => (
              <div key={branch} className="flex flex-col items-center">
                <span
                  className={cn(
                    'rounded-full px-2 py-0.5 text-xs font-semibold',
                    branch === 'yes' ? 'bg-success-50 text-success-700' : 'bg-ink-100 text-ink-700',
                  )}
                >
                  {branch === 'yes' ? 'Yes' : 'No'}
                </span>
                {insertPoint({ parent: node.id, branch }, describeNode(node, lookups, graph.nodes))}
                {chain(node[branch], depth + 1)}
              </div>
            ))}
          </div>
        </>
      );
    }
    return (
      <>
        {card}
        {insertPoint({ parent: node.id, branch: 'next' }, describeNode(node, lookups, graph.nodes))}
        {chain(node.next, depth + 1)}
      </>
    );
  };

  return (
    <div
      className="flex flex-col items-center gap-0 overflow-x-auto px-3 pt-6 pb-24 lg:min-h-[34rem]"
      aria-label="Workflow"
    >
      {moving && (
        <p className="mb-4 rounded-md bg-brand-50 px-3 py-2 text-sm text-brand-800" role="status">
          Choose “Move here” where the step should go, or press Escape to cancel.
        </p>
      )}
      <button
        type="button"
        onClick={() => onSelect('trigger')}
        aria-pressed={selected === 'trigger'}
        className={cn(
          'flex w-full max-w-sm items-center gap-3 rounded-lg border bg-white p-3 text-left shadow-sm transition hover:border-ink-400',
          selected === 'trigger' ? 'border-brand-500 ring-4 ring-brand-100' : 'border-ink-200',
        )}
      >
        <IconTile tone="brand">
          <Icon name="bolt" />
        </IconTile>
        <span className="min-w-0">
          <span className="block text-xs text-ink-600">Trigger</span>
          <span className="mt-0.5 block text-sm font-medium text-ink-900">
            {describeTrigger(trigger, lookups)}
          </span>
          {triggerIssues.length > 0 && (
            <span className="mt-2 block text-xs text-danger-700">{triggerIssues[0]!.message}</span>
          )}
        </span>
      </button>
      {insertPoint({ parent: null })}
      {chain(graph.start, 0)}
    </div>
  );
}

function EndMarker() {
  return (
    <div className="flex flex-col items-center">
      <span className="rounded-full border border-dashed border-ink-400 bg-ink-50 px-3 py-1 text-xs text-ink-600">
        End
      </span>
    </div>
  );
}

function NodeCard({
  node,
  description,
  selected,
  onSelect,
  issues,
  counts,
  draggable,
  moving,
  onDragStart,
  onDragEnd,
}: {
  node: AutomationNode;
  description: string;
  selected: boolean;
  onSelect: () => void;
  issues: AutomationIssue[];
  counts?: { current: number; done: number };
  draggable: boolean;
  moving: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
}) {
  const errors = issues.filter((i) => i.severity === 'error').length;
  const warnings = issues.length - errors;
  const look = NODE_LOOK[node.type];
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      draggable={draggable}
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_TYPE, node.id);
        e.dataTransfer.effectAllowed = 'move';
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      className={cn(
        'flex w-full max-w-sm items-center gap-3 rounded-lg border bg-white p-3 text-left shadow-sm transition hover:border-ink-400',
        selected ? 'border-brand-500 ring-4 ring-brand-100' : 'border-ink-200',
        moving && 'opacity-60 ring-2 ring-brand-400',
        draggable && 'cursor-grab active:cursor-grabbing',
      )}
    >
      <IconTile tone={look.tone}>
        <Icon name={look.icon} />
      </IconTile>
      <span className="min-w-0 flex-1">
        <span className="flex items-center justify-between gap-2">
          <span className="text-xs text-ink-600">{NODE_LABELS[node.type]}</span>
          {errors > 0 ? (
            <span className="rounded-full bg-danger-50 px-1.5 text-xs font-medium text-danger-700">
              {errors} {errors === 1 ? 'problem' : 'problems'}
            </span>
          ) : warnings > 0 ? (
            <span className="rounded-full bg-warning-50 px-1.5 text-xs font-medium text-warning-700">
              {warnings} {warnings === 1 ? 'warning' : 'warnings'}
            </span>
          ) : null}
        </span>
        <span className="mt-0.5 block truncate text-sm font-medium text-ink-900">
          {description}
        </span>
        {counts && (counts.current > 0 || counts.done > 0) && (
          <span className="mt-1 block text-xs text-ink-500">
            {number.format(counts.current)} here now · {number.format(counts.done)} done
          </span>
        )}
      </span>
    </button>
  );
}

function InsertPoint({
  slot,
  after,
  readOnly,
  movingId,
  canDrop,
  onAdd,
  onDrop,
  keyboardMove,
}: {
  slot: Slot;
  /** The step this slot follows, for the button's accessible name. */
  after?: string;
  readOnly: boolean;
  movingId: string | null;
  canDrop: (id: string) => boolean;
  onAdd: (type: NodeType) => void;
  onDrop: (id: string) => void;
  keyboardMove: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [over, setOver] = useState(false);
  const { triggerRef, menuRef, onKeyDown } = useMenuKeyboard(open, () => setOpen(false));
  const droppable = movingId !== null && canDrop(movingId);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open, menuRef]);

  const where =
    slot.parent === null
      ? 'at the start'
      : slot.branch === 'next'
        ? `after “${after ?? 'this step'}”`
        : `on the ${slot.branch === 'yes' ? 'Yes' : 'No'} branch of “${after ?? 'this check'}”`;

  return (
    <div
      className="relative flex flex-col items-center"
      onDragOver={(e) => {
        if (!droppable) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        const id = e.dataTransfer.getData(DRAG_TYPE);
        if (id && canDrop(id)) {
          e.preventDefault();
          onDrop(id);
        }
      }}
    >
      <span className="h-4 w-px bg-ink-400" aria-hidden="true" />
      {keyboardMove ? (
        droppable ? (
          <button
            type="button"
            aria-label={`Move here: ${where}`}
            onClick={() => onDrop(movingId!)}
            className="rounded-full border border-brand-400 bg-brand-50 px-3 py-0.5 text-xs font-medium text-brand-800 hover:bg-brand-100"
          >
            Move here
          </button>
        ) : (
          <span className="size-2 rounded-full bg-ink-300" aria-hidden="true" />
        )
      ) : readOnly ? (
        <span className="size-2 rounded-full bg-ink-300" aria-hidden="true" />
      ) : (
        <button
          type="button"
          ref={triggerRef}
          aria-label={`Add a step ${where}`}
          aria-expanded={open}
          aria-haspopup="menu"
          onClick={() => setOpen((v) => !v)}
          className={cn(
            'flex size-7 items-center justify-center rounded-full border bg-white text-ink-700 shadow-xs hover:border-brand-400 hover:text-brand-700',
            over || (droppable && movingId)
              ? 'border-brand-500 bg-brand-50 ring-2 ring-brand-200'
              : 'border-ink-300',
          )}
        >
          <Icon name="plus" className="size-3.5" />
        </button>
      )}
      <span className="h-4 w-px bg-ink-400" aria-hidden="true" />
      {open && (
        <div
          ref={menuRef}
          onKeyDown={onKeyDown}
          role="menu"
          aria-label="Step types"
          className="absolute top-10 z-10 w-60 rounded-lg border border-ink-200 bg-white p-1.5 shadow-lg"
        >
          {NODE_TYPES.map((type) => (
            <button
              key={type}
              type="button"
              role="menuitem"
              className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm font-medium text-ink-800 hover:bg-ink-100 focus:bg-ink-100 focus:outline-none"
              onClick={() => {
                setOpen(false);
                onAdd(type);
              }}
            >
              <IconTile size="sm" tone={NODE_LOOK[type].tone}>
                <Icon name={NODE_LOOK[type].icon} className="size-4" />
              </IconTile>
              {NODE_LABELS[type]}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
