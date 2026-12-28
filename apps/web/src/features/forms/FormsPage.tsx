import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { FORM_KIND_LABELS, FORM_TEMPLATES, formInputSchema, type FormInput } from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Dialog } from '../../components/ui/Dialog';
import { PageHeader } from '../../components/ui/PageHeader';
import { SelectField } from '../../components/ui/SelectField';
import { Spinner } from '../../components/ui/Spinner';
import { TextField } from '../../components/ui/TextField';
import { EmptyState } from '../../components/ui/EmptyState';
import { Icon } from '../../components/ui/Icon';
import { IconTile } from '../../components/ui/IconTile';
import { timeAgo } from '../../lib/time';
import { useCan } from '../auth/session';
import { useAudiences } from '../contacts/api';
import { useCreateForm, useForms } from './api';

const number = new Intl.NumberFormat();

export function conversion(views: number, submissions: number): string {
  if (views === 0) return '–';
  return `${Math.round((submissions / views) * 1000) / 10}%`;
}

export default function FormsPage() {
  const canWrite = useCan('contacts:write');
  const forms = useForms();
  const [creating, setCreating] = useState(false);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Forms"
        description="Sign-up forms for your website, pop-ups and hosted landing pages."
        actions={canWrite && <Button onClick={() => setCreating(true)}>New form</Button>}
      />
      {forms.isPending && (
        <div className="flex justify-center py-12 text-ink-500">
          <Spinner className="size-5" label="Loading forms" />
        </div>
      )}
      {forms.isError && <Alert tone="danger">{forms.error.message}</Alert>}
      {forms.data && forms.data.length === 0 && (
        <EmptyState icon="form" title="No forms yet">
          {canWrite
            ? 'Create a form, put it on your website or share its page, and new subscribers arrive in your audience.'
            : 'Forms created by your team will appear here.'}
        </EmptyState>
      )}
      {forms.data && forms.data.length > 0 && (
        <Card className="overflow-hidden">
          <ul className="divide-y divide-ink-100">
            {forms.data.map((f) => (
              <li
                key={f.id}
                className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-5 py-4 transition-colors hover:bg-ink-50"
              >
                <div className="flex min-w-0 flex-1 basis-72 items-center gap-3.5">
                  <IconTile tone="green">
                    <Icon name="form" />
                  </IconTile>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <Link
                        to={`/app/forms/${f.id}`}
                        className="truncate font-medium text-ink-900 hover:underline"
                      >
                        {f.name}
                      </Link>
                      <Badge tone={f.status === 'published' ? 'success' : 'neutral'}>
                        {f.status === 'published' ? 'Published' : 'Draft'}
                      </Badge>
                    </div>
                    <p className="mt-1 truncate text-sm text-ink-500">
                      {FORM_KIND_LABELS[f.kind]} · {f.audienceName ?? 'No audience'} · Edited{' '}
                      {timeAgo(f.updatedAt)}
                    </p>
                  </div>
                </div>
                <dl className="flex gap-5 text-sm" aria-label="Last 30 days">
                  <div>
                    <dt className="text-xs text-ink-500">Views (30 days)</dt>
                    <dd className="font-semibold text-ink-900">{number.format(f.views)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-ink-500">Sign-ups</dt>
                    <dd className="font-semibold text-ink-900">{number.format(f.submissions)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-ink-500">Conversion</dt>
                    <dd className="font-semibold text-ink-900">
                      {conversion(f.views, f.submissions)}
                    </dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {creating && <NewFormDialog onClose={() => setCreating(false)} />}
    </div>
  );
}

function NewFormDialog({ onClose }: { onClose: () => void }) {
  const audiences = useAudiences();
  const [name, setName] = useState('');
  const [templateKey, setTemplateKey] = useState(FORM_TEMPLATES[0]!.key);
  const [audienceId, setAudienceId] = useState('');
  const create = useCreateForm();
  const navigate = useNavigate();
  const chosenAudience = audienceId || audiences.data?.[0]?.id || '';
  const template = FORM_TEMPLATES.find((t) => t.key === templateKey)!;
  const input: FormInput = {
    name,
    audienceId: chosenAudience || null,
    tagIds: [],
    ...template.build(),
  };
  const parsed = formInputSchema.safeParse(input);
  const nameError =
    name && !parsed.success
      ? parsed.error.issues.find((i) => i.path[0] === 'name')?.message
      : undefined;

  const submit = () => {
    if (!parsed.success) return;
    create.mutate(input, { onSuccess: ({ id }) => navigate(`/app/forms/${id}`) });
  };

  return (
    <Dialog
      title="New form"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!parsed.success} loading={create.isPending}>
            Create form
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <TextField
          label="Name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          hint="For your team; visitors don't see it."
          error={nameError}
          autoFocus
        />
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium text-ink-800">Start from</legend>
          {FORM_TEMPLATES.map((t) => (
            <label
              key={t.key}
              className="flex cursor-pointer items-start gap-3 rounded-md border border-ink-200 p-3 has-[:checked]:border-brand-500 has-[:checked]:bg-brand-50"
            >
              <input
                type="radio"
                name="template"
                className="mt-1"
                value={t.key}
                checked={templateKey === t.key}
                onChange={() => setTemplateKey(t.key)}
              />
              <span>
                <span className="block text-sm font-medium text-ink-900">
                  {t.name}{' '}
                  <span className="font-normal text-ink-500">· {FORM_KIND_LABELS[t.kind]}</span>
                </span>
                <span className="block text-sm text-ink-500">{t.description}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <SelectField
          label="Audience people subscribe to"
          value={chosenAudience}
          onChange={(e) => setAudienceId(e.target.value)}
          options={[
            ...(chosenAudience ? [] : [{ value: '', label: 'Choose later' }]),
            ...(audiences.data ?? []).map((a) => ({
              value: a.id,
              label: `${a.name}${a.doubleOptIn ? ' (double opt-in)' : ''}`,
            })),
          ]}
        />
        <p className="-mt-2 text-sm text-ink-500">
          Double opt-in is set on the audience: people confirm by email before they are subscribed.
        </p>
        {create.isError && <Alert tone="danger">{create.error.message}</Alert>}
      </form>
    </Dialog>
  );
}
