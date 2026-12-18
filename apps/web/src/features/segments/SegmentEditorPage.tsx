import { useMemo, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import {
  segmentInputSchema,
  type AudienceSummary,
  type CustomFieldSummary,
  type SegmentDetail,
  type TagSummary,
} from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { ConfirmButton } from '../../components/ui/ConfirmButton';
import { PageHeader } from '../../components/ui/PageHeader';
import { Spinner } from '../../components/ui/Spinner';
import { TextField } from '../../components/ui/TextField';
import { apiErrorState, type FieldErrors } from '../../lib/forms';
import { useDebounced } from '../../lib/use-debounced';
import { useCan } from '../auth/session';
import { useAudiences, useCustomFields, useTags } from '../contacts/api';
import { contactName } from '../contacts/StateBadge';
import {
  useCreateSegment,
  useDeleteSegment,
  useSegment,
  useSegmentPreview,
  useUpdateSegment,
} from './api';
import { SegmentBuilder } from './SegmentBuilder';
import {
  draftProblems,
  emptyDraft,
  fromDefinition,
  toDefinition,
  type SegmentDraft,
} from './segment-draft';

const numberFormat = new Intl.NumberFormat();

export default function SegmentEditorPage() {
  const { id } = useParams();
  const segment = useSegment(id);
  const audiences = useAudiences();
  const tags = useTags();
  const fields = useCustomFields();

  const loading =
    (id && segment.isPending) || audiences.isPending || tags.isPending || fields.isPending;
  if (segment.isError) return <Alert tone="danger">{segment.error.message}</Alert>;
  if (loading) {
    return (
      <div className="flex justify-center py-12 text-ink-500">
        <Spinner className="size-5" label="Loading segment" />
      </div>
    );
  }
  return (
    <Editor
      // A fresh editor per segment, so its draft starts from that segment.
      key={id ?? 'new'}
      segment={id ? segment.data : undefined}
      audiences={audiences.data ?? []}
      tags={tags.data ?? []}
      fields={fields.data ?? []}
    />
  );
}

function Editor({
  segment,
  audiences,
  tags,
  fields,
}: {
  segment: SegmentDetail | undefined;
  audiences: AudienceSummary[];
  tags: TagSummary[];
  fields: CustomFieldSummary[];
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const canWrite = useCan('contacts:write');
  const readOnly = !canWrite;
  const create = useCreateSegment();
  const update = useUpdateSegment(segment?.id ?? '');
  const remove = useDeleteSegment();

  const [name, setName] = useState(segment?.name ?? '');
  const [description, setDescription] = useState(segment?.description ?? '');
  const [draft, setDraft] = useState<SegmentDraft>(() =>
    segment ? fromDefinition(segment.definition) : emptyDraft(),
  );
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [message, setMessage] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(
    (location.state as { notice?: string } | null)?.notice ?? null,
  );
  const [showErrors, setShowErrors] = useState(Boolean(segment));

  const lookups = useMemo(
    () => ({
      audiences: new Map(audiences.map((a) => [a.id, a.name])),
      tags: new Map(tags.map((t) => [t.id, t.name])),
      fields: new Map(fields.map((f) => [f.id, { label: f.label, type: f.type }])),
    }),
    [audiences, tags, fields],
  );
  const result = toDefinition(draft, fields);
  const problems = draftProblems(draft, fields, lookups);
  const errors = new Map([...problems, ...(result.ok ? [] : result.errors)]);
  const usable = result.ok && problems.size === 0 ? result.definition : null;
  const debounced = useDebounced(usable ? JSON.stringify(usable) : null, 500);
  const preview = useSegmentPreview(
    useMemo(() => (debounced ? JSON.parse(debounced) : null), [debounced]),
  );

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    setNotice(null);
    setShowErrors(true);
    if (!usable) {
      setMessage('Some conditions need attention.');
      return;
    }
    const parsed = segmentInputSchema.safeParse({ name, description, definition: usable });
    if (!parsed.success) {
      setFieldErrors({ name: parsed.error.issues.find((i) => i.path[0] === 'name')?.message });
      return;
    }
    setFieldErrors({});
    const onError = (err: unknown) => {
      const state = apiErrorState(err);
      setFieldErrors(state.fields);
      setMessage(state.message ?? state.fields.definition ?? null);
    };
    if (segment) {
      update.mutate(parsed.data, {
        onSuccess: () => setNotice('Segment saved.'),
        onError,
      });
    } else {
      create.mutate(parsed.data, {
        onSuccess: ({ id }) =>
          navigate(`/app/segments/${id}`, { replace: true, state: { notice: 'Segment saved.' } }),
        onError,
      });
    }
  }

  const title = segment ? segment.name : 'New segment';
  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-6">
      <PageHeader
        title={title}
        description="Segments are saved filters. They are re-evaluated every time they are used, so they always match current data."
        actions={
          <>
            <Link
              to="/app/segments"
              className="inline-flex h-10 items-center rounded-md border border-ink-200 bg-white px-4 text-sm font-medium text-ink-800 shadow-xs hover:bg-ink-50"
            >
              All segments
            </Link>
            {segment && (
              <Link
                to={`/app/contacts?segmentId=${segment.id}`}
                className="inline-flex h-10 items-center rounded-md border border-ink-200 bg-white px-4 text-sm font-medium text-ink-800 shadow-xs hover:bg-ink-50"
              >
                View contacts
              </Link>
            )}
          </>
        }
      />

      {notice && <Alert tone="success">{notice}</Alert>}
      {segment && segment.problemCount > 0 && problems.size > 0 && (
        <Alert tone="warning">
          This segment refers to something that was deleted, so it cannot be used until the
          highlighted conditions are fixed.
        </Alert>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
        <div className="flex flex-col gap-6">
          <Card className="flex flex-col gap-4 p-5">
            <TextField
              label="Name"
              value={name}
              required
              maxLength={80}
              disabled={readOnly}
              error={fieldErrors.name}
              onChange={(e) => setName(e.target.value)}
            />
            <TextField
              label="Description (optional)"
              value={description}
              maxLength={500}
              disabled={readOnly}
              error={fieldErrors.description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </Card>

          <Card className="flex flex-col gap-4 p-5">
            <div>
              <h2 className="text-base font-semibold text-ink-900">Conditions</h2>
              <p className="mt-1 text-sm text-ink-500">
                Text comparisons ignore upper and lower case. &ldquo;Does not&rdquo; and &ldquo;is
                not&rdquo; also match contacts with no value. Dates are in UTC.
              </p>
            </div>
            <SegmentBuilder
              draft={draft}
              onChange={(next) => {
                setDraft(next);
                setNotice(null);
              }}
              errors={showErrors ? errors : new Map()}
              readOnly={readOnly}
              audiences={audiences}
              tags={tags}
              fields={fields}
            />
          </Card>

          {message && <Alert tone="danger">{message}</Alert>}
          {!readOnly && (
            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" loading={create.isPending || update.isPending}>
                {segment ? 'Save changes' : 'Save segment'}
              </Button>
              {segment && (
                <ConfirmButton
                  confirmLabel="Click again to delete"
                  loading={remove.isPending}
                  onConfirm={() =>
                    remove.mutate(segment.id, {
                      onSuccess: () => navigate('/app/segments', { replace: true }),
                      onError: (err) => setMessage(apiErrorState(err).message),
                    })
                  }
                >
                  Delete segment
                </ConfirmButton>
              )}
            </div>
          )}
        </div>

        <PreviewPanel
          waiting={!usable}
          loading={preview.isFetching}
          error={preview.isError ? preview.error.message : null}
          count={usable ? preview.data?.count : undefined}
          sample={usable ? (preview.data?.sample ?? []) : []}
        />
      </div>
    </form>
  );
}

function PreviewPanel({
  waiting,
  loading,
  error,
  count,
  sample,
}: {
  waiting: boolean;
  loading: boolean;
  error: string | null;
  count: number | undefined;
  sample: Array<{ id: string; email: string; firstName: string | null; lastName: string | null }>;
}) {
  return (
    <Card className="flex flex-col gap-3 p-5 lg:sticky lg:top-6">
      <h2 className="text-base font-semibold text-ink-900">Preview</h2>
      <div aria-live="polite" className="flex items-center gap-2">
        {waiting ? (
          <p className="text-sm text-ink-500">Complete the conditions to see who matches.</p>
        ) : error ? (
          <p className="text-sm text-danger-700">{error}</p>
        ) : count === undefined ? (
          <Spinner className="size-4" label="Counting contacts" />
        ) : (
          <p className="text-sm text-ink-700">
            <span className="text-2xl font-semibold text-ink-900">
              {numberFormat.format(count)}
            </span>{' '}
            {count === 1 ? 'contact matches' : 'contacts match'}
          </p>
        )}
        {loading && count !== undefined && <Spinner className="size-4" label="Updating" />}
      </div>
      {!waiting && !error && sample.length > 0 && (
        <>
          <p className="text-xs font-medium tracking-wide text-ink-500 uppercase">Newest matches</p>
          <ul className="flex flex-col divide-y divide-ink-100 text-sm">
            {sample.map((c) => (
              <li key={c.id} className="min-w-0 py-2">
                <Link
                  to={`/app/contacts/${c.id}`}
                  className="block truncate font-medium text-ink-900 hover:text-brand-700"
                >
                  {contactName(c) || c.email}
                </Link>
                {contactName(c) && <p className="truncate text-ink-500">{c.email}</p>}
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="text-xs text-ink-500">
        The count includes every matching contact, whatever their subscription status. Add an
        audience or email status condition to narrow it.
      </p>
    </Card>
  );
}
