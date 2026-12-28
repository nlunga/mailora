import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import {
  CAMPAIGN_STATUS_LABELS,
  campaignNameSchema,
  isCampaignArchivable,
  isCampaignDeletable,
  type CampaignCreateInput,
  type CampaignStatus,
  type CampaignSummary,
  isTimeZone,
} from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { ConfirmButton } from '../../components/ui/ConfirmButton';
import { Dialog } from '../../components/ui/Dialog';
import { PageHeader } from '../../components/ui/PageHeader';
import { SelectField } from '../../components/ui/SelectField';
import { Spinner } from '../../components/ui/Spinner';
import { TextField } from '../../components/ui/TextField';
import { Segmented } from '../../components/ui/Segmented';
import { Icon } from '../../components/ui/Icon';
import { IconTile } from '../../components/ui/IconTile';
import { EmptyState } from '../../components/ui/EmptyState';
import { timeAgo } from '../../lib/time';
import { useCan } from '../auth/session';
import { useDesigns, useTemplateLibrary } from '../designs/api';
import {
  useCampaignAction,
  useCampaigns,
  useCreateCampaign,
  useDeleteCampaign,
  useDuplicateCampaign,
} from './api';

export const STATUS_TONES: Record<
  CampaignStatus,
  'neutral' | 'brand' | 'success' | 'warning' | 'danger'
> = {
  draft: 'neutral',
  scheduled: 'brand',
  queued: 'brand',
  sending: 'brand',
  completed: 'success',
  paused: 'warning',
  cancelled: 'neutral',
  failed: 'danger',
};

export function formatWhen(iso: string) {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** The browser's time zone, when it is one the API accepts. */
function localTimeZone(): string | undefined {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return zone && isTimeZone(zone) ? zone : undefined;
  } catch {
    return undefined;
  }
}

function statusLine(c: CampaignSummary) {
  if (c.status === 'scheduled' && c.scheduledAt) return `Sends ${formatWhen(c.scheduledAt)}`;
  if (c.kind === 'transactional' && c.status === 'sending') return 'Live: sent by your app';
  if (c.kind === 'rss' && c.status === 'sending') return 'Active: sends new posts';
  const recipients = c.recipientCount?.toLocaleString();
  if (c.status === 'queued' && recipients) return `${recipients} recipients, sending shortly`;
  if (c.status === 'sending' && recipients) return `Sending to ${recipients} recipients`;
  if (c.status === 'paused') return 'Paused';
  if (c.status === 'completed' && recipients && c.completedAt) {
    return `Sent to ${recipients} recipients ${formatWhen(c.completedAt)}`;
  }
  return `Edited ${timeAgo(c.updatedAt)}${c.updatedBy ? ` by ${c.updatedBy.name}` : ''}`;
}

export default function CampaignsPage() {
  const canWrite = useCan('campaigns:write');
  const [archived, setArchived] = useState(false);
  const campaigns = useCampaigns(archived);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const duplicate = useDuplicateCampaign();
  const remove = useDeleteCampaign();
  const action = useCampaignAction();
  const onError = { onError: (err: Error) => setError(err.message) };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Campaigns"
        description="Compose, check and schedule emails to your audiences."
        actions={canWrite && <Button onClick={() => setCreating(true)}>New campaign</Button>}
      />
      <Segmented
        label="Show"
        value={archived ? 'archived' : 'current'}
        onChange={(v) => setArchived(v === 'archived')}
        options={[
          { value: 'current', label: 'Current' },
          { value: 'archived', label: 'Archived' },
        ]}
      />
      {error && <Alert tone="danger">{error}</Alert>}
      {campaigns.isPending && (
        <div className="flex justify-center py-12 text-ink-500">
          <Spinner className="size-5" label="Loading campaigns" />
        </div>
      )}
      {campaigns.isError && <Alert tone="danger">{campaigns.error.message}</Alert>}
      {campaigns.data && campaigns.data.length === 0 && (
        <EmptyState icon="send" title={archived ? 'No archived campaigns.' : 'No campaigns yet.'}>
          {archived
            ? 'Campaigns you archive are kept here with their reports.'
            : canWrite && 'Create one to start writing to your audience.'}
        </EmptyState>
      )}
      {campaigns.data && campaigns.data.length > 0 && (
        <Card className="overflow-hidden">
          <ul className="divide-y divide-ink-100">
            {campaigns.data.map((c) => (
              <li
                key={c.id}
                className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-5 py-4 transition-colors hover:bg-ink-50"
              >
                <div className="flex min-w-0 flex-1 basis-72 items-center gap-3.5">
                  <IconTile
                    tone={
                      c.kind === 'transactional' ? 'violet' : c.kind === 'rss' ? 'yellow' : 'blue'
                    }
                  >
                    <Icon
                      name={c.kind === 'transactional' ? 'bolt' : c.kind === 'rss' ? 'rss' : 'send'}
                    />
                  </IconTile>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <Link
                        to={`/app/campaigns/${c.id}`}
                        className="truncate font-medium text-ink-900 hover:underline"
                      >
                        {c.name}
                      </Link>
                      <Badge tone={STATUS_TONES[c.status]}>
                        {CAMPAIGN_STATUS_LABELS[c.status]}
                      </Badge>
                      {c.kind === 'transactional' && <Badge>Transactional</Badge>}
                      {c.kind === 'rss' && <Badge>RSS</Badge>}
                    </div>
                    <p className="mt-1 truncate text-sm text-ink-500">
                      {c.subject || 'No subject yet'}
                      {c.audience && ` · ${c.audience.name}`} · {statusLine(c)}
                    </p>
                  </div>
                </div>
                {canWrite && (
                  <div className="flex flex-wrap gap-1.5">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() =>
                        duplicate.mutate(c.id, {
                          ...onError,
                          onSuccess: ({ id }) => navigate(`/app/campaigns/${id}`),
                        })
                      }
                      aria-label={`Duplicate ${c.name}`}
                    >
                      Duplicate
                    </Button>
                    {(archived || isCampaignArchivable(c.status)) && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          action.mutate(
                            { id: c.id, action: archived ? 'unarchive' : 'archive' },
                            onError,
                          )
                        }
                        aria-label={`${archived ? 'Unarchive' : 'Archive'} ${c.name}`}
                      >
                        {archived ? 'Unarchive' : 'Archive'}
                      </Button>
                    )}
                    {isCampaignDeletable(c.status) && (
                      <ConfirmButton
                        size="sm"
                        variant="ghost"
                        confirmLabel="Confirm delete"
                        aria-label={`Delete ${c.name}`}
                        onConfirm={() => remove.mutate(c.id, onError)}
                      >
                        Delete
                      </ConfirmButton>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
      {creating && <NewCampaignDialog onClose={() => setCreating(false)} />}
    </div>
  );
}

function NewCampaignDialog({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const [source, setSource] = useState('blank');
  const [kind, setKind] = useState<'regular' | 'transactional' | 'rss'>('regular');
  const library = useTemplateLibrary();
  const templates = useDesigns('template');
  const designs = useDesigns('design');
  const create = useCreateCampaign();
  const navigate = useNavigate();
  const nameCheck = campaignNameSchema.safeParse(name);

  const options = [
    { value: 'blank', label: 'A blank email' },
    ...(templates.data ?? []).map((t) => ({
      value: `design:${t.id}`,
      label: `Your template: ${t.name}`,
    })),
    ...(designs.data ?? []).map((d) => ({
      value: `design:${d.id}`,
      label: `Your email: ${d.name}`,
    })),
    ...(library.data ?? []).map((t) => ({
      value: `library:${t.key}`,
      label: `Mailora template: ${t.name}`,
    })),
  ];

  const submit = () => {
    if (!nameCheck.success) return;
    const [type, ref] = source.split(':') as [string, string | undefined];
    const body: CampaignCreateInput = {
      name: nameCheck.data,
      kind,
      // The feed's schedule starts in the creator's own time zone (ADR-0029).
      ...(kind === 'rss' && { timeZone: localTimeZone() }),
      source:
        type === 'design'
          ? { type: 'design', id: ref! }
          : type === 'library'
            ? { type: 'library', key: ref! }
            : { type: 'blank' },
    };
    create.mutate(body, { onSuccess: ({ id }) => navigate(`/app/campaigns/${id}`) });
  };

  return (
    <Dialog
      title="New campaign"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!nameCheck.success} loading={create.isPending}>
            Create campaign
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
        <fieldset className="flex flex-col gap-2">
          <legend className="text-sm font-medium text-ink-800">Kind</legend>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="radio"
              name="kind"
              className="mt-1"
              checked={kind === 'regular'}
              onChange={() => setKind('regular')}
            />
            <span>
              Campaign
              <span className="block text-xs text-ink-500">
                One email to an audience, sent now or at a time you choose.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="radio"
              name="kind"
              className="mt-1"
              checked={kind === 'transactional'}
              onChange={() => setKind('transactional')}
            />
            <span>
              Transactional email
              <span className="block text-xs text-ink-500">
                A receipt, a reset link or a notice: your app sends it to one person at a time
                through the API.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="radio"
              name="kind"
              className="mt-1"
              checked={kind === 'rss'}
              onChange={() => setKind('rss')}
            />
            <span>
              RSS campaign
              <span className="block text-xs text-ink-500">
                Your blog’s or site’s new posts, sent to an audience daily or weekly.
              </span>
            </span>
          </label>
        </fieldset>
        <TextField
          label="Campaign name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          hint="For your team; recipients don't see it."
          error={name && !nameCheck.success ? nameCheck.error.issues[0]?.message : undefined}
          autoFocus
        />
        <SelectField
          label="Start from"
          value={source}
          onChange={(e) => setSource(e.target.value)}
          options={options}
        />
        <p className="text-xs text-ink-500">
          The campaign gets its own copy of the email: changing it never changes the original.
        </p>
        {create.isError && <Alert tone="danger">{create.error.message}</Alert>}
      </form>
    </Dialog>
  );
}
