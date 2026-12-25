/**
 * Editing an automation's workflow (ADR-0013): a tree drawn top to bottom.
 * A "slot" is a place a step can go: the start, or after a step (`next`, or a
 * condition's `yes`/`no` branch). Inserting into a slot puts the new step
 * before whatever was there.
 */
import { childIds, type AutomationGraph, type AutomationNode } from '@mailora/shared';

export type Slot = { parent: null } | { parent: string; branch: 'next' | 'yes' | 'no' };

export const slotKey = (slot: Slot) =>
  slot.parent === null ? 'start' : `${slot.parent}:${slot.branch}`;

function read(graph: AutomationGraph, slot: Slot): string | null {
  if (slot.parent === null) return graph.start;
  const parent = graph.nodes.find((n) => n.id === slot.parent);
  if (!parent) return null;
  return ((parent as Record<string, unknown>)[slot.branch] as string | null | undefined) ?? null;
}

function write(graph: AutomationGraph, slot: Slot, id: string | null): AutomationGraph {
  if (slot.parent === null) return { ...graph, start: id };
  return {
    ...graph,
    nodes: graph.nodes.map((n) =>
      n.id === slot.parent ? ({ ...n, [slot.branch]: id } as AutomationNode) : n,
    ),
  };
}

/** The slot a step hangs from. */
export function slotOf(graph: AutomationGraph, id: string): Slot | null {
  if (graph.start === id) return { parent: null };
  for (const n of graph.nodes) {
    if (n.type === 'condition') {
      if (n.yes === id) return { parent: n.id, branch: 'yes' };
      if (n.no === id) return { parent: n.id, branch: 'no' };
    } else if (n.next === id) {
      return { parent: n.id, branch: 'next' };
    }
  }
  return null;
}

/** Put `node` into `slot`; what was there follows it (on the "yes" branch of a condition). */
export function insertNode(
  graph: AutomationGraph,
  slot: Slot,
  node: AutomationNode,
): AutomationGraph {
  const displaced = read(graph, slot);
  const placed: AutomationNode =
    node.type === 'condition'
      ? { ...node, yes: displaced, no: null }
      : { ...node, next: displaced };
  return write({ ...graph, nodes: [...graph.nodes, placed] }, slot, node.id);
}

/** The step and everything after it. */
export function subtree(graph: AutomationGraph, id: string): Set<string> {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const out = new Set<string>();
  const walk = (nid: string) => {
    const n = byId.get(nid);
    if (!n || out.has(nid)) return;
    out.add(nid);
    for (const c of childIds(n)) walk(c);
  };
  walk(id);
  return out;
}

/**
 * Remove a step. Its next step moves up into its place; removing a condition
 * removes both of its branches (the caller confirms that).
 */
export function removeNode(graph: AutomationGraph, id: string): AutomationGraph {
  const node = graph.nodes.find((n) => n.id === id);
  const slot = slotOf(graph, id);
  if (!node) return graph;
  if (node.type === 'condition') {
    const gone = subtree(graph, id);
    const kept = { ...graph, nodes: graph.nodes.filter((n) => !gone.has(n.id)) };
    return slot ? write(kept, slot, null) : kept;
  }
  const kept = { ...graph, nodes: graph.nodes.filter((n) => n.id !== id) };
  return slot ? write(kept, slot, node.next) : kept;
}

/** Steps removed with `id` (more than one for a condition). */
export function removalCount(graph: AutomationGraph, id: string): number {
  const node = graph.nodes.find((n) => n.id === id);
  return node?.type === 'condition' ? subtree(graph, id).size : 1;
}

/** Whether a step can move to a slot: not into its own place or below itself. */
export function canMove(graph: AutomationGraph, id: string, slot: Slot): boolean {
  const node = graph.nodes.find((n) => n.id === id);
  if (!node) return false;
  const current = slotOf(graph, id);
  if (current && slotKey(current) === slotKey(slot)) return false;
  if (slot.parent === id) return false;
  // A condition moves with its branches: never into them.
  if (node.type === 'condition' && slot.parent !== null && subtree(graph, id).has(slot.parent)) {
    return false;
  }
  // A plain step dropped straight after itself is where it already is.
  if (node.type !== 'condition' && read(graph, slot) === id) return false;
  return true;
}

/**
 * Move a step to another slot. A plain step moves alone (its next step closes
 * the gap). A condition moves with its branches; a step already in the slot
 * goes on its "yes" branch, which must then be empty (otherwise null).
 */
export function moveNode(graph: AutomationGraph, id: string, slot: Slot): AutomationGraph | null {
  if (!canMove(graph, id, slot)) return null;
  const node = graph.nodes.find((n) => n.id === id)!;
  if (node.type !== 'condition') {
    const without = removeNode(graph, id);
    return insertNode(without, slot, { ...node, next: null });
  }
  const from = slotOf(graph, id);
  let g = from ? write(graph, from, null) : graph;
  const displaced = read(g, slot);
  if (displaced !== null && node.yes !== null) return null;
  g = write(g, slot, id);
  if (displaced !== null) {
    g = {
      ...g,
      nodes: g.nodes.map((n) => (n.id === id ? ({ ...n, yes: displaced } as AutomationNode) : n)),
    };
  }
  return g;
}

/** Earlier "Send email" steps on the path to `id` (for "opened / clicked" conditions). */
export function emailsBefore(graph: AutomationGraph, id: string): AutomationNode[] {
  const out: AutomationNode[] = [];
  let slot = slotOf(graph, id);
  const seen = new Set<string>();
  while (slot && slot.parent !== null && !seen.has(slot.parent)) {
    seen.add(slot.parent);
    const parent = graph.nodes.find((n) => n.id === slot!.parent);
    if (!parent) break;
    if (parent.type === 'send_email') out.unshift(parent);
    slot = slotOf(graph, parent.id);
  }
  return out;
}
