/**
 * Segments: saved contact filters, evaluated as SQL each time they are used,
 * so a segment always reflects current data (never a stored copy of contacts).
 *
 * A definition is two levels deep: the segment combines groups ("all" or
 * "any" of them must match) and each group combines conditions. That covers
 * "(A or B) and C" while keeping the builder and the SQL simple and bounded.
 *
 * Conditions name audiences, tags and custom fields by id. Those can be
 * deleted after the segment is saved; `segmentProblems` finds such conditions,
 * and the API refuses to evaluate a segment with problems rather than
 * silently dropping a condition (which would widen the segment).
 */
import { z } from 'zod';
import { CONTACT_EMAIL_STATUSES, SUBSCRIBER_STATES, type CustomFieldType } from './contacts.js';
import { NO_CONTROL_CHARACTERS } from './schemas/auth.js';

export const SEGMENT_LIMITS = {
  segments: 100,
  groups: 5,
  conditionsPerGroup: 10,
  conditions: 20,
  textValue: 200,
  maxDays: 3650,
  sampleSize: 10,
} as const;

export const SEGMENT_MATCHES = ['all', 'any'] as const;
export type SegmentMatch = (typeof SEGMENT_MATCHES)[number];

/** Operators for email, names and text fields. "not" operators include blanks. */
export const TEXT_OPERATORS = [
  'contains',
  'not_contains',
  'equals',
  'not_equals',
  'starts_with',
  'ends_with',
  'is_blank',
  'is_not_blank',
] as const;
export type TextOperator = (typeof TEXT_OPERATORS)[number];
/** The email address is never blank. */
export const EMAIL_OPERATORS = TEXT_OPERATORS.filter(
  (op) => op !== 'is_blank' && op !== 'is_not_blank',
) as Exclude<TextOperator, 'is_blank' | 'is_not_blank'>[];

export const NUMBER_OPERATORS = [
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'is_blank',
  'is_not_blank',
] as const;
export const DATE_OPERATORS = ['on', 'before', 'after', 'is_blank', 'is_not_blank'] as const;
export const BOOLEAN_OPERATORS = ['is_true', 'is_false', 'is_blank'] as const;

export const FIELD_OPERATORS: Record<CustomFieldType, readonly string[]> = {
  text: TEXT_OPERATORS,
  number: NUMBER_OPERATORS,
  date: DATE_OPERATORS,
  boolean: BOOLEAN_OPERATORS,
};
const ALL_FIELD_OPERATORS = [
  ...new Set([...TEXT_OPERATORS, ...NUMBER_OPERATORS, ...DATE_OPERATORS, ...BOOLEAN_OPERATORS]),
] as [string, ...string[]];

/** Operators that take no value. */
export const VALUELESS_OPERATORS: ReadonlySet<string> = new Set([
  'is_blank',
  'is_not_blank',
  'is_true',
  'is_false',
]);

export const OPERATOR_LABELS: Record<string, string> = {
  contains: 'contains',
  not_contains: 'does not contain',
  equals: 'is',
  not_equals: 'is not',
  starts_with: 'starts with',
  ends_with: 'ends with',
  is_blank: 'is blank',
  is_not_blank: 'is not blank',
  eq: 'equals',
  neq: 'does not equal',
  gt: 'is more than',
  gte: 'is at least',
  lt: 'is less than',
  lte: 'is at most',
  on: 'is on',
  before: 'is before',
  after: 'is after',
  is_true: 'is yes',
  is_false: 'is no',
  in_last_days: 'is in the last',
  not_in_last_days: 'is more than',
};

// Year 0001 or later: PostgreSQL has no year 0, so 0000 would fail at query time.
const ISO_DATE = /^(?!0000)\d{4}-\d{2}-\d{2}$/;

/** A real calendar date in YYYY-MM-DD form. */
export function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_DATE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

const textValue = z
  .string()
  .trim()
  .max(SEGMENT_LIMITS.textValue, `Use at most ${SEGMENT_LIMITS.textValue} characters`)
  .regex(NO_CONTROL_CHARACTERS, 'Use letters, numbers and punctuation only');

const dateValue = z.string().refine(isIsoDate, 'Enter a date');

function textCondition<K extends string, O extends readonly [string, ...string[]]>(
  kind: K,
  operators: O,
) {
  return z
    .object({ kind: z.literal(kind), op: z.enum(operators), value: textValue.optional() })
    .superRefine((c, ctx) => {
      if (!VALUELESS_OPERATORS.has(c.op) && !c.value) {
        ctx.addIssue({ code: 'custom', path: ['value'], message: 'Enter a value' });
      }
    });
}

const emailCondition = textCondition('email', EMAIL_OPERATORS as unknown as [TextOperator]);
const firstNameCondition = textCondition('first_name', TEXT_OPERATORS);
const lastNameCondition = textCondition('last_name', TEXT_OPERATORS);

const emailStatusCondition = z.object({
  kind: z.literal('email_status'),
  op: z.enum(['is', 'is_not']),
  value: z.enum(CONTACT_EMAIL_STATUSES),
});

const audienceCondition = z
  .object({
    kind: z.literal('audience'),
    /** `in` with a state, or `not_in`: no membership of the audience at all. */
    op: z.enum(['in', 'not_in']),
    audienceId: z.uuid(),
    state: z.enum([...SUBSCRIBER_STATES, 'any']).default('any'),
  })
  .superRefine((c, ctx) => {
    if (c.op === 'not_in' && c.state !== 'any') {
      ctx.addIssue({
        code: 'custom',
        path: ['state'],
        message: 'A status applies only to "is in"; "is not in" means no membership at all',
      });
    }
  });

const tagCondition = z.object({
  kind: z.literal('tag'),
  op: z.enum(['has', 'has_not']),
  tagId: z.uuid(),
});

const createdCondition = z
  .object({
    kind: z.literal('created'),
    op: z.enum(['before', 'after', 'in_last_days', 'not_in_last_days']),
    value: z.union([dateValue, z.number()]),
  })
  .superRefine((c, ctx) => {
    const days = c.op === 'in_last_days' || c.op === 'not_in_last_days';
    if (
      days &&
      (typeof c.value !== 'number' ||
        !Number.isInteger(c.value) ||
        c.value < 1 ||
        c.value > SEGMENT_LIMITS.maxDays)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['value'],
        message: `Enter a number of days from 1 to ${SEGMENT_LIMITS.maxDays}`,
      });
    }
    if (!days && typeof c.value !== 'string') {
      ctx.addIssue({ code: 'custom', path: ['value'], message: 'Enter a date' });
    }
  });

/** The operator and value are checked against the field's type when it is known. */
const fieldCondition = z.object({
  kind: z.literal('field'),
  fieldId: z.uuid(),
  op: z.enum(ALL_FIELD_OPERATORS),
  value: z.union([textValue, z.number().finite(), z.boolean()]).nullish(),
});

export const segmentConditionSchema = z.discriminatedUnion('kind', [
  emailCondition,
  firstNameCondition,
  lastNameCondition,
  emailStatusCondition,
  audienceCondition,
  tagCondition,
  createdCondition,
  fieldCondition,
]);
export type SegmentCondition = z.output<typeof segmentConditionSchema>;
export type SegmentConditionKind = SegmentCondition['kind'];

export const segmentGroupSchema = z.object({
  match: z.enum(SEGMENT_MATCHES),
  conditions: z
    .array(segmentConditionSchema)
    .min(1, 'Add a condition')
    .max(
      SEGMENT_LIMITS.conditionsPerGroup,
      `A group can have at most ${SEGMENT_LIMITS.conditionsPerGroup} conditions`,
    ),
});

export const segmentDefinitionSchema = z
  .object({
    match: z.enum(SEGMENT_MATCHES),
    groups: z
      .array(segmentGroupSchema)
      .min(1, 'Add a condition')
      .max(SEGMENT_LIMITS.groups, `A segment can have at most ${SEGMENT_LIMITS.groups} groups`),
  })
  .superRefine((d, ctx) => {
    const total = d.groups.reduce((n, g) => n + g.conditions.length, 0);
    if (total > SEGMENT_LIMITS.conditions) {
      ctx.addIssue({
        code: 'custom',
        path: ['groups'],
        message: `A segment can have at most ${SEGMENT_LIMITS.conditions} conditions`,
      });
    }
  });
export type SegmentDefinition = z.output<typeof segmentDefinitionSchema>;
export type SegmentDefinitionInput = z.input<typeof segmentDefinitionSchema>;

const plainText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Use at most ${max} characters`)
    .regex(NO_CONTROL_CHARACTERS, 'Use letters, numbers and punctuation only');

export const segmentInputSchema = z.object({
  name: plainText(80).min(1, 'Enter a name'),
  description: plainText(500)
    .nullish()
    .transform((v) => (v ? v : null)),
  definition: segmentDefinitionSchema,
});
export type SegmentInput = z.input<typeof segmentInputSchema>;

export const segmentPreviewSchema = z.object({ definition: segmentDefinitionSchema });

/** What the definition refers to, as it exists now. */
export interface SegmentLookups {
  audiences: ReadonlyMap<string, string>;
  tags: ReadonlyMap<string, string>;
  fields: ReadonlyMap<string, { label: string; type: CustomFieldType }>;
}

export interface SegmentProblem {
  group: number;
  condition: number;
  message: string;
}

/** Why a field condition does not fit its field's type, or null if it does. */
export function fieldConditionProblem(
  op: string,
  value: unknown,
  type: CustomFieldType,
  label: string,
): string | null {
  if (!FIELD_OPERATORS[type].includes(op)) {
    return `${label}: this comparison does not apply to a ${type} field`;
  }
  if (VALUELESS_OPERATORS.has(op)) return null;
  const fits =
    type === 'text'
      ? typeof value === 'string' && value.length > 0
      : type === 'number'
        ? typeof value === 'number' && Number.isFinite(value)
        : type === 'date'
          ? isIsoDate(value)
          : false;
  if (fits) return null;
  return type === 'number'
    ? `${label}: enter a number`
    : type === 'date'
      ? `${label}: enter a date`
      : `${label}: enter a value`;
}

/**
 * Conditions that cannot be evaluated as written: they name a deleted
 * audience, tag or field, or no longer fit a field's type.
 */
export function segmentProblems(
  definition: SegmentDefinition,
  lookups: SegmentLookups,
): SegmentProblem[] {
  const problems: SegmentProblem[] = [];
  definition.groups.forEach((g, group) =>
    g.conditions.forEach((c, condition) => {
      let message: string | null = null;
      if (c.kind === 'audience' && !lookups.audiences.has(c.audienceId)) {
        message = 'This audience was deleted';
      } else if (c.kind === 'tag' && !lookups.tags.has(c.tagId)) {
        message = 'This tag was deleted';
      } else if (c.kind === 'field') {
        const field = lookups.fields.get(c.fieldId);
        message = field
          ? fieldConditionProblem(c.op, c.value, field.type, field.label)
          : 'This custom field was deleted';
      }
      if (message) problems.push({ group, condition, message });
    }),
  );
  return problems;
}

/** Ids a definition refers to, for loading lookups. */
export function segmentReferences(definition: SegmentDefinition) {
  const audienceIds = new Set<string>();
  const tagIds = new Set<string>();
  const fieldIds = new Set<string>();
  for (const g of definition.groups) {
    for (const c of g.conditions) {
      if (c.kind === 'audience') audienceIds.add(c.audienceId);
      if (c.kind === 'tag') tagIds.add(c.tagId);
      if (c.kind === 'field') fieldIds.add(c.fieldId);
    }
  }
  return { audienceIds: [...audienceIds], tagIds: [...tagIds], fieldIds: [...fieldIds] };
}
