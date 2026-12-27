import { useMemo } from 'react';
import {
  CONDITION_FIELD_PATTERN,
  CONDITION_LIMITS,
  CONDITION_NEEDS_VALUE,
  CONDITION_OPERATORS,
  CONDITION_OPERATOR_LABELS,
  describeCondition,
  type ConditionOperator,
  type CustomFieldType,
  type EmailRow,
  type RowCondition,
} from '@mailora/shared';
import { useCustomFields } from '../../contacts/api';
import { useBuilder } from './context';
import { Section, SelectInput, TextInput } from './fields';

const STANDARD_LABELS: Record<string, string> = {
  'contact.email': 'Email',
  'contact.first_name': 'First name',
  'contact.last_name': 'Last name',
};

/** A field's label: the standard ones, the organisation's own, else its key. */
export function fieldLabeller(
  custom: ReadonlyArray<{ key: string; label: string }> | undefined,
): (field: string) => string {
  const labels = new Map<string, string>(Object.entries(STANDARD_LABELS));
  for (const f of custom ?? []) labels.set(`contact.${f.key}`, f.label);
  return (field: string) => labels.get(field) ?? field.replace(/^contact\./, '');
}

/** The contact fields a rule can use, with their labels and types. */
export function useConditionFields(): {
  fields: Array<{ value: string; label: string }>;
  label: (field: string) => string;
  type: (field: string) => CustomFieldType;
} {
  const { mergeTags } = useBuilder();
  const { data: custom } = useCustomFields();
  return useMemo(() => {
    const label = fieldLabeller(custom);
    const types = new Map((custom ?? []).map((f) => [`contact.${f.key}`, f.type]));
    const type = (field: string): CustomFieldType => types.get(field) ?? 'text';
    const fields = mergeTags
      .filter((t) => CONDITION_FIELD_PATTERN.test(t))
      .map((value) => ({ value, label: label(value) }));
    return { fields, label, type };
  }, [mergeTags, custom]);
}

/**
 * Conditional content (ADR-0026): show a row only to contacts whose fields
 * match. Decided for each recipient when the email is sent.
 */
export function ShowToSection({
  row,
  onChange,
}: {
  row: EmailRow;
  onChange: (showIf: RowCondition | undefined, group: string) => void;
}) {
  const { fields, label, type } = useConditionFields();
  const condition = row.showIf;
  const firstField = fields[0]?.value ?? 'contact.email';

  const setRule = (i: number, patch: Partial<RowCondition['rules'][number]>, group: string) => {
    if (!condition) return;
    const rules = condition.rules.map((r, j) => {
      if (j !== i) return r;
      const next = { ...r, ...patch };
      // An operator without a value clears the value it no longer uses.
      if (patch.op && !CONDITION_NEEDS_VALUE.has(patch.op)) next.value = '';
      // A yes/no field compares with Yes or No (as Mailora fills it in); other
      // fields start empty when the field changes.
      if (patch.field && patch.field !== r.field) {
        next.value =
          type(patch.field) === 'boolean' && CONDITION_NEEDS_VALUE.has(next.op) ? 'Yes' : '';
      }
      if (
        patch.op &&
        CONDITION_NEEDS_VALUE.has(patch.op) &&
        type(next.field) === 'boolean' &&
        !next.value
      ) {
        next.value = 'Yes';
      }
      return next;
    });
    onChange({ ...condition, rules }, `${group}-${i}`);
  };

  return (
    <Section title="Show to">
      <SelectInput
        label="Who sees this section"
        value={condition ? 'some' : 'all'}
        options={[
          { value: 'all', label: 'Everyone' },
          { value: 'some', label: 'Only contacts who match' },
        ]}
        onChange={(v) =>
          onChange(
            v === 'all'
              ? undefined
              : { match: 'all', rules: [{ field: firstField, op: 'is', value: '' }] },
            'show-to',
          )
        }
      />
      {condition && (
        <>
          {condition.rules.length > 1 && (
            <SelectInput
              label="Match"
              value={condition.match}
              options={[
                { value: 'all', label: 'All of these rules' },
                { value: 'any', label: 'Any of these rules' },
              ]}
              onChange={(match) => onChange({ ...condition, match }, 'show-to-match')}
            />
          )}
          <ol className="flex flex-col gap-3" aria-label="Rules">
            {condition.rules.map((rule, i) => {
              const kind = type(rule.field);
              return (
                <li key={i}>
                  <fieldset className="flex flex-col gap-2 rounded-md border border-ink-200 p-2">
                    <legend className="px-1 text-xs font-medium text-ink-600">Rule {i + 1}</legend>
                    <SelectInput
                      label="Field"
                      value={rule.field}
                      options={
                        fields.some((f) => f.value === rule.field)
                          ? fields
                          : [
                              ...fields,
                              { value: rule.field, label: `${label(rule.field)} (missing)` },
                            ]
                      }
                      onChange={(field) => setRule(i, { field }, 'show-to-field')}
                    />
                    <SelectInput<ConditionOperator>
                      label="Condition"
                      value={rule.op}
                      options={CONDITION_OPERATORS.filter(
                        (op) =>
                          kind !== 'boolean' ||
                          op === 'is' ||
                          op === 'is_not' ||
                          !CONDITION_NEEDS_VALUE.has(op),
                      ).map((op) => ({ value: op, label: CONDITION_OPERATOR_LABELS[op] }))}
                      onChange={(op) => setRule(i, { op }, 'show-to-op')}
                    />
                    {CONDITION_NEEDS_VALUE.has(rule.op) &&
                      (kind === 'boolean' ? (
                        <SelectInput
                          label="Value"
                          value={rule.value === 'No' ? 'No' : 'Yes'}
                          options={[
                            { value: 'Yes', label: 'Yes' },
                            { value: 'No', label: 'No' },
                          ]}
                          onChange={(value) => setRule(i, { value }, 'show-to-value')}
                        />
                      ) : (
                        <TextInput
                          label="Value"
                          value={rule.value}
                          maxLength={CONDITION_LIMITS.value}
                          placeholder={
                            kind === 'date'
                              ? 'YYYY-MM-DD'
                              : kind === 'number'
                                ? 'e.g. 42'
                                : 'e.g. Pro'
                          }
                          hint={
                            kind === 'date'
                              ? 'Dates are compared as written: year-month-day, such as 2026-12-31.'
                              : kind === 'number'
                                ? 'Numbers are compared as written, such as 42 or 3.5.'
                                : undefined
                          }
                          onChange={(value) => setRule(i, { value }, 'show-to-value')}
                        />
                      ))}
                    {condition.rules.length > 1 && (
                      <button
                        type="button"
                        className="self-start text-xs font-medium text-danger-700 hover:underline"
                        onClick={() =>
                          onChange(
                            { ...condition, rules: condition.rules.filter((_, j) => j !== i) },
                            'show-to-remove',
                          )
                        }
                      >
                        Remove rule {i + 1}
                      </button>
                    )}
                  </fieldset>
                </li>
              );
            })}
          </ol>
          {condition.rules.length < CONDITION_LIMITS.rules && (
            <button
              type="button"
              className="self-start text-sm font-medium text-brand-700 hover:underline"
              onClick={() =>
                onChange(
                  {
                    ...condition,
                    rules: [...condition.rules, { field: firstField, op: 'is', value: '' }],
                  },
                  'show-to-add',
                )
              }
            >
              Add a rule
            </button>
          )}
          <p className="text-xs text-ink-500">
            Shown only to contacts where {describeCondition(condition, label)}. Values are compared
            without regard to capital letters. Test emails show every section.
          </p>
        </>
      )}
    </Section>
  );
}
