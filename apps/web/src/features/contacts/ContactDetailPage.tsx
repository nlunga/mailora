import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
  CONSENT_SOURCE_LABELS,
  contactUpdateSchema,
  type AudienceSummary,
  type ContactDetail,
  type ContactEventSummary,
  type CustomFieldSummary,
  type TagSummary,
} from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Checkbox } from '../../components/ui/Checkbox';
import { ConfirmButton } from '../../components/ui/ConfirmButton';
import { FullPageLoading } from '../../components/ui/FullPageState';
import { PageHeader } from '../../components/ui/PageHeader';
import { SelectField } from '../../components/ui/SelectField';
import { TextField } from '../../components/ui/TextField';
import { ApiError } from '../../lib/api';
import { apiErrorState, zodFieldErrors, type FieldErrors } from '../../lib/forms';
import { useCan } from '../auth/session';
import {
  useAudiences,
  useContact,
  useCustomFields,
  useDeleteContact,
  useOlderContactEvents,
  useRemoveSubscription,
  useSetContactTags,
  useSetSubscription,
  useSuppression,
  useTags,
  useUpdateContact,
} from './api';
import { AttributeInputs, fromDraft, toDraft } from './AttributeInputs';
import { StateBadge, contactName } from './StateBadge';

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export default function ContactDetailPage() {
  const { id = '' } = useParams();
  const contact = useContact(id);
  const fields = useCustomFields();
  const canWrite = useCan('contacts:write');

  if (contact.isPending || fields.isPending) return <FullPageLoading />;
  if (contact.isError) {
    const missing = contact.error instanceof ApiError && contact.error.status === 404;
    return (
      <div className="flex flex-col gap-4">
        <PageHeader title={missing ? 'Contact not found' : 'Could not load contact'} />
        <p className="text-sm text-ink-600">
          {missing ? 'It may have been deleted.' : contact.error.message}{' '}
          <Link to="/app/contacts" className="font-medium text-brand-700 hover:underline">
            Back to contacts
          </Link>
        </p>
      </div>
    );
  }
  const c = contact.data;
  const name = contactName(c);
  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link to="/app/contacts" className="text-sm font-medium text-brand-700 hover:underline">
          ← Contacts
        </Link>
      </div>
      <PageHeader
        title={name || c.email}
        description={
          <span className="flex flex-wrap items-center gap-2">
            {name && <span>{c.email}</span>}
            {c.emailStatus !== 'active' && <StateBadge state={c.emailStatus} />}
          </span>
        }
      />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="flex flex-col gap-6">
          <DetailsCard
            key={c.updatedAt}
            contact={c}
            fields={fields.data ?? []}
            canWrite={canWrite}
          />
          <SubscriptionsCard contact={c} canWrite={canWrite} />
          <HistoryCard contactId={c.id} events={c.events} next={c.eventsNext ?? null} />
        </div>
        <div className="flex flex-col gap-6">
          <TagsCard key={c.tags.map((t) => t.id).join()} contact={c} canWrite={canWrite} />
          {canWrite && <DangerCard contact={c} />}
        </div>
      </div>
    </div>
  );
}

function DetailsCard({
  contact,
  fields,
  canWrite,
}: {
  contact: ContactDetail;
  fields: CustomFieldSummary[];
  canWrite: boolean;
}) {
  const update = useUpdateContact(contact.id);
  const [email, setEmail] = useState(contact.email);
  const [firstName, setFirstName] = useState(contact.firstName ?? '');
  const [lastName, setLastName] = useState(contact.lastName ?? '');
  const [draft, setDraft] = useState(() => toDraft(fields, contact.attributes));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [message, setMessage] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSaved(false);
    setMessage(null);
    const parsed = contactUpdateSchema.safeParse({
      email,
      firstName,
      lastName,
      attributes: fromDraft(fields, draft),
    });
    if (!parsed.success) {
      setErrors(zodFieldErrors(parsed.error));
      return;
    }
    setErrors({});
    update.mutate(parsed.data, {
      onSuccess: () => setSaved(true),
      onError: (err) => {
        const state = apiErrorState(err);
        setErrors(state.fields);
        setMessage(state.message);
      },
    });
  }

  return (
    <Card className="p-5 sm:p-6">
      <h2 className="mb-4 text-base font-semibold text-ink-900">Details</h2>
      <form noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        {message && <Alert tone="danger">{message}</Alert>}
        {saved && <Alert tone="success">Changes saved.</Alert>}
        <fieldset disabled={!canWrite} className="flex flex-col gap-4">
          <TextField
            label="Email"
            type="email"
            value={email}
            error={errors.email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField
              label="First name"
              value={firstName}
              error={errors.firstName}
              onChange={(e) => setFirstName(e.target.value)}
            />
            <TextField
              label="Last name"
              value={lastName}
              error={errors.lastName}
              onChange={(e) => setLastName(e.target.value)}
            />
          </div>
          <AttributeInputs fields={fields} draft={draft} onChange={setDraft} errors={errors} />
        </fieldset>
        {canWrite && (
          <div className="flex justify-end">
            <Button type="submit" loading={update.isPending}>
              Save changes
            </Button>
          </div>
        )}
      </form>
    </Card>
  );
}

function SubscriptionsCard({ contact, canWrite }: { contact: ContactDetail; canWrite: boolean }) {
  const audiences = useAudiences();
  const setSubscription = useSetSubscription(contact.id);
  const remove = useRemoveSubscription(contact.id);
  const memberOf = new Set(contact.subscriptions.map((s) => s.audienceId));
  const available = (audiences.data ?? []).filter((a) => !memberOf.has(a.id));
  const error = setSubscription.error ?? remove.error;

  return (
    <Card className="p-5 sm:p-6">
      <h2 className="mb-1 text-base font-semibold text-ink-900">Audiences</h2>
      {contact.emailStatus !== 'active' && (
        <p className="mb-3 text-sm text-ink-600">
          This address is {contact.emailStatus}, so it receives no email from any audience.
        </p>
      )}
      {contact.emailStatus === 'active' && contact.softBounces > 0 && (
        <p className="mb-3 text-sm text-ink-600">
          The last{' '}
          {contact.softBounces === 1
            ? 'email'
            : `${contact.softBounces >= 100 ? '100 or more' : contact.softBounces} emails`}{' '}
          to this address bounced temporarily (a full mailbox, for example).
        </p>
      )}
      {error && (
        <Alert tone="danger" className="my-3">
          {error.message}
        </Alert>
      )}
      {contact.subscriptions.length === 0 ? (
        <p className="py-2 text-sm text-ink-500">Not in any audience.</p>
      ) : (
        <ul className="divide-y divide-ink-100">
          {contact.subscriptions.map((s) => (
            <li
              key={s.audienceId}
              className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 font-medium text-ink-900">
                  {s.audienceName} <StateBadge state={s.state} />
                </p>
                <p className="text-xs text-ink-500">
                  {CONSENT_SOURCE_LABELS[s.source]} · changed{' '}
                  {dateTime.format(new Date(s.statusChangedAt))}
                </p>
              </div>
              {canWrite && (
                <div className="flex shrink-0 flex-wrap gap-2">
                  {s.status === 'subscribed' && (
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={
                        setSubscription.isPending &&
                        setSubscription.variables.audienceId === s.audienceId
                      }
                      onClick={() =>
                        setSubscription.mutate({ audienceId: s.audienceId, status: 'unsubscribed' })
                      }
                    >
                      Unsubscribe
                    </Button>
                  )}
                  {s.status === 'unsubscribed' && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() =>
                        setSubscription.mutate({ audienceId: s.audienceId, status: 'pending' })
                      }
                    >
                      Ask to re-confirm
                    </Button>
                  )}
                  {/* An unsubscribe is kept so they are never emailed from this audience again. */}
                  {!s.unsubscribedAt && (
                    <ConfirmButton
                      size="sm"
                      confirmLabel="Confirm remove"
                      onConfirm={() => remove.mutate(s.audienceId)}
                    >
                      Remove
                    </ConfirmButton>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {canWrite && available.length > 0 && (
        <AddToAudience contactId={contact.id} audiences={available} />
      )}
    </Card>
  );
}

function AddToAudience({
  contactId,
  audiences,
}: {
  contactId: string;
  audiences: AudienceSummary[];
}) {
  const setSubscription = useSetSubscription(contactId);
  const [audienceId, setAudienceId] = useState('');
  const [status, setStatus] = useState<'subscribed' | 'pending'>('pending');
  const [consent, setConsent] = useState(false);
  return (
    <form
      className="mt-4 flex flex-col gap-3 border-t border-ink-100 pt-4"
      onSubmit={(e) => {
        e.preventDefault();
        setSubscription.mutate(
          { audienceId, status, consentAttested: consent },
          {
            onSuccess: () => {
              setAudienceId('');
              setConsent(false);
            },
          },
        );
      }}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <SelectField
          label="Add to audience"
          value={audienceId}
          onChange={(e) => setAudienceId(e.target.value)}
          options={[
            { value: '', label: 'Choose an audience' },
            ...audiences.map((a) => ({ value: a.id, label: a.name })),
          ]}
          className="sm:flex-1"
        />
        <SelectField
          label="As"
          value={status}
          onChange={(e) => setStatus(e.target.value as 'subscribed' | 'pending')}
          options={[
            { value: 'pending', label: 'Pending confirmation' },
            { value: 'subscribed', label: 'Subscribed' },
          ]}
          className="sm:w-52"
        />
        <Button
          type="submit"
          variant="secondary"
          disabled={!audienceId || (status === 'subscribed' && !consent)}
          loading={setSubscription.isPending}
        >
          Add
        </Button>
      </div>
      {status === 'subscribed' && (
        <Checkbox
          label="I confirm this person gave permission to receive email from us."
          checked={consent}
          onChange={(e) => setConsent(e.target.checked)}
        />
      )}
    </form>
  );
}

function TagsCard({ contact, canWrite }: { contact: ContactDetail; canWrite: boolean }) {
  const tags = useTags();
  const setTags = useSetContactTags(contact.id);
  const [selected, setSelected] = useState(() => new Set(contact.tags.map((t) => t.id)));
  const dirty =
    selected.size !== contact.tags.length || contact.tags.some((t) => !selected.has(t.id));
  const all: TagSummary[] = tags.data ?? [];

  return (
    <Card className="p-5">
      <h2 className="mb-3 text-base font-semibold text-ink-900">Tags</h2>
      {!canWrite || all.length === 0 ? (
        contact.tags.length === 0 ? (
          <p className="text-sm text-ink-500">
            No tags.{' '}
            {canWrite && (
              <Link
                to="/app/contacts/settings"
                className="font-medium text-brand-700 hover:underline"
              >
                Create tags
              </Link>
            )}
          </p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {contact.tags.map((t) => (
              <Badge key={t.id}>{t.name}</Badge>
            ))}
          </div>
        )
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-2">
            {all.map((t) => (
              <Checkbox
                key={t.id}
                label={t.name}
                checked={selected.has(t.id)}
                onChange={() =>
                  setSelected((prev) => {
                    const next = new Set(prev);
                    if (next.has(t.id)) next.delete(t.id);
                    else next.add(t.id);
                    return next;
                  })
                }
              />
            ))}
          </div>
          {setTags.isError && <Alert tone="danger">{setTags.error.message}</Alert>}
          <Button
            size="sm"
            variant="secondary"
            disabled={!dirty}
            loading={setTags.isPending}
            onClick={() => setTags.mutate([...selected])}
          >
            Save tags
          </Button>
        </div>
      )}
    </Card>
  );
}

function DangerCard({ contact }: { contact: ContactDetail }) {
  const navigate = useNavigate();
  const suppression = useSuppression(contact.id);
  const remove = useDeleteContact();
  const suppressed = contact.emailStatus === 'suppressed';
  return (
    <Card className="flex flex-col gap-4 p-5">
      <div>
        <h2 className="text-base font-semibold text-ink-900">
          {suppressed ? 'Suppressed' : 'Suppress'}
        </h2>
        <p className="mt-1 text-sm text-ink-500">
          {suppressed
            ? 'No email is sent to this address from any audience.'
            : 'Stop all email to this address, in every audience, without deleting the contact.'}
        </p>
        {suppression.isError && (
          <Alert tone="danger" className="mt-2">
            {suppression.error.message}
          </Alert>
        )}
        <div className="mt-3">
          {suppressed ? (
            <Button
              size="sm"
              variant="secondary"
              loading={suppression.isPending}
              onClick={() => suppression.mutate({ suppress: false })}
            >
              Remove suppression
            </Button>
          ) : (
            <ConfirmButton
              size="sm"
              variant="secondary"
              confirmLabel="Confirm suppress"
              loading={suppression.isPending}
              onConfirm={() => suppression.mutate({ suppress: true })}
            >
              Suppress address
            </ConfirmButton>
          )}
        </div>
      </div>
      <div className="border-t border-ink-100 pt-4">
        <h2 className="text-base font-semibold text-ink-900">Delete contact</h2>
        <p className="mt-1 text-sm text-ink-500">
          Removes the contact, their subscriptions and history. This cannot be undone.
        </p>
        {remove.isError && (
          <Alert tone="danger" className="mt-2">
            {remove.error.message}
          </Alert>
        )}
        <ConfirmButton
          size="sm"
          variant="secondary"
          className="mt-3"
          confirmLabel="Delete permanently"
          loading={remove.isPending}
          onConfirm={() =>
            remove.mutate(contact.id, {
              onSuccess: () => navigate('/app/contacts', { replace: true }),
            })
          }
        >
          Delete contact
        </ConfirmButton>
      </div>
    </Card>
  );
}

const EVENT_TEXT: Record<ContactEventSummary['kind'], (e: ContactEventSummary) => string> = {
  created: () => 'Contact created',
  updated: (e) => `Updated ${listOf(e.metadata.fields).join(', ') || 'details'}`,
  subscribed: (e) => `Subscribed to ${e.audienceName ?? 'a deleted audience'}`,
  pending: (e) => `Added to ${e.audienceName ?? 'a deleted audience'} as pending`,
  unsubscribed: (e) => `Unsubscribed from ${e.audienceName ?? 'a deleted audience'}`,
  removed_from_audience: (e) => `Removed from ${e.audienceName ?? 'a deleted audience'}`,
  suppressed: () => 'Address suppressed',
  unsuppressed: () => 'Suppression removed',
  // Marked by the soft-bounce limit, which records the count (ADR-0030, AUD-521).
  bounced: (e) =>
    typeof e.metadata.softBounces === 'number'
      ? `Marked bounced after ${e.metadata.softBounces} temporary bounces in a row`
      : 'Email bounced',
  tags_changed: (e) => {
    const added = listOf(e.metadata.added);
    const removed = listOf(e.metadata.removed);
    return [
      added.length ? `Tagged ${added.join(', ')}` : '',
      removed.length ? `Untagged ${removed.join(', ')}` : '',
    ]
      .filter(Boolean)
      .join('; ');
  },
};

function listOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

const FIELD_LABELS: Record<string, string> = {
  email: 'email',
  firstName: 'first name',
  lastName: 'last name',
  attributes: 'custom fields',
};

function HistoryCard({
  contactId,
  events,
  next,
}: {
  contactId: string;
  events: ContactEventSummary[];
  next: number | null;
}) {
  const [wanted, setWanted] = useState(false);
  const older = useOlderContactEvents(contactId, next, wanted);
  const all = [...events, ...(older.data?.pages.flatMap((p) => p.events) ?? [])];
  const more = wanted ? older.isPending || older.hasNextPage : next !== null;
  return (
    <Card className="p-5 sm:p-6">
      <h2 className="mb-4 text-base font-semibold text-ink-900">History</h2>
      <ol className="flex flex-col gap-4">
        {all.map((e) => {
          const text = EVENT_TEXT[e.kind]({
            ...e,
            metadata: {
              ...e.metadata,
              fields: listOf(e.metadata.fields).map((f) => FIELD_LABELS[f] ?? f),
            },
          });
          const consent = e.metadata.consent === 'attested_by_team_member';
          return (
            <li key={e.id} className="flex gap-3">
              <span
                className="mt-1.5 size-2 shrink-0 rounded-full bg-brand-400"
                aria-hidden="true"
              />
              <div className="min-w-0 text-sm">
                <p className="text-ink-900">{text}</p>
                <p className="text-xs text-ink-500">
                  {dateTime.format(new Date(e.createdAt))} ·{' '}
                  {e.source === 'manual' && e.actorName
                    ? `by ${e.actorName}`
                    : `${CONSENT_SOURCE_LABELS[e.source]}${e.actorName ? ` by ${e.actorName}` : ''}`}
                  {consent ? ' · consent confirmed by team member' : ''}
                  {typeof e.metadata.reason === 'string' ? ` · “${e.metadata.reason}”` : ''}
                </p>
              </div>
            </li>
          );
        })}
      </ol>
      {older.isError && (
        <Alert tone="danger" className="mt-4">
          {older.error.message}
        </Alert>
      )}
      {more && (
        <Button
          variant="secondary"
          size="sm"
          className="mt-4"
          loading={older.isFetching}
          onClick={() => (wanted ? void older.fetchNextPage() : setWanted(true))}
        >
          Show earlier history
        </Button>
      )}
    </Card>
  );
}
