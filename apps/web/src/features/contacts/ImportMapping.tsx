import { useMemo, useState, type FormEvent } from 'react';
import {
  importStartSchema,
  suggestMapping,
  validateImportRow,
  type AudienceSummary,
  type CustomFieldSummary,
  type ImportDetail,
  type ImportFieldDefinition,
  type ImportTarget,
  type TagSummary,
} from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Checkbox } from '../../components/ui/Checkbox';
import { ConfirmButton } from '../../components/ui/ConfirmButton';
import { SelectField } from '../../components/ui/SelectField';
import { apiErrorState, zodFieldErrors, type FieldErrors } from '../../lib/forms';
import { useCancelImport, useStartImport } from './imports-api';

const PROPERTY_LABELS: Record<'email' | 'firstName' | 'lastName', string> = {
  email: 'Email address',
  firstName: 'First name',
  lastName: 'Last name',
};

function targetLabel(target: ImportTarget, fields: ReadonlyMap<string, ImportFieldDefinition>) {
  if (target.startsWith('field:')) return fields.get(target.slice(6))?.label ?? 'Deleted field';
  return PROPERTY_LABELS[target as keyof typeof PROPERTY_LABELS];
}

/**
 * Step two of an import: match each CSV column to a contact property, choose
 * where the contacts go, and preview the first rows exactly as the import
 * will read them (the same validator runs on the server).
 */
export function ImportMapping({
  detail,
  audiences,
  tags,
  fields,
}: {
  detail: ImportDetail;
  audiences: AudienceSummary[];
  tags: TagSummary[];
  fields: CustomFieldSummary[];
}) {
  const start = useStartImport(detail.id);
  const discard = useCancelImport(detail.id);
  const [columns, setColumns] = useState<Array<ImportTarget | null>>(() =>
    suggestMapping(detail.headers, fields),
  );
  const [audienceId, setAudienceId] = useState('');
  const [status, setStatus] = useState<'pending' | 'subscribed'>('pending');
  const [consent, setConsent] = useState(false);
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [updateExisting, setUpdateExisting] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [message, setMessage] = useState<string | null>(null);

  const fieldMap = useMemo(
    () => new Map<string, ImportFieldDefinition>(fields.map((f) => [f.id, f])),
    [fields],
  );
  const targetOptions = [
    { value: '', label: 'Don’t import' },
    ...Object.entries(PROPERTY_LABELS).map(([value, label]) => ({ value, label })),
    ...fields.map((f) => ({ value: `field:${f.id}`, label: `${f.label} (custom field)` })),
  ];
  const mapped = columns
    .map((target, i) => ({ target, i }))
    .filter((c): c is { target: ImportTarget; i: number } => c.target !== null);

  // Picking a target already used by another column moves it here.
  function choose(index: number, value: string) {
    const target = (value || null) as ImportTarget | null;
    setColumns((prev) => prev.map((t, i) => (i === index ? target : t === target ? null : t)));
    setErrors((e) => ({ ...e, columns: undefined }));
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    const parsed = importStartSchema.safeParse({
      columns,
      audienceId: audienceId || null,
      status,
      consentAttested: consent,
      tagIds,
      updateExisting,
    });
    if (!parsed.success) {
      setErrors(zodFieldErrors(parsed.error));
      return;
    }
    setErrors({});
    start.mutate(parsed.data, {
      onError: (err) => {
        const state = apiErrorState(err);
        setErrors(state.fields);
        setMessage(state.message);
      },
    });
  }

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-6">
      <Card className="flex flex-col gap-4 p-5">
        <div>
          <h2 className="text-base font-semibold text-ink-900">Match columns</h2>
          <p className="mt-1 text-sm text-ink-500">
            Choose where each column of{' '}
            <span className="font-medium text-ink-700">{detail.fileName}</span> goes. One column
            must be the email address.
          </p>
        </div>
        {errors.columns && <Alert tone="danger">{errors.columns}</Alert>}
        <ul className="divide-y divide-ink-100 rounded-md border border-ink-200">
          {detail.headers.map((header, i) => {
            const samples = detail.preview
              .map((row) => row[i]?.trim())
              .filter(Boolean)
              .slice(0, 3);
            return (
              <li key={i} className="grid gap-2 px-4 py-3 sm:grid-cols-2 sm:items-center sm:gap-6">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-ink-900">{header}</p>
                  <p className="truncate text-xs text-ink-500">
                    {samples.length > 0 ? samples.join(' · ') : 'No values in the first rows'}
                  </p>
                </div>
                <SelectField
                  label={`Import “${header}” as`}
                  hideLabel
                  value={columns[i] ?? ''}
                  onChange={(e) => choose(i, e.target.value)}
                  options={targetOptions}
                />
              </li>
            );
          })}
        </ul>
      </Card>

      <Card className="flex flex-col gap-3 p-5">
        <div>
          <h2 className="text-base font-semibold text-ink-900">Preview</h2>
          <p className="mt-1 text-sm text-ink-500">
            The first {detail.preview.length} of {detail.totalRows.toLocaleString()} rows, as they
            will be imported. Duplicates and existing contacts are checked during the import.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-ink-500">
              <tr>
                <th scope="col" className="px-2 py-2 font-medium">
                  Check
                </th>
                {mapped.map((c) => (
                  <th key={c.i} scope="col" className="px-2 py-2 font-medium">
                    {targetLabel(c.target, fieldMap)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-ink-100">
              {detail.preview.map((row, r) => {
                const result = validateImportRow(row, columns, fieldMap);
                return (
                  <tr key={r}>
                    <td
                      className={
                        result.ok
                          ? 'min-w-48 px-2 py-2 text-success-700'
                          : 'min-w-48 px-2 py-2 text-danger-700'
                      }
                    >
                      {result.ok ? 'Ready' : result.error}
                    </td>
                    {mapped.map((c) => (
                      <td key={c.i} className="max-w-48 truncate px-2 py-2 text-ink-800">
                        {row[c.i]}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      <Card className="flex flex-col gap-4 p-5">
        <h2 className="text-base font-semibold text-ink-900">Options</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField
            label="Add to audience"
            value={audienceId}
            onChange={(e) => {
              setAudienceId(e.target.value);
              setConsent(false);
            }}
            error={errors.audienceId}
            options={[
              { value: '', label: 'Don’t add to an audience' },
              ...audiences.map((a) => ({ value: a.id, label: a.name })),
            ]}
          />
          {audienceId && (
            <SelectField
              label="Status for people new to this audience"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value as 'pending' | 'subscribed');
                setConsent(false);
              }}
              options={[
                { value: 'pending', label: 'Pending confirmation' },
                { value: 'subscribed', label: 'Subscribed' },
              ]}
            />
          )}
        </div>
        {audienceId && (
          <p className="text-sm text-ink-500">
            People already in the audience keep their current status. Anyone who unsubscribed stays
            unsubscribed.
          </p>
        )}
        {audienceId && status === 'subscribed' && (
          <Checkbox
            label="I confirm everyone in this file agreed to receive email from us."
            checked={consent}
            onChange={(e) => {
              setConsent(e.target.checked);
              setErrors((x) => ({ ...x, consentAttested: undefined }));
            }}
            error={errors.consentAttested}
          />
        )}
        {tags.length > 0 && (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium text-ink-800">
              Tag everyone in this file
            </legend>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              {tags.map((t) => (
                <Checkbox
                  key={t.id}
                  label={t.name}
                  checked={tagIds.includes(t.id)}
                  onChange={(e) =>
                    setTagIds((prev) =>
                      e.target.checked ? [...prev, t.id] : prev.filter((x) => x !== t.id),
                    )
                  }
                />
              ))}
            </div>
            {errors.tagIds && <p className="text-sm text-danger-700">{errors.tagIds}</p>}
          </fieldset>
        )}
        <Checkbox
          label="Update names and custom fields of contacts that already exist (blank cells never clear data)"
          checked={updateExisting}
          onChange={(e) => setUpdateExisting(e.target.checked)}
        />
      </Card>

      {message && <Alert tone="danger">{message}</Alert>}
      <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
        <ConfirmButton
          confirmLabel="Discard this upload?"
          loading={discard.isPending}
          onConfirm={() =>
            discard.mutate(undefined, { onError: (err) => setMessage(apiErrorState(err).message) })
          }
        >
          Discard
        </ConfirmButton>
        <Button type="submit" loading={start.isPending}>
          Import {detail.totalRows.toLocaleString()} rows
        </Button>
      </div>
    </form>
  );
}
