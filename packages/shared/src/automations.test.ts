import { describe, expect, it } from 'vitest';
import {
  automationGraphSchema,
  automationNodeSchema,
  automationTriggerSchema,
  graphIssues,
  graphReferences,
  newNodeId,
  waitMinutes,
  type AutomationGraphInput,
} from './automations.js';

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const TAG = '22222222-2222-4222-8222-222222222222';

const graph = (input: AutomationGraphInput) => automationGraphSchema.parse(input);
const codes = (input: AutomationGraphInput) => graphIssues(graph(input)).map((i) => i.code);

const email = (id: string, next: string | null = null) => ({
  id,
  type: 'send_email' as const,
  config: { campaignId: CAMPAIGN },
  next,
});
const wait = (id: string, next: string | null = null) => ({
  id,
  type: 'wait' as const,
  config: { amount: 2, unit: 'days' as const },
  next,
});
const opened = (
  id: string,
  nodeId: string,
  yes: string | null = null,
  no: string | null = null,
) => ({
  id,
  type: 'condition' as const,
  config: { rule: { kind: 'email_activity' as const, nodeId, action: 'opened' as const } },
  yes,
  no,
});

describe('graphIssues', () => {
  it('accepts a linear workflow and a branching one', () => {
    expect(codes({ start: 'na', nodes: [email('na', 'nb'), wait('nb')] })).toEqual([]);
    expect(
      codes({
        start: 'na',
        nodes: [email('na', 'nb'), wait('nb', 'nc'), opened('nc', 'na', 'nd', null), wait('nd')],
      }),
    ).toEqual([]);
  });

  it('needs at least one step and an existing start', () => {
    expect(codes({ start: null, nodes: [] })).toEqual(['NO_STEPS']);
    expect(codes({ start: 'nz', nodes: [wait('na')] })).toEqual(['START_MISSING']);
  });

  it('refuses loops, shared steps, dangling links and unreachable steps', () => {
    expect(codes({ start: 'na', nodes: [wait('na', 'nb'), wait('nb', 'na')] })).toContain('LOOP');
    expect(codes({ start: 'na', nodes: [opened('na', 'nx', 'nb', 'nb'), wait('nb')] })).toContain(
      'SHARED_STEP',
    );
    expect(codes({ start: 'na', nodes: [wait('na', 'nq')] })).toContain('STEP_MISSING');
    expect(codes({ start: 'na', nodes: [wait('na'), wait('nb')] })).toEqual(['UNREACHABLE']);
    // A cycle away from the start is unreachable: never walked, and refused.
    expect(codes({ start: 'na', nodes: [wait('na'), wait('nb', 'nc'), wait('nc', 'nb')] })).toEqual(
      ['UNREACHABLE', 'UNREACHABLE'],
    );
  });

  it('refuses duplicate ids', () => {
    expect(codes({ start: 'na', nodes: [wait('na'), wait('na')] })).toContain('DUPLICATE_STEP');
  });

  it('checks an email check names an email earlier on the same path', () => {
    // No email before it.
    expect(codes({ start: 'na', nodes: [opened('na', 'nb'), email('nb')] })).toContain(
      'CONDITION_EMAIL',
    );
    // An email on the other branch does not count.
    expect(
      codes({
        start: 'na',
        nodes: [opened('na', 'nx', 'nb', 'nc'), email('nb'), opened('nc', 'nb'), email('nx')],
      }),
    ).toContain('CONDITION_EMAIL');
  });

  it('warns when an email is checked straight after sending', () => {
    const issues = graphIssues(
      graph({ start: 'na', nodes: [email('na', 'nb'), opened('nb', 'na')] }),
    );
    expect(issues).toEqual([
      expect.objectContaining({ code: 'CHECK_TOO_SOON', severity: 'warning' }),
    ]);
  });

  it('limits the depth of a path', () => {
    const nodes = Array.from({ length: 41 }, (_, i) => wait(`n${i}`, i < 40 ? `n${i + 1}` : null));
    expect(codes({ start: 'n0', nodes })).toContain('TOO_DEEP');
  });
});

describe('schemas', () => {
  it('bounds waits at 365 days', () => {
    expect(waitMinutes(2, 'hours')).toBe(120);
    expect(
      automationNodeSchema.safeParse({
        id: 'na',
        type: 'wait',
        config: { amount: 365, unit: 'days' },
      }).success,
    ).toBe(true);
    expect(
      automationNodeSchema.safeParse({
        id: 'na',
        type: 'wait',
        config: { amount: 366, unit: 'days' },
      }).success,
    ).toBe(false);
  });

  it('needs consent attested to add people to an audience', () => {
    const base = { id: 'na', type: 'subscribe', config: { audienceId: TAG } };
    expect(automationNodeSchema.safeParse(base).success).toBe(false);
    expect(
      automationNodeSchema.safeParse({ ...base, config: { ...base.config, consentAttested: true } })
        .success,
    ).toBe(true);
  });

  it('only takes web addresses for webhooks and plain step ids', () => {
    const hook = (url: string) =>
      automationNodeSchema.safeParse({ id: 'na', type: 'webhook', config: { url } }).success;
    expect(hook('https://hooks.example.com/in')).toBe(true);
    expect(hook('javascript:alert(1)')).toBe(false);
    expect(hook('ftp://example.com')).toBe(false);
    expect(automationNodeSchema.safeParse({ ...wait('x'), id: '../a' }).success).toBe(false);
  });

  it('defaults trigger options', () => {
    expect(automationTriggerSchema.parse({ type: 'subscribed' })).toEqual({
      type: 'subscribed',
      includeImports: false,
    });
    expect(automationTriggerSchema.parse({ type: 'date', fieldId: TAG })).toEqual({
      type: 'date',
      fieldId: TAG,
      offsetDays: 0,
      yearly: false,
    });
  });

  it('caps the number of steps', () => {
    const nodes = Array.from({ length: 61 }, (_, i) => wait(`n${i}`));
    expect(automationGraphSchema.safeParse({ start: 'n0', nodes }).success).toBe(false);
  });
});

describe('helpers', () => {
  it('lists references and makes unused ids', () => {
    const g = graph({
      start: 'na',
      nodes: [email('na', 'nb'), { id: 'nb', type: 'add_tag', config: { tagId: TAG }, next: null }],
    });
    const refs = graphReferences(g);
    expect([...refs.campaignIds]).toEqual([CAMPAIGN]);
    expect([...refs.tagIds]).toEqual([TAG]);
    const values = [0, 0, 0.5];
    const id = newNodeId(
      graph({ start: 'n000000', nodes: [wait('n000000')] }),
      () => values.shift() ?? 0.9,
    );
    expect(id).not.toBe('n000000');
    expect(id).toMatch(/^n[a-z0-9]{6}$/);
  });
});
