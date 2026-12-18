import {
  CONTACT_EMAIL_STATUSES,
  SEGMENT_LIMITS,
  SUBSCRIBER_STATES,
  SUBSCRIBER_STATE_LABELS,
  type AudienceSummary,
  type CustomFieldSummary,
  type SegmentMatch,
  type TagSummary,
} from '@mailora/shared';
import { Button } from '../../components/ui/Button';
import { SelectField } from '../../components/ui/SelectField';
import { TextField } from '../../components/ui/TextField';
import {
  STATIC_SUBJECTS,
  fieldIdOf,
  fieldTypeOf,
  needsValue,
  newCondition,
  newGroup,
  operatorLabel,
  operatorsFor,
  type ConditionDraft,
  type GroupDraft,
  type SegmentDraft,
} from './segment-draft';

const EMAIL_STATUS_LABELS: Record<string, string> = {
  active: 'Active',
  bounced: 'Bounced',
  suppressed: 'Suppressed',
};

interface Lookups {
  audiences: AudienceSummary[];
  tags: TagSummary[];
  fields: CustomFieldSummary[];
}

interface Props extends Lookups {
  draft: SegmentDraft;
  onChange: (draft: SegmentDraft) => void;
  /** Problems keyed by condition key. */
  errors: ReadonlyMap<string, string>;
  readOnly?: boolean;
}

const MATCH_OPTIONS = [
  { value: 'all', label: 'all' },
  { value: 'any', label: 'any' },
];

export function SegmentBuilder({ draft, onChange, errors, readOnly, ...lookups }: Props) {
  const total = draft.groups.reduce((n, g) => n + g.conditions.length, 0);
  const full = total >= SEGMENT_LIMITS.conditions;
  const setGroup = (index: number, group: GroupDraft | null) =>
    onChange({
      ...draft,
      groups: group
        ? draft.groups.map((g, i) => (i === index ? group : g))
        : draft.groups.filter((_, i) => i !== index),
    });

  return (
    <div className="flex flex-col gap-4">
      {draft.groups.length > 1 && (
        <MatchSentence
          label="Contacts must match"
          suffix="of these groups"
          value={draft.match}
          disabled={readOnly}
          onChange={(match) => onChange({ ...draft, match })}
        />
      )}
      {draft.groups.map((group, gi) => (
        <div key={group.key} className="flex flex-col gap-4">
          {gi > 0 && (
            <p className="text-center text-xs font-semibold tracking-wide text-ink-500 uppercase">
              {draft.match === 'all' ? 'and' : 'or'}
            </p>
          )}
          <fieldset className="flex flex-col gap-3 rounded-lg border border-ink-200 bg-ink-50/60 p-4">
            <legend className="sr-only">Group {gi + 1}</legend>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <MatchSentence
                label={draft.groups.length > 1 ? `Group ${gi + 1}: match` : 'Contacts must match'}
                suffix="of these conditions"
                value={group.match}
                disabled={readOnly}
                onChange={(match) => setGroup(gi, { ...group, match })}
              />
              {!readOnly && draft.groups.length > 1 && (
                <Button variant="ghost" size="sm" onClick={() => setGroup(gi, null)}>
                  Remove group
                </Button>
              )}
            </div>
            <ul className="flex flex-col gap-3">
              {group.conditions.map((c, ci) => (
                <li key={c.key}>
                  <ConditionRow
                    condition={c}
                    position={`Group ${gi + 1}, condition ${ci + 1}`}
                    error={errors.get(c.key)}
                    readOnly={readOnly}
                    lookups={lookups}
                    onChange={(next) =>
                      setGroup(gi, {
                        ...group,
                        conditions: group.conditions.map((x) => (x.key === c.key ? next : x)),
                      })
                    }
                    onRemove={
                      group.conditions.length > 1
                        ? () =>
                            setGroup(gi, {
                              ...group,
                              conditions: group.conditions.filter((x) => x.key !== c.key),
                            })
                        : undefined
                    }
                  />
                </li>
              ))}
            </ul>
            {!readOnly && (
              <div>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={full || group.conditions.length >= SEGMENT_LIMITS.conditionsPerGroup}
                  onClick={() =>
                    setGroup(gi, { ...group, conditions: [...group.conditions, newCondition()] })
                  }
                >
                  Add condition
                </Button>
              </div>
            )}
          </fieldset>
        </div>
      ))}
      {!readOnly && (
        <div>
          <Button
            variant="ghost"
            size="sm"
            disabled={full || draft.groups.length >= SEGMENT_LIMITS.groups}
            onClick={() => onChange({ ...draft, groups: [...draft.groups, newGroup()] })}
          >
            Add group
          </Button>
          {full && (
            <p className="mt-1 text-xs text-ink-500">
              A segment can have at most {SEGMENT_LIMITS.conditions} conditions.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function MatchSentence({
  label,
  suffix,
  value,
  disabled,
  onChange,
}: {
  label: string;
  suffix: string;
  value: SegmentMatch;
  disabled?: boolean;
  onChange: (value: SegmentMatch) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm text-ink-700">
      <span>{label}</span>
      <SelectField
        label={`${label} … ${suffix}`}
        hideLabel
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value as SegmentMatch)}
        options={MATCH_OPTIONS}
      />
      <span>{suffix}</span>
    </div>
  );
}

function ConditionRow({
  condition: c,
  position,
  error,
  readOnly,
  lookups,
  onChange,
  onRemove,
}: {
  condition: ConditionDraft;
  position: string;
  error: string | undefined;
  readOnly?: boolean;
  lookups: Lookups;
  onChange: (c: ConditionDraft) => void;
  onRemove?: () => void;
}) {
  const { audiences, tags, fields } = lookups;
  const fieldId = fieldIdOf(c.subject);
  const fieldType = fieldTypeOf(c.subject, fields);
  const subjects = [
    ...STATIC_SUBJECTS,
    ...fields.map((f) => ({ value: `field:${f.id}`, label: f.label })),
    // Keep a deleted field visible so the problem can be seen and fixed.
    ...(fieldId && !fieldType ? [{ value: c.subject, label: 'Deleted field' }] : []),
  ];
  const ops = operatorsFor(c.subject, fields);
  const errorId = error ? `${c.key}-error` : undefined;

  const setSubject = (subject: string) => {
    const next = { ...newCondition(subject), key: c.key };
    next.op = operatorsFor(subject, fields)[0] ?? '';
    if (subject === 'email_status') next.value = 'active';
    onChange(next);
  };

  let valueInput: React.ReactNode = null;
  if (c.subject === 'audience') {
    const known = audiences.some((a) => a.id === c.refId);
    valueInput = (
      <>
        <SelectField
          label={`${position}: audience`}
          aria-describedby={errorId}
          aria-invalid={error ? true : undefined}
          hideLabel
          value={c.refId}
          disabled={readOnly}
          onChange={(e) => onChange({ ...c, refId: e.target.value })}
          options={[
            { value: '', label: 'Choose an audience' },
            ...(c.refId && !known ? [{ value: c.refId, label: 'Deleted audience' }] : []),
            ...audiences.map((a) => ({ value: a.id, label: a.name })),
          ]}
        />
        {c.op === 'in' && (
          <SelectField
            label={`${position}: status in the audience`}
            hideLabel
            value={c.state}
            disabled={readOnly}
            onChange={(e) => onChange({ ...c, state: e.target.value })}
            options={[
              { value: 'any', label: 'with any status' },
              ...SUBSCRIBER_STATES.map((s) => ({
                value: s,
                label: `as ${SUBSCRIBER_STATE_LABELS[s].toLowerCase()}`,
              })),
            ]}
          />
        )}
      </>
    );
  } else if (c.subject === 'tag') {
    const known = tags.some((t) => t.id === c.refId);
    valueInput = (
      <SelectField
        label={`${position}: tag`}
        aria-describedby={errorId}
        aria-invalid={error ? true : undefined}
        hideLabel
        value={c.refId}
        disabled={readOnly}
        onChange={(e) => onChange({ ...c, refId: e.target.value })}
        options={[
          { value: '', label: 'Choose a tag' },
          ...(c.refId && !known ? [{ value: c.refId, label: 'Deleted tag' }] : []),
          ...tags.map((t) => ({ value: t.id, label: t.name })),
        ]}
      />
    );
  } else if (c.subject === 'email_status') {
    valueInput = (
      <SelectField
        label={`${position}: email status`}
        hideLabel
        value={c.value}
        disabled={readOnly}
        onChange={(e) => onChange({ ...c, value: e.target.value })}
        options={CONTACT_EMAIL_STATUSES.map((s) => ({ value: s, label: EMAIL_STATUS_LABELS[s]! }))}
      />
    );
  } else if (needsValue(c)) {
    const days = c.op === 'in_last_days' || c.op === 'not_in_last_days';
    const type = days
      ? 'number'
      : c.subject === 'created' || fieldType === 'date'
        ? 'date'
        : fieldType === 'number'
          ? 'number'
          : 'text';
    valueInput = (
      <div className="flex items-center gap-2">
        <TextField
          label={`${position}: value`}
          hideLabel
          type={type}
          inputMode={type === 'number' ? 'decimal' : undefined}
          min={days ? 1 : undefined}
          step={type === 'number' ? 'any' : undefined}
          value={c.value}
          disabled={readOnly}
          aria-describedby={errorId}
          aria-invalid={error ? true : undefined}
          onChange={(e) => onChange({ ...c, value: e.target.value })}
          className="min-w-0 flex-1"
        />
        {days && (
          <span className="text-sm text-ink-600">
            {c.op === 'in_last_days' ? 'days' : 'days ago'}
          </span>
        )}
      </div>
    );
  }

  return (
    <div className="rounded-md border border-ink-200 bg-white p-3 shadow-xs">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
        {/* Subject and comparison side by side; values get a full-width row below. */}
        <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-2">
          <SelectField
            label={`${position}: what to check`}
            hideLabel
            value={c.subject}
            disabled={readOnly}
            onChange={(e) => setSubject(e.target.value)}
            options={subjects}
          />
          <SelectField
            label={`${position}: comparison`}
            hideLabel
            value={c.op}
            disabled={readOnly}
            onChange={(e) => onChange({ ...c, op: e.target.value })}
            options={ops.map((op) => ({ value: op, label: operatorLabel(op) }))}
          />
          {valueInput && (
            <div className="flex min-w-0 flex-col gap-2 sm:col-span-2 sm:flex-row [&>*]:min-w-0 [&>*]:flex-1">
              {valueInput}
            </div>
          )}
        </div>
        {!readOnly && onRemove && (
          <Button
            variant="ghost"
            size="md"
            className="self-end sm:self-auto"
            onClick={onRemove}
            aria-label={`Remove ${position.toLowerCase()}`}
          >
            Remove
          </Button>
        )}
      </div>
      {error && (
        <p id={errorId} className="mt-2 text-sm text-danger-700">
          {error}
        </p>
      )}
    </div>
  );
}
