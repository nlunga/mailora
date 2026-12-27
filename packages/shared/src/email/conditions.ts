/**
 * Conditional content (slice C, ADR-0026): a row can be shown only to
 * contacts whose fields match a rule, such as "Plan is Pro".
 *
 * An email is rendered once per campaign, so the renderer cannot leave a row
 * out. It wraps each conditional row's output in two markers,
 * `{{mlr-<nonce>-if<n>}}` and `{{mlr-<nonce>-fi<n>}}`, and records the rule
 * as `merge.conditions[n]`. `fillMergeFields` resolves the regions for each
 * recipient before it inserts any value, so a contact's data can never add,
 * remove or imitate a marker. The nonce is random per render.
 */
import { z } from 'zod';
import { NO_CONTROL_CHARACTERS } from '../schemas/auth.js';

export const CONDITION_LIMITS = { rules: 5, value: 100 } as const;

export const CONDITION_OPERATORS = [
  'is',
  'is_not',
  'contains',
  'not_contains',
  'is_set',
  'is_not_set',
] as const;
export type ConditionOperator = (typeof CONDITION_OPERATORS)[number];

export const CONDITION_OPERATOR_LABELS: Record<ConditionOperator, string> = {
  is: 'is',
  is_not: 'is not',
  contains: 'contains',
  not_contains: 'does not contain',
  is_set: 'has a value',
  is_not_set: 'has no value',
};

/** Operators that compare with a value (the others only look at whether there is one). */
export const CONDITION_NEEDS_VALUE: ReadonlySet<ConditionOperator> = new Set([
  'is',
  'is_not',
  'contains',
  'not_contains',
]);

/** A contact's own field: `contact.email`, `contact.first_name` or `contact.<custom key>`. */
export const CONDITION_FIELD_PATTERN = /^contact\.[a-z][a-z0-9_]{0,62}$/;

/**
 * One rule. A value may be empty while drafting (the builder saves as you
 * type); the linter reports an empty value an operator needs, which blocks
 * sending, and until then such a rule compares with an empty value.
 */
export const rowConditionRuleSchema = z.object({
  field: z.string().regex(CONDITION_FIELD_PATTERN, 'Choose a contact field'),
  op: z.enum(CONDITION_OPERATORS),
  value: z
    .string()
    .trim()
    .max(CONDITION_LIMITS.value, `Use at most ${CONDITION_LIMITS.value} characters`)
    .regex(NO_CONTROL_CHARACTERS, 'Use letters, numbers and punctuation only')
    .default(''),
});
export type RowConditionRule = z.infer<typeof rowConditionRuleSchema>;

export const rowConditionSchema = z.object({
  /** `all`: every rule must hold; `any`: at least one. */
  match: z.enum(['all', 'any']).default('all'),
  rules: z.array(rowConditionRuleSchema).min(1).max(CONDITION_LIMITS.rules),
});
export type RowCondition = z.infer<typeof rowConditionSchema>;

type Values = Readonly<Record<string, string | null | undefined>>;

/** Comparison ignores case and the spaces around values. */
const norm = (v: string) => v.trim().toLocaleLowerCase('en');

export function ruleHolds(rule: RowConditionRule, values: Values): boolean {
  const raw = values[rule.field];
  const value = raw === null || raw === undefined ? '' : norm(String(raw));
  const target = norm(rule.value);
  switch (rule.op) {
    case 'is':
      return value === target;
    case 'is_not':
      return value !== target;
    case 'contains':
      return value.includes(target);
    case 'not_contains':
      return !value.includes(target);
    case 'is_set':
      return value !== '';
    case 'is_not_set':
      return value === '';
  }
}

/** Whether a contact with these merge values sees the row. */
export function conditionHolds(condition: RowCondition, values: Values): boolean {
  return condition.match === 'all'
    ? condition.rules.every((r) => ruleHolds(r, values))
    : condition.rules.some((r) => ruleHolds(r, values));
}

export function conditionStart(nonce: string, index: number): string {
  return `{{mlr-${nonce}-if${index}}}`;
}
export function conditionEnd(nonce: string, index: number): string {
  return `{{mlr-${nonce}-fi${index}}}`;
}

/**
 * Keep or drop each conditional region for one recipient (`values` null:
 * keep every region, for previews and exports), and remove the markers.
 * A region whose rule is missing or invalid is dropped: when in doubt, the
 * content is not shown. Markers without a partner are removed.
 */
export function resolveConditions(
  content: string,
  nonce: string,
  conditions: readonly unknown[] | undefined,
  values: Values | null,
): string {
  if (!/^[0-9a-f]{16}$/.test(nonce)) throw new Error('Invalid merge nonce');
  // Only the renderer writes this render's markers: without any, there is nothing to do.
  if (!content.includes(`{{mlr-${nonce}-if`) && !content.includes(`{{mlr-${nonce}-fi`)) {
    return content;
  }
  const parsed = new Map<number, RowCondition | null>();
  const ruleAt = (i: number) => {
    if (!parsed.has(i)) {
      const r = rowConditionSchema.safeParse(conditions?.[i]);
      parsed.set(i, r.success ? r.data : null);
    }
    return parsed.get(i)!;
  };
  const region = new RegExp(
    `\\{\\{mlr-${nonce}-if(\\d{1,4})\\}\\}([\\s\\S]*?)\\{\\{mlr-${nonce}-fi\\1\\}\\}`,
    'g',
  );
  const resolved = content.replace(region, (_m, index: string, inner: string) => {
    if (values === null) return inner;
    const rule = ruleAt(Number(index));
    return rule !== null && conditionHolds(rule, values) ? inner : '';
  });
  return resolved.replace(new RegExp(`\\{\\{mlr-${nonce}-(?:if|fi)\\d{1,4}\\}\\}`, 'g'), '');
}

/** A rule in words, for the builder and its preview: "Plan is Pro". */
export function describeCondition(
  condition: RowCondition,
  fieldLabel: (field: string) => string,
): string {
  const rules = condition.rules.map((r) => {
    const label = fieldLabel(r.field);
    const op = CONDITION_OPERATOR_LABELS[r.op];
    return CONDITION_NEEDS_VALUE.has(r.op) ? `${label} ${op} “${r.value}”` : `${label} ${op}`;
  });
  return rules.join(condition.match === 'all' ? ' and ' : ' or ');
}
