import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { contactCreateSchema, type SubscriptionStatus } from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Checkbox } from '../../components/ui/Checkbox';
import { PageHeader } from '../../components/ui/PageHeader';
import { SelectField } from '../../components/ui/SelectField';
import { TextField } from '../../components/ui/TextField';
import { ApiError } from '../../lib/api';
import { apiErrorState, zodFieldErrors, type FieldErrors } from '../../lib/forms';
import { useAudiences, useCreateContact, useCustomFields, useTags } from './api';
import { AttributeInputs, fromDraft, type AttributeDraft } from './AttributeInputs';

export default function NewContactPage() {
  const navigate = useNavigate();
  const audiences = useAudiences();
  const tags = useTags();
  const fields = useCustomFields();
  const create = useCreateContact();
  const [email, setEmail] = useState('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [attributes, setAttributes] = useState<AttributeDraft>({});
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [subs, setSubs] = useState<Record<string, SubscriptionStatus | ''>>({});
  const [consent, setConsent] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [message, setMessage] = useState<string | null>(null);
  const [duplicateEmail, setDuplicateEmail] = useState<string | null>(null);

  const subscriptions = Object.entries(subs)
    .filter(
      (e): e is [string, 'subscribed' | 'pending'] => e[1] === 'subscribed' || e[1] === 'pending',
    )
    .map(([audienceId, status]) => ({ audienceId, status }));
  const needsConsent = subscriptions.some((s) => s.status === 'subscribed');

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    setDuplicateEmail(null);
    const parsed = contactCreateSchema.safeParse({
      email,
      firstName,
      lastName,
      attributes: fromDraft(fields.data ?? [], attributes),
      tagIds,
      subscriptions,
      consentAttested: consent,
    });
    if (!parsed.success) {
      setErrors(zodFieldErrors(parsed.error));
      return;
    }
    if (needsConsent && !consent) {
      setErrors({ consentAttested: 'Confirm you have permission to email this person' });
      return;
    }
    setErrors({});
    create.mutate(parsed.data, {
      onSuccess: ({ id }) => navigate(`/app/contacts/${id}`, { replace: true }),
      onError: (err) => {
        const state = apiErrorState(err);
        setErrors(state.fields);
        setMessage(state.message);
        if (err instanceof ApiError && err.code === 'CONTACT_EXISTS') setDuplicateEmail(email);
      },
    });
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Add contact"
        description="Add one person by hand. To add many at once, import a CSV file from Contacts."
      />
      <Card className="p-5 sm:p-6">
        <form noValidate onSubmit={onSubmit} className="flex flex-col gap-6">
          {message && <Alert tone="danger">{message}</Alert>}
          <fieldset className="grid gap-4 sm:grid-cols-2">
            <legend className="mb-3 text-base font-semibold text-ink-900">Details</legend>
            <TextField
              label="Email"
              type="email"
              autoComplete="off"
              required
              value={email}
              error={errors.email}
              onChange={(e) => setEmail(e.target.value)}
              className="sm:col-span-2"
            />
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
          </fieldset>
          {duplicateEmail && (
            <Alert tone="warning">
              This email is already a contact.{' '}
              <Link
                to={`/app/contacts?search=${encodeURIComponent(duplicateEmail)}`}
                className="font-medium underline"
              >
                Find it in your contacts
              </Link>
            </Alert>
          )}

          {(fields.data?.length ?? 0) > 0 && (
            <fieldset>
              <legend className="mb-3 text-base font-semibold text-ink-900">Custom fields</legend>
              <AttributeInputs
                fields={fields.data ?? []}
                draft={attributes}
                onChange={setAttributes}
                errors={errors}
              />
            </fieldset>
          )}

          {(tags.data?.length ?? 0) > 0 && (
            <fieldset>
              <legend className="mb-3 text-base font-semibold text-ink-900">Tags</legend>
              <div className="flex flex-wrap gap-x-6 gap-y-2">
                {tags.data!.map((t) => (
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
            </fieldset>
          )}

          <fieldset>
            <legend className="mb-1 text-base font-semibold text-ink-900">Audiences</legend>
            <p className="mb-3 text-sm text-ink-500">
              Choose <strong>Pending</strong> if this person still needs to confirm their
              subscription.
            </p>
            {audiences.data?.length === 0 && (
              <p className="text-sm text-ink-500">
                No audiences yet.{' '}
                <Link to="/app/audiences" className="font-medium text-brand-700 hover:underline">
                  Create one
                </Link>{' '}
                to organise who receives which emails.
              </p>
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              {audiences.data?.map((a) => (
                <SelectField
                  key={a.id}
                  label={a.name}
                  value={subs[a.id] ?? ''}
                  onChange={(e) =>
                    setSubs((prev) => ({
                      ...prev,
                      [a.id]: e.target.value as SubscriptionStatus | '',
                    }))
                  }
                  options={[
                    { value: '', label: 'Not a member' },
                    { value: 'subscribed', label: 'Subscribed' },
                    { value: 'pending', label: 'Pending confirmation' },
                  ]}
                />
              ))}
            </div>
            {needsConsent && (
              <Checkbox
                className="mt-4"
                label="I confirm this person gave permission to receive email from us."
                checked={consent}
                error={errors.consentAttested}
                onChange={(e) => setConsent(e.target.checked)}
              />
            )}
          </fieldset>

          <div className="flex flex-col-reverse gap-3 border-t border-ink-100 pt-5 sm:flex-row sm:justify-end">
            <Link
              to="/app/contacts"
              className="inline-flex h-10 items-center justify-center rounded-md px-4 text-sm font-medium text-ink-700 hover:bg-ink-100"
            >
              Cancel
            </Link>
            <Button type="submit" loading={create.isPending}>
              Add contact
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
