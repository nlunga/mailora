import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
  webhookEndpointInputSchema,
  type WebhookEndpointSecret,
  type WebhookEndpointSummary,
  type WebhookEvent,
} from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { ConfirmButton } from '../../components/ui/ConfirmButton';
import { Dialog } from '../../components/ui/Dialog';
import { PageHeader } from '../../components/ui/PageHeader';
import { Spinner } from '../../components/ui/Spinner';
import { TextField } from '../../components/ui/TextField';
import { apiErrorState, zodFieldErrors, type FieldErrors } from '../../lib/forms';
import { timeAgo } from '../../lib/time';
import { useCan } from '../auth/session';
import {
  useDeliveries,
  useDelivery,
  useResendDelivery,
  useUpdateWebhook,
  useWebhookAction,
  useWebhooks,
} from './api';
import { SecretOnce, WebhookEventsField } from './IntegrationsPage';

const STATUS_TONE = { succeeded: 'success', failed: 'danger', pending: 'warning' } as const;
const STATUS_LABEL = { succeeded: 'Sent', failed: 'Failed', pending: 'Waiting' } as const;

function EditForm({
  endpoint,
  canManage,
}: {
  endpoint: WebhookEndpointSummary;
  canManage: boolean;
}) {
  const save = useUpdateWebhook(endpoint.id);
  const [url, setUrl] = useState(endpoint.url);
  const [description, setDescription] = useState(endpoint.description ?? '');
  const [events, setEvents] = useState<WebhookEvent[]>(endpoint.events);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [message, setMessage] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setSaved(false);
    const input = { url, description, events };
    const parsed = webhookEndpointInputSchema.safeParse(input);
    if (!parsed.success) return setErrors(zodFieldErrors(parsed.error));
    setErrors({});
    setMessage(null);
    save.mutate(input, {
      onSuccess: () => setSaved(true),
      onError: (err) => {
        const s = apiErrorState(err);
        setErrors(s.fields);
        setMessage(s.message);
      },
    });
  };
  return (
    <Card>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <h2 className="font-semibold text-ink-900">Settings</h2>
        {message && <Alert tone="danger">{message}</Alert>}
        {saved && <Alert tone="success">Saved.</Alert>}
        <fieldset disabled={!canManage} className="flex flex-col gap-4">
          <TextField
            label="Address"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            error={errors.url}
          />
          <TextField
            label="Description (optional)"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            error={errors.description}
          />
          <WebhookEventsField value={events} onChange={setEvents} error={errors.events} />
        </fieldset>
        {canManage && (
          <div>
            <Button type="submit" loading={save.isPending}>
              Save
            </Button>
          </div>
        )}
      </form>
    </Card>
  );
}

function PayloadDialog({
  endpointId,
  deliveryId,
  onClose,
}: {
  endpointId: string;
  deliveryId: number;
  onClose: () => void;
}) {
  const detail = useDelivery(endpointId, deliveryId);
  return (
    <Dialog title="Delivery" size="lg" onClose={onClose}>
      {detail.isPending ? (
        <Spinner className="size-5" label="Loading delivery" />
      ) : detail.isError ? (
        <Alert tone="danger">You need permission to see contacts to view what was sent.</Alert>
      ) : (
        <div className="flex flex-col gap-3 text-sm">
          {detail.data.error && <Alert tone="warning">{detail.data.error}</Alert>}
          <pre className="max-h-96 overflow-auto rounded-md bg-ink-900 p-3 font-mono text-xs text-ink-50">
            {JSON.stringify(detail.data.payload, null, 2)}
          </pre>
        </div>
      )}
    </Dialog>
  );
}

function Deliveries({ endpointId, canManage }: { endpointId: string; canManage: boolean }) {
  const deliveries = useDeliveries(endpointId);
  const resend = useResendDelivery(endpointId);
  const [open, setOpen] = useState<number | null>(null);
  return (
    <Card className="p-0">
      <div className="border-b border-ink-100 px-5 py-4">
        <h2 className="font-semibold text-ink-900">Recent deliveries</h2>
        <p className="text-sm text-ink-500">Kept for 30 days.</p>
      </div>
      {deliveries.isPending ? (
        <div className="flex justify-center py-8 text-ink-500">
          <Spinner className="size-5" label="Loading deliveries" />
        </div>
      ) : deliveries.data && deliveries.data.items.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">Recent deliveries</caption>
            <thead className="bg-ink-50 text-left text-xs text-ink-500 uppercase">
              <tr>
                <th scope="col" className="px-5 py-2 font-medium">
                  When
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Event
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Status
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Attempts
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Reply
                </th>
                <th scope="col" className="px-3 py-2">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ink-100">
              {deliveries.data.items.map((d) => (
                <tr key={d.id}>
                  <td className="px-5 py-2 whitespace-nowrap text-ink-600">
                    {timeAgo(d.createdAt)}
                  </td>
                  <td className="px-3 py-2 font-mono text-xs text-ink-800">{d.eventType}</td>
                  <td className="px-3 py-2">
                    <Badge tone={STATUS_TONE[d.status]}>{STATUS_LABEL[d.status]}</Badge>
                    {d.status === 'pending' && d.nextAttemptAt && d.attempts > 0 && (
                      <span className="ml-2 text-xs text-ink-500">
                        retry {timeAgo(d.nextAttemptAt)}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-ink-600 tabular-nums">{d.attempts}</td>
                  <td className="px-3 py-2 text-xs text-ink-600">
                    {d.responseStatus ? `HTTP ${d.responseStatus}` : (d.error ?? '—')}
                  </td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">
                    <Button size="sm" variant="ghost" onClick={() => setOpen(d.id)}>
                      View
                    </Button>
                    {canManage && d.status !== 'pending' && (
                      <Button size="sm" variant="ghost" onClick={() => resend.mutate(d.id)}>
                        Resend
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="px-5 py-6 text-sm text-ink-500">
          Nothing sent yet. Use “Send test” to try it.
        </p>
      )}
      {open !== null && (
        <PayloadDialog endpointId={endpointId} deliveryId={open} onClose={() => setOpen(null)} />
      )}
    </Card>
  );
}

export default function WebhookPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const hooks = useWebhooks();
  const action = useWebhookAction(id);
  const canManage = useCan('integrations:manage');
  const [secret, setSecret] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const endpoint = hooks.data?.find((h) => h.id === id);

  if (hooks.isPending) {
    return (
      <div className="flex justify-center py-12 text-ink-500">
        <Spinner className="size-5" label="Loading webhook" />
      </div>
    );
  }
  if (!endpoint) {
    return (
      <PageHeader
        title="Webhook not found"
        description={<Link to="/app/settings/integrations">Back to integrations</Link>}
      />
    );
  }
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Webhook"
        description={
          <>
            <Link to="/app/settings/integrations" className="text-brand-700 hover:underline">
              Integrations
            </Link>{' '}
            · <span className="break-all">{endpoint.url}</span>
          </>
        }
        actions={
          canManage && (
            <>
              <Button
                variant="secondary"
                onClick={() =>
                  action.mutate('test', { onSuccess: () => setNote('A test event is on its way.') })
                }
                disabled={endpoint.status !== 'active'}
              >
                Send test
              </Button>
              <ConfirmButton
                confirmLabel="Make a new secret"
                onConfirm={() =>
                  action.mutate('rotate-secret', {
                    onSuccess: (r) => setSecret((r as WebhookEndpointSecret).secret),
                  })
                }
              >
                New secret
              </ConfirmButton>
              {endpoint.status === 'active' ? (
                <Button variant="ghost" onClick={() => action.mutate('disable')}>
                  Turn off
                </Button>
              ) : (
                <Button variant="secondary" onClick={() => action.mutate('enable')}>
                  Turn on
                </Button>
              )}
              <ConfirmButton
                confirmLabel="Delete webhook"
                onConfirm={() =>
                  action.mutate('delete', {
                    onSuccess: () => navigate('/app/settings/integrations'),
                  })
                }
              >
                Delete
              </ConfirmButton>
            </>
          )
        }
      />
      {endpoint.status === 'disabled' && (
        <Alert tone="danger">
          This webhook is off{endpoint.disabledReason ? `: ${endpoint.disabledReason}` : '.'} Turn
          it on when the address works again.
        </Alert>
      )}
      {note && <Alert tone="success">{note}</Alert>}
      <EditForm key={endpoint.id} endpoint={endpoint} canManage={canManage} />
      <Deliveries endpointId={endpoint.id} canManage={canManage} />
      {secret && (
        <SecretOnce label="signing secret" value={secret} onDone={() => setSecret(null)} />
      )}
    </div>
  );
}
