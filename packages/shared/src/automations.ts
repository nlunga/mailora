/**
 * Automations (brief §13, ADR-0013): a trigger enrols contacts of one
 * audience, and each contact then moves through a tree of steps.
 *
 * The workflow is a tree: every step has at most one parent, a condition has
 * a "yes" and a "no" branch, and other steps have one "next". A tree cannot
 * loop, so a contact always reaches the end; the builder draws it top to
 * bottom with branches side by side.
 */
import { z } from 'zod';
import { NO_CONTROL_CHARACTERS } from './schemas/auth.js';
import { segmentDefinitionSchema, type SegmentDefinition } from './segments.js';

export const AUTOMATION_LIMITS = {
  automations: 100,
  steps: 60,
  depth: 40,
  name: 120,
  waitDaysMax: 365,
  webhookUrl: 2048,
  fieldValue: 500,
  dateOffsetDays: 365,
  /** Steps one contact may take in one processing turn (a tree has no loops; this bounds work). */
  stepsPerTurn: 100,
  /** Webhook attempts before the contact's run fails. */
  webhookAttempts: 5,
  /** Days a finished run's step details are kept (the per-step totals stay) (AUD-202). */
  stepHistoryDays: 90,
  /** With re-entry allowed, a contact starts again at most once in this many hours. */
  reentryHours: 24,
  /**
   * A yearly date trigger with re-entry "once" means once a year: a contact
   * enters again once this many days have passed since their last entry.
   */
  yearlyReentryDays: 300,
  runsPageSize: 50,
} as const;

export const AUTOMATION_STATUSES = ['draft', 'active', 'paused'] as const;
export type AutomationStatus = (typeof AUTOMATION_STATUSES)[number];
export const AUTOMATION_STATUS_LABELS: Record<AutomationStatus, string> = {
  draft: 'Draft',
  active: 'Active',
  paused: 'Paused',
};

export const AUTOMATION_RUN_STATUSES = [
  'active',
  'waiting',
  'completed',
  'exited',
  'failed',
  'cancelled',
] as const;
export type AutomationRunStatus = (typeof AUTOMATION_RUN_STATUSES)[number];
export const AUTOMATION_RUN_STATUS_LABELS: Record<AutomationRunStatus, string> = {
  active: 'In progress',
  waiting: 'Waiting',
  completed: 'Completed',
  exited: 'Left early',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

export const AUTOMATION_REENTRY = ['once', 'repeat'] as const;
export type AutomationReentry = (typeof AUTOMATION_REENTRY)[number];

const nodeId = z.string().regex(/^n[a-z0-9]{1,15}$/, 'Invalid step id');
/** A contact's built-in name fields, or a custom field id. */
const contactField = z.union([z.enum(['first_name', 'last_name']), z.uuid()]);

export const TRIGGER_TYPES = [
  'subscribed',
  'tag_added',
  'field_updated',
  'date',
  'campaign_activity',
  'form_submitted',
  'order_placed',
  'cart_abandoned',
] as const;
export type TriggerType = (typeof TRIGGER_TYPES)[number];
export const TRIGGER_LABELS: Record<TriggerType, string> = {
  subscribed: 'Subscribes to the audience',
  tag_added: 'Gets a tag',
  field_updated: 'Has a field changed',
  date: 'Reaches a date',
  campaign_activity: 'Opens or clicks a campaign',
  form_submitted: 'Submits a form',
  order_placed: 'Places an order',
  cart_abandoned: 'Abandons a cart',
};

export const automationTriggerSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('subscribed'),
    /** Imports normally do not start automations (a welcome series to a whole list surprises people). */
    includeImports: z.boolean().default(false),
  }),
  z.object({ type: z.literal('tag_added'), tagId: z.uuid() }),
  z.object({ type: z.literal('field_updated'), field: contactField }),
  z.object({
    type: z.literal('date'),
    /** A custom field of type date. */
    fieldId: z.uuid(),
    /** Days before (negative) or after the date. */
    offsetDays: z
      .number()
      .int()
      .min(-AUTOMATION_LIMITS.dateOffsetDays)
      .max(AUTOMATION_LIMITS.dateOffsetDays)
      .default(0),
    /** Every year on the date (birthdays, anniversaries), or once. */
    yearly: z.boolean().default(false),
  }),
  z.object({
    type: z.literal('campaign_activity'),
    campaignId: z.uuid(),
    action: z.enum(['opened', 'clicked']),
  }),
  /** A sign-up form (ADR-0014): when the person becomes subscribed through it. */
  z.object({ type: z.literal('form_submitted'), formId: z.uuid() }),
  /** E-commerce events sent through the API (ADR-0015). */
  z.object({ type: z.literal('order_placed') }),
  z.object({ type: z.literal('cart_abandoned') }),
]);
export type AutomationTrigger = z.output<typeof automationTriggerSchema>;

export const NODE_TYPES = [
  'send_email',
  'wait',
  'condition',
  'add_tag',
  'remove_tag',
  'update_field',
  'subscribe',
  'unsubscribe',
  'webhook',
] as const;
export type NodeType = (typeof NODE_TYPES)[number];
export const NODE_LABELS: Record<NodeType, string> = {
  send_email: 'Send email',
  wait: 'Wait',
  condition: 'If / else',
  add_tag: 'Add tag',
  remove_tag: 'Remove tag',
  update_field: 'Update contact',
  subscribe: 'Add to audience',
  unsubscribe: 'Remove from audience',
  webhook: 'Webhook',
};

export const WAIT_UNITS = ['minutes', 'hours', 'days'] as const;
export type WaitUnit = (typeof WAIT_UNITS)[number];
const UNIT_MINUTES: Record<WaitUnit, number> = { minutes: 1, hours: 60, days: 1440 };
export const waitMinutes = (amount: number, unit: WaitUnit) => amount * UNIT_MINUTES[unit];

const webhookUrl = z
  .string()
  .trim()
  .max(AUTOMATION_LIMITS.webhookUrl, 'Use a shorter address')
  .regex(/^https?:\/\/[^\s/?#]+[^\s]*$/i, 'Enter an address starting with https://');

export const conditionRuleSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('segment'), definition: segmentDefinitionSchema }),
  z.object({
    kind: z.literal('email_activity'),
    /** An earlier "Send email" step on the path to this condition. */
    nodeId,
    action: z.enum(['opened', 'clicked']),
  }),
]);
export type ConditionRule = z.output<typeof conditionRuleSchema>;

const base = { id: nodeId, next: nodeId.nullable().default(null) };
export const automationNodeSchema = z.discriminatedUnion('type', [
  z.object({
    ...base,
    type: z.literal('send_email'),
    /** The step's own email: a campaign of kind `automation`, created by the server. */
    config: z.object({ campaignId: z.uuid() }),
  }),
  z.object({
    ...base,
    type: z.literal('wait'),
    config: z
      .object({ amount: z.number().int().min(1).max(525_600), unit: z.enum(WAIT_UNITS) })
      .refine(
        (c) => waitMinutes(c.amount, c.unit) <= AUTOMATION_LIMITS.waitDaysMax * 1440,
        `Wait at most ${AUTOMATION_LIMITS.waitDaysMax} days`,
      ),
  }),
  z.object({
    id: nodeId,
    type: z.literal('condition'),
    config: z.object({ rule: conditionRuleSchema }),
    yes: nodeId.nullable().default(null),
    no: nodeId.nullable().default(null),
  }),
  z.object({ ...base, type: z.literal('add_tag'), config: z.object({ tagId: z.uuid() }) }),
  z.object({ ...base, type: z.literal('remove_tag'), config: z.object({ tagId: z.uuid() }) }),
  z.object({
    ...base,
    type: z.literal('update_field'),
    config: z.object({
      field: contactField,
      value: z.union([
        z
          .string()
          .max(AUTOMATION_LIMITS.fieldValue)
          .regex(NO_CONTROL_CHARACTERS, 'Use letters, numbers and punctuation only'),
        z.number().finite(),
        z.boolean(),
        z.null(),
      ]),
    }),
  }),
  z.object({
    ...base,
    type: z.literal('subscribe'),
    config: z.object({
      audienceId: z.uuid(),
      /** The team confirms it has permission to email these people from that audience too. */
      consentAttested: z.literal(true, { error: 'Confirm you have permission to email them' }),
    }),
  }),
  z.object({ ...base, type: z.literal('unsubscribe'), config: z.object({ audienceId: z.uuid() }) }),
  z.object({ ...base, type: z.literal('webhook'), config: z.object({ url: webhookUrl }) }),
]);
export type AutomationNode = z.output<typeof automationNodeSchema>;
export type AutomationNodeInput = z.input<typeof automationNodeSchema>;

export const automationGraphSchema = z.object({
  start: nodeId.nullable().default(null),
  nodes: z
    .array(automationNodeSchema)
    .max(AUTOMATION_LIMITS.steps, `Use at most ${AUTOMATION_LIMITS.steps} steps`),
});
export type AutomationGraph = z.output<typeof automationGraphSchema>;
export type AutomationGraphInput = z.input<typeof automationGraphSchema>;

export const EMPTY_GRAPH: AutomationGraph = { start: null, nodes: [] };

export const automationNameSchema = z
  .string()
  .trim()
  .min(1, 'Enter a name')
  .max(AUTOMATION_LIMITS.name, `Use at most ${AUTOMATION_LIMITS.name} characters`)
  .regex(NO_CONTROL_CHARACTERS, 'Use letters, numbers and punctuation only');

export const automationCreateSchema = z.object({
  name: automationNameSchema,
  audienceId: z.uuid(),
  trigger: automationTriggerSchema,
});
export type AutomationCreateInput = z.input<typeof automationCreateSchema>;

/** Saving the workflow: refused when `revision` is not the stored one (another tab saved). */
export const automationUpdateSchema = z
  .object({
    revision: z.number().int().min(0),
    name: automationNameSchema.optional(),
    audienceId: z.uuid().optional(),
    trigger: automationTriggerSchema.optional(),
    reentry: z.enum(AUTOMATION_REENTRY).optional(),
    graph: automationGraphSchema.optional(),
  })
  .refine((v) => Object.keys(v).length > 1, 'Change at least one setting');
export type AutomationUpdateInput = z.input<typeof automationUpdateSchema>;

/** The child slots of a step, in drawing order. */
export function childSlots(node: AutomationNode): Array<'next' | 'yes' | 'no'> {
  return node.type === 'condition' ? ['yes', 'no'] : ['next'];
}

export function childIds(node: AutomationNode): string[] {
  return childSlots(node).flatMap((slot) => {
    const id = (node as Record<string, unknown>)[slot];
    return typeof id === 'string' ? [id] : [];
  });
}

export interface AutomationIssue {
  severity: 'error' | 'warning';
  /** The step the issue is about, or null for the workflow or trigger. */
  nodeId: string | null;
  code: string;
  message: string;
}

/**
 * The workflow's shape: one start, every step reached exactly once from it,
 * no loops, bounded depth, and email checks that name an earlier email on
 * the same path. References to tags, fields and audiences are checked by the
 * API against the organisation's data.
 */
export function graphIssues(graph: AutomationGraph): AutomationIssue[] {
  const issues: AutomationIssue[] = [];
  const add = (
    nodeId: string | null,
    code: string,
    message: string,
    severity: 'error' | 'warning' = 'error',
  ) => issues.push({ severity, nodeId, code, message });
  const byId = new Map<string, AutomationNode>();
  for (const node of graph.nodes) {
    if (byId.has(node.id)) add(node.id, 'DUPLICATE_STEP', 'Two steps share an id.');
    byId.set(node.id, node);
  }
  if (graph.nodes.length === 0 || graph.start === null) {
    add(null, 'NO_STEPS', 'Add at least one step.');
    return issues;
  }
  if (!byId.has(graph.start)) {
    add(null, 'START_MISSING', 'The first step is missing.');
    return issues;
  }
  const parents = new Map<string, number>();
  for (const node of graph.nodes) {
    for (const child of childIds(node)) {
      if (!byId.has(child))
        add(node.id, 'STEP_MISSING', 'This step points to a step that does not exist.');
      parents.set(child, (parents.get(child) ?? 0) + 1);
    }
  }
  if (parents.has(graph.start))
    add(graph.start, 'LOOP', 'The first step cannot follow another step.');
  for (const [id, n] of parents) {
    if (n > 1) add(id, 'SHARED_STEP', 'A step can follow only one other step.');
  }
  if (issues.length > 0) return issues;

  // Walk from the start: depth, reachability, and the emails before each step.
  const seen = new Set<string>();
  const walk = (id: string, depth: number, emailsBefore: ReadonlySet<string>) => {
    const node = byId.get(id)!;
    if (seen.has(id)) return;
    seen.add(id);
    if (depth > AUTOMATION_LIMITS.depth) {
      add(id, 'TOO_DEEP', `A path can have at most ${AUTOMATION_LIMITS.depth} steps.`);
      return;
    }
    if (node.type === 'condition' && node.config.rule.kind === 'email_activity') {
      const target = byId.get(node.config.rule.nodeId);
      if (!target || target.type !== 'send_email' || !emailsBefore.has(target.id)) {
        add(id, 'CONDITION_EMAIL', 'Choose an email sent earlier on this path.');
      }
    }
    const nextEmails = node.type === 'send_email' ? new Set([...emailsBefore, id]) : emailsBefore;
    for (const child of childIds(node)) walk(child, depth + 1, nextEmails);
  };
  walk(graph.start, 1, new Set());
  for (const node of graph.nodes) {
    if (!seen.has(node.id))
      add(node.id, 'UNREACHABLE', 'This step is not connected to the workflow.');
  }
  // An email check right after the email: most opens happen hours later.
  for (const node of graph.nodes) {
    if (node.type !== 'send_email' || !node.next) continue;
    const next = byId.get(node.next);
    if (next?.type === 'condition' && next.config.rule.kind === 'email_activity') {
      add(
        next.id,
        'CHECK_TOO_SOON',
        'Add a wait before checking the email: it is checked moments after sending, before most people open it.',
        'warning',
      );
    }
  }
  return issues;
}

/** Everything the workflow names, for checking against the organisation. */
export function graphReferences(graph: AutomationGraph) {
  const tagIds = new Set<string>();
  const fieldIds = new Set<string>();
  const audienceIds = new Set<string>();
  const campaignIds = new Set<string>();
  const segments: SegmentDefinition[] = [];
  for (const n of graph.nodes) {
    if (n.type === 'add_tag' || n.type === 'remove_tag') tagIds.add(n.config.tagId);
    if (
      n.type === 'update_field' &&
      n.config.field !== 'first_name' &&
      n.config.field !== 'last_name'
    ) {
      fieldIds.add(n.config.field);
    }
    if (n.type === 'subscribe' || n.type === 'unsubscribe') audienceIds.add(n.config.audienceId);
    if (n.type === 'send_email') campaignIds.add(n.config.campaignId);
    if (n.type === 'condition' && n.config.rule.kind === 'segment')
      segments.push(n.config.rule.definition);
  }
  return { tagIds, fieldIds, audienceIds, campaignIds, segments };
}

/** A new step id not used in the graph. */
export function newNodeId(graph: AutomationGraph, random: () => number = Math.random): string {
  const used = new Set(graph.nodes.map((n) => n.id));
  for (;;) {
    const id = `n${Math.floor(random() * 36 ** 6)
      .toString(36)
      .padStart(6, '0')}`;
    if (!used.has(id)) return id;
  }
}
