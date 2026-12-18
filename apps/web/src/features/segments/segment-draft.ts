import {
  BOOLEAN_OPERATORS,
  DATE_OPERATORS,
  EMAIL_OPERATORS,
  FIELD_OPERATORS,
  NUMBER_OPERATORS,
  OPERATOR_LABELS,
  TEXT_OPERATORS,
  VALUELESS_OPERATORS,
  segmentConditionSchema,
  segmentDefinitionSchema,
  segmentProblems,
  type CustomFieldSummary,
  type CustomFieldType,
  type SegmentCondition,
  type SegmentDefinition,
  type SegmentLookups,
  type SegmentMatch,
} from '@mailora/shared';

/**
 * The builder edits a draft: every input is a string, so a half-filled
 * condition can sit on screen. `toDefinition` turns a draft into the shared
 * definition (or reports why it cannot yet).
 */
export interface ConditionDraft {
  key: string;
  /** email | first_name | last_name | email_status | audience | tag | created | field:<id> */
  subject: string;
  op: string;
  value: string;
  /** Audience or tag id. */
  refId: string;
  /** Audience state for `in`. */
  state: string;
}

export interface GroupDraft {
  key: string;
  match: SegmentMatch;
  conditions: ConditionDraft[];
}

export interface SegmentDraft {
  match: SegmentMatch;
  groups: GroupDraft[];
}

let nextKey = 0;
const key = () => `k${(nextKey += 1)}`;

export function newCondition(subject = 'email'): ConditionDraft {
  return {
    key: key(),
    subject,
    op: operatorsFor(subject, [])[0] ?? '',
    value: '',
    refId: '',
    state: 'any',
  };
}

export function newGroup(): GroupDraft {
  return { key: key(), match: 'all', conditions: [newCondition()] };
}

export function emptyDraft(): SegmentDraft {
  return { match: 'all', groups: [newGroup()] };
}

export const STATIC_SUBJECTS: Array<{ value: string; label: string }> = [
  { value: 'email', label: 'Email address' },
  { value: 'first_name', label: 'First name' },
  { value: 'last_name', label: 'Last name' },
  { value: 'email_status', label: 'Email status' },
  { value: 'audience', label: 'Audience' },
  { value: 'tag', label: 'Tag' },
  { value: 'created', label: 'Date added' },
];

export function fieldIdOf(subject: string): string | null {
  return subject.startsWith('field:') ? subject.slice(6) : null;
}

export function fieldTypeOf(subject: string, fields: CustomFieldSummary[]): CustomFieldType | null {
  const id = fieldIdOf(subject);
  return id ? (fields.find((f) => f.id === id)?.type ?? null) : null;
}

const SPECIAL_LABELS: Record<string, string> = {
  is: 'is',
  is_not: 'is not',
  in: 'is in',
  not_in: 'is not in',
  has: 'has',
  has_not: 'does not have',
};

export function operatorLabel(op: string): string {
  return SPECIAL_LABELS[op] ?? OPERATOR_LABELS[op] ?? op;
}

/** Operators offered for a subject; a deleted field keeps every field operator. */
export function operatorsFor(subject: string, fields: CustomFieldSummary[]): readonly string[] {
  switch (subject) {
    case 'email':
      return EMAIL_OPERATORS;
    case 'first_name':
    case 'last_name':
      return TEXT_OPERATORS;
    case 'email_status':
      return ['is', 'is_not'];
    case 'audience':
      return ['in', 'not_in'];
    case 'tag':
      return ['has', 'has_not'];
    case 'created':
      return ['before', 'after', 'in_last_days', 'not_in_last_days'];
  }
  const type = fieldTypeOf(subject, fields);
  if (type) return FIELD_OPERATORS[type];
  return [
    ...new Set([...TEXT_OPERATORS, ...NUMBER_OPERATORS, ...DATE_OPERATORS, ...BOOLEAN_OPERATORS]),
  ];
}

export function needsValue(c: ConditionDraft): boolean {
  return !VALUELESS_OPERATORS.has(c.op) && !['audience', 'tag'].includes(c.subject);
}

function toCondition(c: ConditionDraft, fields: CustomFieldSummary[]): unknown {
  const text = c.value.trim();
  const valueless = VALUELESS_OPERATORS.has(c.op);
  switch (c.subject) {
    case 'email':
    case 'first_name':
    case 'last_name':
      return { kind: c.subject, op: c.op, ...(valueless ? {} : { value: text }) };
    case 'email_status':
      return { kind: 'email_status', op: c.op, value: c.value };
    case 'audience':
      return {
        kind: 'audience',
        op: c.op,
        audienceId: c.refId,
        state: c.op === 'in' ? c.state : 'any',
      };
    case 'tag':
      return { kind: 'tag', op: c.op, tagId: c.refId };
    case 'created': {
      const days = c.op === 'in_last_days' || c.op === 'not_in_last_days';
      return { kind: 'created', op: c.op, value: days ? numberOrText(text) : text };
    }
  }
  const fieldId = fieldIdOf(c.subject);
  const type = fieldTypeOf(c.subject, fields);
  return {
    kind: 'field',
    fieldId,
    op: c.op,
    ...(valueless ? {} : { value: type === 'number' ? numberOrText(text) : text }),
  };
}

/** A number when the text is one; otherwise the text, which validation rejects. */
function numberOrText(text: string): number | string {
  if (text === '') return text;
  const n = Number(text);
  return Number.isFinite(n) ? n : text;
}

export type DraftResult =
  | { ok: true; definition: SegmentDefinition }
  | { ok: false; errors: Map<string, string>; message: string | null };

/** Validate a draft; errors are keyed by condition key. */
export function toDefinition(draft: SegmentDraft, fields: CustomFieldSummary[]): DraftResult {
  const input = {
    match: draft.match,
    groups: draft.groups.map((g) => ({
      match: g.match,
      conditions: g.conditions.map((c) => toCondition(c, fields)),
    })),
  };
  const parsed = segmentDefinitionSchema.safeParse(input);
  if (parsed.success) return { ok: true, definition: parsed.data };
  const errors = new Map<string, string>();
  let message: string | null = null;
  for (const issue of parsed.error.issues) {
    const [, g, , c] = issue.path;
    const condition =
      typeof g === 'number' && typeof c === 'number' ? draft.groups[g]?.conditions[c] : undefined;
    if (condition) {
      if (!errors.has(condition.key)) errors.set(condition.key, conditionMessage(issue));
    } else {
      message ??= issue.message;
    }
  }
  return { ok: false, errors, message };
}

function conditionMessage(issue: { path: PropertyKey[]; message: string }): string {
  const leaf = issue.path[issue.path.length - 1];
  if (leaf === 'audienceId') return 'Choose an audience';
  if (leaf === 'tagId') return 'Choose a tag';
  if (leaf === 'value')
    return issue.message.startsWith('Invalid') ? 'Enter a value' : issue.message;
  return issue.message.startsWith('Invalid') ? 'Complete this condition' : issue.message;
}

/** Load a saved definition into the builder. */
export function fromDefinition(definition: SegmentDefinition): SegmentDraft {
  return {
    match: definition.match,
    groups: definition.groups.map((g) => ({
      key: key(),
      match: g.match,
      conditions: g.conditions.map(fromCondition),
    })),
  };
}

function fromCondition(c: SegmentCondition): ConditionDraft {
  const base = { key: key(), op: c.op, value: '', refId: '', state: 'any' };
  switch (c.kind) {
    case 'audience':
      return { ...base, subject: 'audience', refId: c.audienceId, state: c.state };
    case 'tag':
      return { ...base, subject: 'tag', refId: c.tagId };
    case 'field':
      return {
        ...base,
        subject: `field:${c.fieldId}`,
        value: c.value === null || c.value === undefined ? '' : String(c.value),
      };
    default:
      return { ...base, subject: c.kind, value: c.value === undefined ? '' : String(c.value) };
  }
}

/**
 * Problems with conditions that are complete on their own (deleted
 * references, values that do not fit a field's type), even while other
 * conditions are still incomplete. Keyed by condition key.
 */
export function draftProblems(
  draft: SegmentDraft,
  fields: CustomFieldSummary[],
  lookups: SegmentLookups,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const g of draft.groups) {
    for (const c of g.conditions) {
      const parsed = segmentConditionSchema.safeParse(toCondition(c, fields));
      if (!parsed.success) continue;
      const [problem] = segmentProblems(
        { match: 'all', groups: [{ match: 'all', conditions: [parsed.data] }] },
        lookups,
      );
      if (problem) out.set(c.key, problem.message);
    }
  }
  return out;
}
