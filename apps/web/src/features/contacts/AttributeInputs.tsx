import type { CustomFieldSummary } from '@mailora/shared';
import { SelectField } from '../../components/ui/SelectField';
import { TextField } from '../../components/ui/TextField';
import type { FieldErrors } from '../../lib/forms';

export type AttributeDraft = Record<string, string>;

/** Form strings from stored values. */
export function toDraft(
  fields: CustomFieldSummary[],
  values: Record<string, unknown>,
): AttributeDraft {
  const draft: AttributeDraft = {};
  for (const f of fields) {
    const v = values[f.id];
    draft[f.id] = v === undefined || v === null ? '' : String(v);
  }
  return draft;
}

/**
 * Typed values for the API. Blank means "clear" (null). A number that does not
 * parse is sent as text so the server returns a field error for it.
 */
export function fromDraft(
  fields: CustomFieldSummary[],
  draft: AttributeDraft,
): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  for (const f of fields) {
    const raw = (draft[f.id] ?? '').trim();
    if (raw === '') out[f.id] = null;
    else if (f.type === 'number') out[f.id] = Number.isFinite(Number(raw)) ? Number(raw) : raw;
    else if (f.type === 'boolean') out[f.id] = raw === 'true';
    else out[f.id] = raw;
  }
  return out;
}

export function AttributeInputs({
  fields,
  draft,
  onChange,
  errors,
}: {
  fields: CustomFieldSummary[];
  draft: AttributeDraft;
  onChange: (next: AttributeDraft) => void;
  errors: FieldErrors;
}) {
  if (fields.length === 0) return null;
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {fields.map((f) => {
        const value = draft[f.id] ?? '';
        const set = (v: string) => onChange({ ...draft, [f.id]: v });
        const error = errors[`attributes.${f.id}`];
        if (f.type === 'boolean') {
          return (
            <SelectField
              key={f.id}
              label={f.label}
              value={value}
              error={error}
              onChange={(e) => set(e.target.value)}
              options={[
                { value: '', label: 'Not set' },
                { value: 'true', label: 'Yes' },
                { value: 'false', label: 'No' },
              ]}
            />
          );
        }
        return (
          <TextField
            key={f.id}
            label={f.label}
            type={f.type === 'date' ? 'date' : 'text'}
            inputMode={f.type === 'number' ? 'decimal' : undefined}
            maxLength={f.type === 'text' ? 500 : undefined}
            value={value}
            error={error}
            hint={`{{contact.${f.key}}}`}
            onChange={(e) => set(e.target.value)}
          />
        );
      })}
    </div>
  );
}
