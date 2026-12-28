import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import {
  AUTOMATION_STATUS_LABELS,
  automationCreateSchema,
  type AutomationStatus,
  type AutomationTrigger,
} from '@mailora/shared';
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
import { useCampaigns } from '../campaigns/api';
import { useAudiences, useCustomFields, useTags } from '../contacts/api';
import { useAutomations, useCreateAutomation } from './api';
import { useForms } from '../forms/api';
import { describeTrigger, EMPTY_LOOKUPS, type Lookups } from './labels';
import { TriggerFields } from './TriggerFields';

export const AUTOMATION_TONES: Record<AutomationStatus, 'neutral' | 'success' | 'warning'> = {
  draft: 'neutral',
  active: 'success',
  paused: 'warning',
};

const number = new Intl.NumberFormat();

/** Audiences, tags, fields, campaigns and forms, for labels and pickers. */
export function useLookups(): Lookups {
  const audiences = useAudiences();
  const tags = useTags();
  const fields = useCustomFields();
  const campaigns = useCampaigns(false);
  const forms = useForms();
  return useMemo(
    () => ({
      ...EMPTY_LOOKUPS,
      audiences: audiences.data ?? [],
      tags: tags.data ?? [],
      fields: fields.data ?? [],
      campaigns: (campaigns.data ?? []).map((c) => ({ id: c.id, name: c.name })),
      forms: (forms.data ?? []).map((f) => ({ id: f.id, name: f.name })),
    }),
    [audiences.data, tags.data, fields.data, campaigns.data, forms.data],
  );
}

export default function AutomationsPage() {
  const canWrite = useCan('automations:write');
  const automations = useAutomations();
  const lookups = useLookups();
  const [creating, setCreating] = useState(false);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Automations"
        description="Emails and actions that run by themselves when contacts do something."
        actions={canWrite && <Button onClick={() => setCreating(true)}>New automation</Button>}
      />
      {automations.isPending && (
        <div className="flex justify-center py-12 text-ink-500">
          <Spinner className="size-5" label="Loading automations" />
        </div>
      )}
      {automations.isError && <Alert tone="danger">{automations.error.message}</Alert>}
      {automations.data && automations.data.length === 0 && (
        <EmptyState icon="flow" title="No automations yet">
          {canWrite
            ? 'Welcome new subscribers, follow up on clicks or mark birthdays: create an automation and choose what starts it.'
            : 'Automations created by your team will appear here.'}
        </EmptyState>
      )}
      {automations.data && automations.data.length > 0 && (
        <Card className="overflow-hidden">
          <ul className="divide-y divide-ink-100">
            {automations.data.map((a) => (
              <li
                key={a.id}
                className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-5 py-4 transition-colors hover:bg-ink-50"
              >
                <div className="flex min-w-0 flex-1 basis-72 items-center gap-3.5">
                  <IconTile tone="violet">
                    <Icon name="flow" />
                  </IconTile>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <Link
                        to={`/app/automations/${a.id}`}
                        className="truncate font-medium text-ink-900 hover:underline"
                      >
                        {a.name}
                      </Link>
                      <Badge tone={AUTOMATION_TONES[a.status]}>
                        {AUTOMATION_STATUS_LABELS[a.status]}
                      </Badge>
                    </div>
                    <p className="mt-1 truncate text-sm text-ink-500">
                      {describeTrigger(a.trigger, lookups)}
                      {a.audience ? ` · ${a.audience.name}` : ' · No audience'} · Edited{' '}
                      {timeAgo(a.updatedAt)}
                    </p>
                  </div>
                </div>
                <dl className="flex gap-5 text-sm">
                  <div>
                    <dt className="text-xs text-ink-500">In progress</dt>
                    <dd className="font-semibold text-ink-900">
                      {number.format(a.counts.inProgress)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-ink-500">Completed</dt>
                    <dd className="font-semibold text-ink-900">
                      {number.format(a.counts.completed)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-ink-500">Failed</dt>
                    <dd
                      className={
                        a.counts.failed > 0
                          ? 'font-semibold text-danger-700'
                          : 'font-semibold text-ink-900'
                      }
                    >
                      {number.format(a.counts.failed)}
                    </dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {creating && <NewAutomationDialog lookups={lookups} onClose={() => setCreating(false)} />}
    </div>
  );
}

function NewAutomationDialog({ lookups, onClose }: { lookups: Lookups; onClose: () => void }) {
  const [name, setName] = useState('');
  // The first audience until one is chosen, also when the list arrives after the
  // dialog opened (a cached list may refresh with an audience made meanwhile).
  const [chosenAudience, setAudienceId] = useState('');
  const audienceId = chosenAudience || lookups.audiences[0]?.id || '';
  const [trigger, setTrigger] = useState<AutomationTrigger>({
    type: 'subscribed',
    includeImports: false,
  });
  const create = useCreateAutomation();
  const navigate = useNavigate();
  const parsed = automationCreateSchema.safeParse({ name, audienceId, trigger });
  const nameError =
    name && !parsed.success
      ? parsed.error.issues.find((i) => i.path[0] === 'name')?.message
      : undefined;

  const submit = () => {
    if (!parsed.success) return;
    create.mutate(parsed.data, { onSuccess: ({ id }) => navigate(`/app/automations/${id}`) });
  };

  return (
    <Dialog
      title="New automation"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!parsed.success} loading={create.isPending}>
            Create automation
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
          hint="For your team; contacts don't see it."
          error={nameError}
          autoFocus
        />
        <SelectField
          label="Audience"
          value={audienceId}
          onChange={(e) => setAudienceId(e.target.value)}
          options={[
            ...(audienceId ? [] : [{ value: '', label: 'Choose an audience' }]),
            ...lookups.audiences.map((a) => ({ value: a.id, label: a.name })),
          ]}
          error={
            lookups.audiences.length === 0 ? 'Create an audience under Contacts first.' : undefined
          }
        />
        <p className="-mt-2 text-xs text-ink-500">
          Only contacts subscribed to this audience take part, and they leave if they unsubscribe.
          It cannot change after publishing.
        </p>
        <TriggerFields trigger={trigger} onChange={setTrigger} lookups={lookups} />
        {create.isError && <Alert tone="danger">{create.error.message}</Alert>}
      </form>
    </Dialog>
  );
}
