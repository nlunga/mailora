import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import {
  CUSTOM_FIELD_TYPES,
  customFieldCreateSchema,
  tagInputSchema,
  type CustomFieldType,
  type TagSummary,
} from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { ConfirmButton } from '../../components/ui/ConfirmButton';
import { PageHeader } from '../../components/ui/PageHeader';
import { SelectField } from '../../components/ui/SelectField';
import { TextField } from '../../components/ui/TextField';
import { apiErrorState, zodFieldErrors, type FieldErrors } from '../../lib/forms';
import { useCan } from '../auth/session';
import {
  useCreateCustomField,
  useCreateTag,
  useCustomFields,
  useDeleteCustomField,
  useDeleteTag,
  useRenameTag,
  useTags,
} from './api';

const TYPE_LABELS: Record<CustomFieldType, string> = {
  text: 'Text',
  number: 'Number',
  date: 'Date',
  boolean: 'Yes / no',
};

/** A merge-tag key suggested from the label: "Company name" → company_name. */
export function suggestKey(label: string): string {
  const key = label
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^[^a-z]+|_+$/g, '')
    .slice(0, 40)
    .replace(/_+$/, '');
  return key;
}

export default function ContactSettingsPage() {
  const canWrite = useCan('contacts:write');
  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link to="/app/contacts" className="text-sm font-medium text-brand-700 hover:underline">
          ← Contacts
        </Link>
      </div>
      <PageHeader
        title="Fields & tags"
        description="Shape the information you keep about contacts."
      />
      <div className="grid gap-6 lg:grid-cols-2">
        <FieldsCard canWrite={canWrite} />
        <TagsCard canWrite={canWrite} />
      </div>
    </div>
  );
}

function FieldsCard({ canWrite }: { canWrite: boolean }) {
  const fields = useCustomFields();
  const create = useCreateCustomField();
  const remove = useDeleteCustomField();
  const [label, setLabel] = useState('');
  const [key, setKey] = useState('');
  const [keyEdited, setKeyEdited] = useState(false);
  const [type, setType] = useState<CustomFieldType>('text');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [message, setMessage] = useState<string | null>(null);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    const parsed = customFieldCreateSchema.safeParse({ label, key, type });
    if (!parsed.success) {
      setErrors(zodFieldErrors(parsed.error));
      return;
    }
    setErrors({});
    create.mutate(parsed.data, {
      onSuccess: () => {
        setLabel('');
        setKey('');
        setKeyEdited(false);
        setType('text');
      },
      onError: (err) => {
        const state = apiErrorState(err);
        setErrors(state.fields);
        setMessage(state.message);
      },
    });
  }

  return (
    <Card className="flex flex-col gap-4 p-5 sm:p-6">
      <div>
        <h2 className="text-base font-semibold text-ink-900">Custom fields</h2>
        <p className="mt-1 text-sm text-ink-500">
          Extra details such as company or plan. The key is used as a merge tag in emails and cannot
          change later.
        </p>
      </div>
      {fields.data?.length === 0 && <p className="text-sm text-ink-500">No custom fields yet.</p>}
      {(fields.data?.length ?? 0) > 0 && (
        <ul className="divide-y divide-ink-100 rounded-md border border-ink-200">
          {fields.data!.map((f) => (
            <li key={f.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-ink-900">{f.label}</p>
                <p className="text-xs text-ink-500">
                  <code>{`{{contact.${f.key}}}`}</code> · {TYPE_LABELS[f.type]}
                </p>
              </div>
              {canWrite && (
                <ConfirmButton
                  size="sm"
                  confirmLabel="Delete field and values"
                  onConfirm={() => remove.mutate(f.id)}
                >
                  Delete
                </ConfirmButton>
              )}
            </li>
          ))}
        </ul>
      )}
      {remove.isError && <Alert tone="danger">{remove.error.message}</Alert>}
      {canWrite && (
        <form
          noValidate
          onSubmit={onSubmit}
          className="flex flex-col gap-3 border-t border-ink-100 pt-4"
        >
          {message && <Alert tone="danger">{message}</Alert>}
          <TextField
            label="Field name"
            value={label}
            error={errors.label}
            onChange={(e) => {
              setLabel(e.target.value);
              if (!keyEdited) setKey(suggestKey(e.target.value));
            }}
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField
              label="Key"
              value={key}
              error={errors.key}
              hint="Lowercase letters, numbers and underscores."
              onChange={(e) => {
                setKey(e.target.value);
                setKeyEdited(true);
              }}
            />
            <SelectField
              label="Type"
              value={type}
              onChange={(e) => setType(e.target.value as CustomFieldType)}
              options={CUSTOM_FIELD_TYPES.map((t) => ({ value: t, label: TYPE_LABELS[t] }))}
            />
          </div>
          <div className="flex justify-end">
            <Button type="submit" variant="secondary" loading={create.isPending}>
              Add field
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}

function TagsCard({ canWrite }: { canWrite: boolean }) {
  const tags = useTags();
  const create = useCreateTag();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | undefined>();

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    const parsed = tagInputSchema.safeParse({ name });
    if (!parsed.success) {
      setError(zodFieldErrors(parsed.error).name);
      return;
    }
    setError(undefined);
    create.mutate(parsed.data.name, {
      onSuccess: () => setName(''),
      onError: (err) => {
        const state = apiErrorState(err);
        setError(state.fields.name ?? state.message ?? undefined);
      },
    });
  }

  return (
    <Card className="flex flex-col gap-4 p-5 sm:p-6">
      <div>
        <h2 className="text-base font-semibold text-ink-900">Tags</h2>
        <p className="mt-1 text-sm text-ink-500">
          Labels for grouping contacts, such as “VIP” or “Trade show 2026”.
        </p>
      </div>
      {tags.data?.length === 0 && <p className="text-sm text-ink-500">No tags yet.</p>}
      {(tags.data?.length ?? 0) > 0 && (
        <ul className="divide-y divide-ink-100 rounded-md border border-ink-200">
          {tags.data!.map((t) => (
            <TagRow key={`${t.id}:${t.name}`} tag={t} canWrite={canWrite} />
          ))}
        </ul>
      )}
      {canWrite && (
        <form
          noValidate
          onSubmit={onSubmit}
          className="flex flex-col gap-3 border-t border-ink-100 pt-4 sm:flex-row sm:items-start"
        >
          <TextField
            label="New tag"
            value={name}
            error={error}
            onChange={(e) => setName(e.target.value)}
            className="sm:flex-1"
          />
          <Button type="submit" variant="secondary" loading={create.isPending} className="sm:mt-7">
            Add tag
          </Button>
        </form>
      )}
    </Card>
  );
}

function TagRow({ tag, canWrite }: { tag: TagSummary; canWrite: boolean }) {
  const rename = useRenameTag();
  const remove = useDeleteTag();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(tag.name);
  const error = rename.error ? apiErrorState(rename.error) : null;

  if (editing) {
    return (
      <li className="px-3.5 py-2.5">
        <form
          noValidate
          className="flex flex-col gap-2 sm:flex-row sm:items-start"
          onSubmit={(e) => {
            e.preventDefault();
            rename.mutate(
              { id: tag.id, name: name.trim() },
              { onSuccess: () => setEditing(false) },
            );
          }}
        >
          <TextField
            label={`Rename ${tag.name}`}
            value={name}
            error={error ? (error.fields.name ?? error.message ?? undefined) : undefined}
            onChange={(e) => setName(e.target.value)}
            className="sm:flex-1"
            autoFocus
          />
          <div className="flex gap-1 sm:mt-7">
            <Button size="sm" type="submit" loading={rename.isPending}>
              Save
            </Button>
            <Button size="sm" variant="ghost" type="button" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </form>
      </li>
    );
  }
  return (
    <li className="flex items-center justify-between gap-3 px-3.5 py-2.5">
      <div className="min-w-0">
        <Link
          to={`/app/contacts?tagId=${tag.id}`}
          className="truncate text-sm font-medium text-ink-900 hover:text-brand-700 hover:underline"
        >
          {tag.name}
        </Link>
        <p className="text-xs text-ink-500">
          {tag.contactCount} {tag.contactCount === 1 ? 'contact' : 'contacts'}
        </p>
      </div>
      {canWrite && (
        <div className="flex gap-1">
          <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
            Rename
          </Button>
          <ConfirmButton
            size="sm"
            confirmLabel="Delete tag"
            onConfirm={() => remove.mutate(tag.id)}
          >
            Delete
          </ConfirmButton>
        </div>
      )}
    </li>
  );
}
