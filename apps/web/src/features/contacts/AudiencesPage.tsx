import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import {
  SUBSCRIBER_STATE_LABELS,
  audienceInputSchema,
  type AudienceSummary,
} from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Checkbox } from '../../components/ui/Checkbox';
import { ConfirmButton } from '../../components/ui/ConfirmButton';
import { PageHeader } from '../../components/ui/PageHeader';
import { Spinner } from '../../components/ui/Spinner';
import { TextField } from '../../components/ui/TextField';
import { apiErrorState, zodFieldErrors, type FieldErrors } from '../../lib/forms';
import { useCan } from '../auth/session';
import { useAudiences, useCreateAudience, useDeleteAudience, useUpdateAudience } from './api';

const number = new Intl.NumberFormat();

export default function AudiencesPage() {
  const canWrite = useCan('contacts:write');
  const audiences = useAudiences();
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Audiences"
        description="Lists people subscribe to. Each contact has their own status in every audience."
      />
      {canWrite && (
        <Card className="p-5 sm:p-6">
          <h2 className="mb-4 text-base font-semibold text-ink-900">New audience</h2>
          <AudienceForm />
        </Card>
      )}
      {audiences.isPending && (
        <div className="flex justify-center py-12 text-ink-500">
          <Spinner className="size-5" label="Loading audiences" />
        </div>
      )}
      {audiences.isError && <Alert tone="danger">{audiences.error.message}</Alert>}
      {audiences.data?.length === 0 && (
        <Card className="px-6 py-12 text-center">
          <h2 className="text-base font-semibold text-ink-900">No audiences yet</h2>
          <p className="mt-1 text-sm text-ink-500">
            Create an audience for each kind of email you send, such as a newsletter or product
            updates.
          </p>
        </Card>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        {audiences.data?.map((a) => (
          <AudienceCard key={a.id} audience={a} canWrite={canWrite} />
        ))}
      </div>
    </div>
  );
}

function AudienceForm({ audience, onDone }: { audience?: AudienceSummary; onDone?: () => void }) {
  const create = useCreateAudience();
  const update = useUpdateAudience();
  const [name, setName] = useState(audience?.name ?? '');
  const [description, setDescription] = useState(audience?.description ?? '');
  const [doubleOptIn, setDoubleOptIn] = useState(audience?.doubleOptIn ?? true);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [message, setMessage] = useState<string | null>(null);
  const pending = create.isPending || update.isPending;

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    const parsed = audienceInputSchema.safeParse({ name, description, doubleOptIn });
    if (!parsed.success) {
      setErrors(zodFieldErrors(parsed.error));
      return;
    }
    setErrors({});
    const handlers = {
      onSuccess: () => {
        if (!audience) {
          setName('');
          setDescription('');
          setDoubleOptIn(true);
        }
        onDone?.();
      },
      onError: (err: unknown) => {
        const state = apiErrorState(err);
        setErrors(state.fields);
        setMessage(state.message);
      },
    };
    if (audience) update.mutate({ id: audience.id, ...parsed.data }, handlers);
    else create.mutate(parsed.data, handlers);
  }

  return (
    <form noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
      {message && <Alert tone="danger">{message}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label="Name"
          required
          value={name}
          error={errors.name}
          onChange={(e) => setName(e.target.value)}
        />
        <TextField
          label="Description"
          value={description}
          error={errors.description}
          hint="Optional. Only your team sees this."
          onChange={(e) => setDescription(e.target.value)}
        />
      </div>
      <Checkbox
        label="Ask new sign-ups to confirm by email (double opt-in)"
        checked={doubleOptIn}
        onChange={(e) => setDoubleOptIn(e.target.checked)}
      />
      <div className="flex justify-end gap-2">
        {onDone && (
          <Button type="button" variant="ghost" onClick={onDone}>
            Cancel
          </Button>
        )}
        <Button type="submit" loading={pending}>
          {audience ? 'Save' : 'Create audience'}
        </Button>
      </div>
    </form>
  );
}

function AudienceCard({ audience, canWrite }: { audience: AudienceSummary; canWrite: boolean }) {
  const [editing, setEditing] = useState(false);
  const remove = useDeleteAudience();
  const total = Object.values(audience.counts).reduce((a, b) => a + b, 0);
  if (editing) {
    return (
      <Card className="p-5">
        <AudienceForm audience={audience} onDone={() => setEditing(false)} />
      </Card>
    );
  }
  return (
    <Card className="flex flex-col gap-4 p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="truncate text-base font-semibold text-ink-900">
            <Link
              to={`/app/contacts?audienceId=${audience.id}`}
              className="hover:text-brand-700 hover:underline"
            >
              {audience.name}
            </Link>
          </h2>
          {audience.description && (
            <p className="mt-0.5 text-sm text-ink-500">{audience.description}</p>
          )}
        </div>
        <p className="shrink-0 text-right">
          <span className="block text-xl font-semibold text-ink-900 tabular-nums">
            {number.format(audience.counts.subscribed)}
          </span>
          <span className="text-xs text-ink-500">subscribed</span>
        </p>
      </div>
      <dl className="grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
        {(['pending', 'unsubscribed', 'bounced', 'suppressed'] as const).map((s) => (
          <div key={s} className="flex justify-between gap-2">
            <dt className="text-ink-500">{SUBSCRIBER_STATE_LABELS[s]}</dt>
            <dd className="font-medium text-ink-800 tabular-nums">
              {number.format(audience.counts[s])}
            </dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ink-100 pt-3 text-xs text-ink-500">
        <span>
          {number.format(total)} {total === 1 ? 'member' : 'members'} · double opt-in{' '}
          {audience.doubleOptIn ? 'on' : 'off'}
        </span>
        {canWrite && (
          <div className="flex gap-1">
            <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
              Edit
            </Button>
            <ConfirmButton
              size="sm"
              confirmLabel="Delete audience"
              loading={remove.isPending}
              onConfirm={() => remove.mutate(audience.id)}
            >
              Delete
            </ConfirmButton>
          </div>
        )}
      </div>
      {remove.isError && <Alert tone="danger">{remove.error.message}</Alert>}
    </Card>
  );
}
