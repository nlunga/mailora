import { describe, expect, it } from 'vitest';
import { graphIssues, type AutomationGraph, type AutomationNode } from '@mailora/shared';
import {
  canMove,
  emailsBefore,
  insertNode,
  moveNode,
  removalCount,
  removeNode,
  slotOf,
} from './graph';

const wait = (id: string): AutomationNode => ({
  id,
  type: 'wait',
  config: { amount: 1, unit: 'days' },
  next: null,
});
const email = (id: string): AutomationNode => ({
  id,
  type: 'send_email',
  config: { campaignId: '11111111-1111-4111-8111-111111111111' },
  next: null,
});
const cond = (id: string, nodeId = 'ne'): AutomationNode => ({
  id,
  type: 'condition',
  config: { rule: { kind: 'email_activity', nodeId, action: 'opened' } },
  yes: null,
  no: null,
});

/** start → ne → nw → nc(yes: ny, no: nn) */
function sample(): AutomationGraph {
  let g: AutomationGraph = { start: null, nodes: [] };
  g = insertNode(g, { parent: null }, email('ne'));
  g = insertNode(g, { parent: 'ne', branch: 'next' }, wait('nw'));
  g = insertNode(g, { parent: 'nw', branch: 'next' }, cond('nc'));
  g = insertNode(g, { parent: 'nc', branch: 'yes' }, wait('ny'));
  g = insertNode(g, { parent: 'nc', branch: 'no' }, wait('nn'));
  return g;
}

const order = (g: AutomationGraph) => {
  const out: string[] = [];
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const walk = (id: string | null) => {
    if (!id) return;
    const n = byId.get(id)!;
    out.push(id);
    if (n.type === 'condition') {
      walk(n.yes);
      walk(n.no);
    } else walk(n.next);
  };
  walk(g.start);
  return out;
};

describe('workflow editing', () => {
  it('inserts before the step in the slot, and builds a valid tree', () => {
    const g = sample();
    expect(order(g)).toEqual(['ne', 'nw', 'nc', 'ny', 'nn']);
    expect(graphIssues(g).filter((i) => i.severity === 'error')).toEqual([]);
    const h = insertNode(g, { parent: 'ne', branch: 'next' }, wait('nx'));
    expect(order(h)).toEqual(['ne', 'nx', 'nw', 'nc', 'ny', 'nn']);
    // A condition inserted mid-path keeps what followed on its "yes" branch.
    const k = insertNode(g, { parent: null }, cond('nk', 'zz'));
    expect(k.start).toBe('nk');
    expect(k.nodes.find((n) => n.id === 'nk')).toEqual(
      expect.objectContaining({ yes: 'ne', no: null }),
    );
  });

  it('removes a step (the next moves up) or a condition with its branches', () => {
    const g = sample();
    expect(order(removeNode(g, 'nw'))).toEqual(['ne', 'nc', 'ny', 'nn']);
    expect(removalCount(g, 'nc')).toBe(3);
    const r = removeNode(g, 'nc');
    expect(order(r)).toEqual(['ne', 'nw']);
    expect(r.nodes).toHaveLength(2);
    expect(order(removeNode(g, 'ne'))[0]).toBe('nw');
  });

  it('moves a step, refusing moves into its own place', () => {
    const g = sample();
    expect(canMove(g, 'nw', { parent: 'ne', branch: 'next' })).toBe(false);
    expect(canMove(g, 'nw', { parent: 'nw', branch: 'next' })).toBe(false);
    const m = moveNode(g, 'nw', { parent: 'nc', branch: 'no' })!;
    expect(order(m)).toEqual(['ne', 'nc', 'ny', 'nw', 'nn']);
    expect(slotOf(m, 'nw')).toEqual({ parent: 'nc', branch: 'no' });
    expect(
      graphIssues(m).filter((i) => i.code !== 'CHECK_TOO_SOON' && i.severity === 'error'),
    ).toEqual([]);
  });

  it('moves a condition with its branches, never into them', () => {
    const g = sample();
    expect(canMove(g, 'nc', { parent: 'ny', branch: 'next' })).toBe(false);
    const m = moveNode(g, 'nc', { parent: 'ne', branch: 'next' });
    // "nw" would need to go on the condition's "yes" branch, which is taken.
    expect(m).toBeNull();
    const freed = removeNode(g, 'ny');
    const ok = moveNode(freed, 'nc', { parent: 'ne', branch: 'next' })!;
    expect(order(ok)).toEqual(['ne', 'nc', 'nw', 'nn']);
  });

  it('finds the emails sent before a step', () => {
    const g = sample();
    expect(emailsBefore(g, 'nc').map((n) => n.id)).toEqual(['ne']);
    expect(emailsBefore(g, 'ne')).toEqual([]);
  });
});
