import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import {
  API_KEY_SCOPES,
  API_KEY_SCOPE_LABELS,
  WEBHOOK_EVENTS,
  WEBHOOK_EVENT_LABELS,
  apiKeyCreateSchema,
  webhookEndpointInputSchema,
  type ApiKeyScope,
  type WebhookEvent,
} from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Checkbox } from '../../components/ui/Checkbox';
import { ConfirmButton } from '../../components/ui/ConfirmButton';
import { CopyButton } from '../../components/ui/CopyButton';
import { Dialog } from '../../components/ui/Dialog';
import { PageHeader } from '../../components/ui/PageHeader';
import { SelectField } from '../../components/ui/SelectField';
import { Spinner } from '../../components/ui/Spinner';
import { TextField } from '../../components/ui/TextField';
import { apiErrorState, zodFieldErrors, type FieldErrors } from '../../lib/forms';
import { timeAgo } from '../../lib/time';
import { useCan } from '../auth/session';
import {
  useApiKeys,
  useApiLogs,
  useCreateApiKey,
  useCreateWebhook,
  useRevokeApiKey,
  useWebhooks,
} from './api';

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

/** A secret shown once: copy it now, it is never shown again. */
export function SecretOnce({
  label,
  value,
  onDone,
}: {
  label: string;
  value: string;
  onDone: () => void;
}) {
  return (
    <Dialog
      title={`Copy your ${label}`}
      onClose={onDone}
      footer={<Button onClick={onDone}>I have copied it</Button>}
    >
      <div className="flex flex-col gap-3">
        <Alert tone="warning">
          This is the only time Mailora shows it. Store it somewhere safe, such as your server’s
          environment settings. If you lose it, create a new one.
        </Alert>
        <div className="flex items-center gap-2">
          <code className="min-w-0 flex-1 rounded-md border border-ink-200 bg-ink-50 px-3 py-2 font-mono text-sm break-all text-ink-900">
            {value}
          </code>
          <CopyButton value={value} label={label} />
        </div>
      </div>
    </Dialog>
  );
}

function NewKeyDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (key: string) => void;
}) {
  const create = useCreateApiKey();
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<ApiKeyScope[]>(['contacts:read']);
  const [expires, setExpires] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [message, setMessage] = useState<string | null>(null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const input = { name, scopes, expiresInDays: expires ? Number(expires) : null };
    const parsed = apiKeyCreateSchema.safeParse(input);
    if (!parsed.success) return setErrors(zodFieldErrors(parsed.error));
    setErrors({});
    create.mutate(input, {
      onSuccess: (k) => onCreated(k.key),
      onError: (err) => {
        const s = apiErrorState(err);
        setErrors(s.fields);
        setMessage(s.message);
      },
    });
  };

  return (
    <Dialog
      title="New API key"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="new-key" loading={create.isPending}>
            Create key
          </Button>
        </>
      }
    >
      <form id="new-key" onSubmit={submit} className="flex flex-col gap-4" noValidate>
        {message && <Alert tone="danger">{message}</Alert>}
        <TextField
          label="Name"
          hint="Where it is used, such as “Online shop”."
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={errors.name}
          autoFocus
        />
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium text-ink-800">What it may do</legend>
          {API_KEY_SCOPES.map((s) => (
            <Checkbox
              key={s}
              label={API_KEY_SCOPE_LABELS[s]}
              checked={scopes.includes(s)}
              onChange={(e) =>
                setScopes(e.target.checked ? [...scopes, s] : scopes.filter((x) => x !== s))
              }
            />
          ))}
          {errors.scopes && <p className="text-sm text-danger-700">{errors.scopes}</p>}
        </fieldset>
        <SelectField
          label="Expires"
          value={expires}
          onChange={(e) => setExpires(e.target.value)}
          options={[
            { value: '', label: 'Never' },
            { value: '30', label: 'In 30 days' },
            { value: '90', label: 'In 90 days' },
            { value: '365', label: 'In a year' },
          ]}
        />
      </form>
    </Dialog>
  );
}

function ApiKeysCard({ canManage }: { canManage: boolean }) {
  const keys = useApiKeys();
  const revoke = useRevokeApiKey();
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  // Read once per render of the list, not per row (render must stay pure).
  const [now] = useState(() => Date.now());
  return (
    <Card className="p-0">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink-100 px-5 py-4">
        <div>
          <h2 className="font-semibold text-ink-900">API keys</h2>
          <p className="text-sm text-ink-500">
            Let your own systems use the{' '}
            <a
              className="text-brand-700 underline"
              href="/api/v1/openapi.json"
              target="_blank"
              rel="noreferrer"
            >
              Mailora API
            </a>
            . Keys act for the organisation and keep working when people leave.
          </p>
        </div>
        {canManage && <Button onClick={() => setCreating(true)}>New API key</Button>}
      </div>
      {keys.isPending ? (
        <div className="flex justify-center py-8 text-ink-500">
          <Spinner className="size-5" label="Loading API keys" />
        </div>
      ) : keys.data && keys.data.length > 0 ? (
        <ul className="divide-y divide-ink-100">
          {keys.data.map((k) => {
            const expired = k.expiresAt !== null && Date.parse(k.expiresAt) <= now;
            return (
              <li key={k.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-ink-900">{k.name}</span>
                    <code className="font-mono text-xs text-ink-500">mlr_{k.prefix}_…</code>
                    {k.revokedAt ? (
                      <Badge tone="danger">Revoked</Badge>
                    ) : expired ? (
                      <Badge tone="warning">Expired</Badge>
                    ) : null}
                  </div>
                  <p className="text-xs text-ink-500">
                    {k.scopes.join(', ')} · created {dateFormat.format(new Date(k.createdAt))}
                    {k.createdByName ? ` by ${k.createdByName}` : ''} ·{' '}
                    {k.lastUsedAt ? `last used ${timeAgo(k.lastUsedAt)}` : 'never used'}
                    {k.expiresAt && !k.revokedAt
                      ? ` · ${expired ? 'expired' : 'expires'} ${dateFormat.format(new Date(k.expiresAt))}`
                      : ''}
                  </p>
                </div>
                {canManage && !k.revokedAt && (
                  <ConfirmButton
                    size="sm"
                    confirmLabel="Revoke now"
                    onConfirm={() => revoke.mutate(k.id)}
                  >
                    Revoke<span className="sr-only"> {k.name}</span>
                  </ConfirmButton>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="px-5 py-6 text-sm text-ink-500">No API keys yet.</p>
      )}
      {creating && (
        <NewKeyDialog
          onClose={() => setCreating(false)}
          onCreated={(key) => {
            setCreating(false);
            setSecret(key);
          }}
        />
      )}
      {secret && <SecretOnce label="API key" value={secret} onDone={() => setSecret(null)} />}
    </Card>
  );
}

export function WebhookEventsField({
  value,
  onChange,
  error,
}: {
  value: WebhookEvent[];
  onChange: (v: WebhookEvent[]) => void;
  error?: string;
}) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-medium text-ink-800">Events to send</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {WEBHOOK_EVENTS.map((ev) => (
          <Checkbox
            key={ev}
            label={
              <>
                {WEBHOOK_EVENT_LABELS[ev]} <code className="text-xs text-ink-500">{ev}</code>
              </>
            }
            checked={value.includes(ev)}
            onChange={(e) =>
              onChange(e.target.checked ? [...value, ev] : value.filter((x) => x !== ev))
            }
          />
        ))}
      </div>
      {error && <p className="text-sm text-danger-700">{error}</p>}
    </fieldset>
  );
}

function NewWebhookDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (secret: string) => void;
}) {
  const create = useCreateWebhook();
  const [url, setUrl] = useState('');
  const [description, setDescription] = useState('');
  const [events, setEvents] = useState<WebhookEvent[]>(['contact.created', 'contact.subscribed']);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [message, setMessage] = useState<string | null>(null);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const input = { url, description, events };
    const parsed = webhookEndpointInputSchema.safeParse(input);
    if (!parsed.success) return setErrors(zodFieldErrors(parsed.error));
    setErrors({});
    create.mutate(input, {
      onSuccess: (r) => onCreated(r.secret),
      onError: (err) => {
        const s = apiErrorState(err);
        setErrors(s.fields);
        setMessage(s.message);
      },
    });
  };
  return (
    <Dialog
      title="New webhook"
      size="lg"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="new-webhook" loading={create.isPending}>
            Add webhook
          </Button>
        </>
      }
    >
      <form id="new-webhook" onSubmit={submit} className="flex flex-col gap-4" noValidate>
        {message && <Alert tone="danger">{message}</Alert>}
        <TextField
          label="Address"
          hint="An https:// address on the public internet. Mailora sends a signed POST for each event."
          inputMode="url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          error={errors.url}
          autoFocus
        />
        <TextField
          label="Description (optional)"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          error={errors.description}
        />
        <WebhookEventsField value={events} onChange={setEvents} error={errors.events} />
      </form>
    </Dialog>
  );
}

function WebhooksCard({ canManage }: { canManage: boolean }) {
  const hooks = useWebhooks();
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  return (
    <Card className="p-0">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink-100 px-5 py-4">
        <div>
          <h2 className="font-semibold text-ink-900">Webhooks</h2>
          <p className="text-sm text-ink-500">
            Tell your other tools when something happens in Mailora. Failed deliveries are retried
            for about a day.
          </p>
        </div>
        {canManage && <Button onClick={() => setCreating(true)}>New webhook</Button>}
      </div>
      {hooks.isPending ? (
        <div className="flex justify-center py-8 text-ink-500">
          <Spinner className="size-5" label="Loading webhooks" />
        </div>
      ) : hooks.data && hooks.data.length > 0 ? (
        <ul className="divide-y divide-ink-100">
          {hooks.data.map((h) => (
            <li key={h.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    to={`/app/settings/integrations/webhooks/${h.id}`}
                    className="truncate font-medium text-brand-700 hover:underline"
                  >
                    {h.url}
                  </Link>
                  {h.status === 'disabled' && <Badge tone="danger">Off</Badge>}
                </div>
                <p className="text-xs text-ink-500">
                  {h.description ? `${h.description} · ` : ''}
                  {h.events.length} event{h.events.length === 1 ? '' : 's'} · last 24 hours:{' '}
                  {h.recent.capped
                    ? 'more than 10,000 deliveries'
                    : `${h.recent.succeeded} sent, ${h.recent.failed} failed${
                        h.recent.pending > 0 ? `, ${h.recent.pending} waiting` : ''
                      }`}
                </p>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-5 py-6 text-sm text-ink-500">No webhooks yet.</p>
      )}
      {creating && (
        <NewWebhookDialog
          onClose={() => setCreating(false)}
          onCreated={(s) => {
            setCreating(false);
            setSecret(s);
          }}
        />
      )}
      {secret && (
        <SecretOnce label="signing secret" value={secret} onDone={() => setSecret(null)} />
      )}
    </Card>
  );
}

function RequestLogCard() {
  const [errorsOnly, setErrorsOnly] = useState(false);
  const logs = useApiLogs(errorsOnly);
  return (
    <Card className="p-0">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink-100 px-5 py-4">
        <div>
          <h2 className="font-semibold text-ink-900">API requests</h2>
          <p className="text-sm text-ink-500">The last 30 days. Request contents are never kept.</p>
        </div>
        <Checkbox
          label="Errors only"
          checked={errorsOnly}
          onChange={(e) => setErrorsOnly(e.target.checked)}
        />
      </div>
      {logs.isPending ? (
        <div className="flex justify-center py-8 text-ink-500">
          <Spinner className="size-5" label="Loading API requests" />
        </div>
      ) : logs.data && logs.data.items.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">Recent API requests</caption>
            <thead className="bg-ink-50 text-left text-xs text-ink-500 uppercase">
              <tr>
                <th scope="col" className="px-5 py-2 font-medium">
                  When
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Key
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Request
                </th>
                <th scope="col" className="px-3 py-2 font-medium">
                  Result
                </th>
                <th scope="col" className="px-3 py-2 text-right font-medium">
                  Time
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ink-100">
              {logs.data.items.map((l) => (
                <tr key={l.id}>
                  <td className="px-5 py-2 whitespace-nowrap text-ink-600">
                    {timeAgo(l.occurredAt)}
                  </td>
                  <td className="px-3 py-2 text-ink-700">{l.keyName ?? '—'}</td>
                  <td className="px-3 py-2 font-mono text-xs text-ink-800">
                    {l.method} {l.route}
                  </td>
                  <td className="px-3 py-2">
                    <Badge
                      tone={l.status < 400 ? 'success' : l.status < 500 ? 'warning' : 'danger'}
                    >
                      {l.status}
                    </Badge>{' '}
                    {l.errorCode && <span className="text-xs text-ink-500">{l.errorCode}</span>}
                  </td>
                  <td className="px-3 py-2 text-right text-ink-600 tabular-nums">
                    {l.durationMs} ms
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="px-5 py-6 text-sm text-ink-500">No requests yet.</p>
      )}
    </Card>
  );
}

export default function IntegrationsPage() {
  const canRead = useCan('integrations:read');
  const canManage = useCan('integrations:manage');
  if (!canRead) {
    return (
      <PageHeader
        title="Integrations"
        description="Ask an administrator for access to API keys and webhooks."
      />
    );
  }
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Integrations"
        description="Connect your shop, CRM or other tools with API keys and webhooks."
      />
      <ApiKeysCard canManage={canManage} />
      <WebhooksCard canManage={canManage} />
      <RequestLogCard />
    </div>
  );
}
