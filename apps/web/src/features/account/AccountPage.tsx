import { useState, type FormEvent } from 'react';
import {
  PASSWORD_MIN_LENGTH,
  changeEmailSchema,
  changePasswordSchema,
  updateProfileSchema,
} from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { PageHeader } from '../../components/ui/PageHeader';
import { TextField } from '../../components/ui/TextField';
import { apiErrorState, zodFieldErrors, type FieldErrors } from '../../lib/forms';
import { useSession } from '../auth/session';
import {
  useCancelEmailChange,
  useChangePassword,
  useRequestEmailChange,
  useUpdateProfile,
} from './api';
import { TwoFactorCard } from './TwoFactorCard';

/** Your own account: name, email address, password (slice 22a) and two-factor sign-in (22b). */
export default function AccountPage() {
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Your account"
        description="Your name, sign-in address, password and two-factor sign-in. They apply in every organisation you belong to."
      />
      <ProfileCard />
      <EmailCard />
      <PasswordCard />
      <TwoFactorCard />
    </div>
  );
}

function Section({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <Card className="p-5">
      <h2 className="text-base font-semibold text-ink-900">{title}</h2>
      <p className="mt-1 text-sm text-ink-500">{description}</p>
      <div className="mt-4">{children}</div>
    </Card>
  );
}

function ProfileCard() {
  const me = useSession();
  const update = useUpdateProfile();
  const [name, setName] = useState(me.user.name);
  const [fields, setFields] = useState<FieldErrors>({});
  const [message, setMessage] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setSaved(false);
    setMessage(null);
    const parsed = updateProfileSchema.safeParse({ name });
    if (!parsed.success) return setFields(zodFieldErrors(parsed.error));
    setFields({});
    try {
      await update.mutateAsync(parsed.data);
      setSaved(true);
    } catch (err) {
      const state = apiErrorState(err);
      setFields(state.fields);
      setMessage(state.message);
    }
  }

  return (
    <Section title="Name" description="Shown to your teammates and on test emails you send.">
      <form noValidate onSubmit={onSubmit} className="flex flex-col gap-3 sm:max-w-md">
        {message && <Alert tone="danger">{message}</Alert>}
        {saved && <Alert tone="success">Your name is saved.</Alert>}
        <TextField
          label="Your name"
          name="name"
          autoComplete="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={fields.name}
        />
        <div>
          <Button type="submit" loading={update.isPending} disabled={name.trim() === me.user.name}>
            Save name
          </Button>
        </div>
      </form>
    </Section>
  );
}

function EmailCard() {
  const me = useSession();
  const request = useRequestEmailChange();
  const cancel = useCancelEmailChange();
  const [fields, setFields] = useState<FieldErrors>({});
  const [message, setMessage] = useState<string | null>(null);
  const pending = me.user.pendingEmail;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    setMessage(null);
    const parsed = changeEmailSchema.safeParse({
      email: form.get('email'),
      currentPassword: form.get('currentPassword'),
    });
    if (!parsed.success) return setFields(zodFieldErrors(parsed.error));
    if (parsed.data.email === me.user.email) {
      return setFields({ email: 'This is already your email address.' });
    }
    setFields({});
    try {
      await request.mutateAsync(parsed.data);
      formElement.reset();
    } catch (err) {
      const state = apiErrorState(err);
      setFields(state.fields);
      setMessage(state.message);
    }
  }

  return (
    <Section
      title="Email address"
      description="You sign in with this address, and account emails go to it."
    >
      <p className="text-sm text-ink-700">
        Current address: <strong className="break-all">{me.user.email}</strong>
      </p>
      {pending && (
        <Alert tone="info" className="mt-3">
          <p>
            Waiting for you to confirm <strong className="break-all">{pending}</strong>: open the
            link we sent there within 24 hours. Until then, keep signing in with your current
            address. If nothing arrives, check the address for typos; an address that already has a
            Mailora account gets a notice instead of a link.
          </p>
          <Button
            variant="secondary"
            size="sm"
            className="mt-2"
            loading={cancel.isPending}
            onClick={() => cancel.mutate()}
          >
            Cancel change
          </Button>
          {cancel.isError && (
            <p role="alert" className="mt-2 text-danger-700">
              {cancel.error.message}
            </p>
          )}
        </Alert>
      )}
      <form noValidate onSubmit={onSubmit} className="mt-4 flex flex-col gap-3 sm:max-w-md">
        {message && <Alert tone="danger">{message}</Alert>}
        <TextField
          label="New email address"
          name="email"
          type="email"
          autoComplete="email"
          error={fields.email}
        />
        <TextField
          label="Current password"
          name="currentPassword"
          type="password"
          autoComplete="current-password"
          error={fields.currentPassword}
        />
        <div>
          <Button type="submit" loading={request.isPending}>
            Send confirmation link
          </Button>
        </div>
      </form>
    </Section>
  );
}

function PasswordCard() {
  const change = useChangePassword();
  const [fields, setFields] = useState<FieldErrors>({});
  const [message, setMessage] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    setMessage(null);
    setDone(false);
    const parsed = changePasswordSchema.safeParse({
      currentPassword: form.get('currentPassword'),
      newPassword: form.get('newPassword'),
    });
    const errors = parsed.success ? {} : zodFieldErrors(parsed.error);
    if (form.get('confirmPassword') !== form.get('newPassword')) {
      errors.confirmPassword = 'The passwords do not match';
    }
    if (!parsed.success || errors.confirmPassword) return setFields(errors);
    setFields({});
    try {
      await change.mutateAsync(parsed.data);
      setDone(true);
      formElement.reset();
    } catch (err) {
      const state = apiErrorState(err);
      setFields(state.fields);
      setMessage(state.message);
    }
  }

  return (
    <Section
      title="Password"
      description="Changing it signs you out everywhere else. You stay signed in here."
    >
      <form noValidate onSubmit={onSubmit} className="flex flex-col gap-3 sm:max-w-md">
        {message && <Alert tone="danger">{message}</Alert>}
        {done && (
          <Alert tone="success">
            Your password is changed, and your other sessions are signed out.
          </Alert>
        )}
        <TextField
          label="Current password"
          name="currentPassword"
          type="password"
          autoComplete="current-password"
          error={fields.currentPassword}
        />
        <TextField
          label="New password"
          name="newPassword"
          type="password"
          autoComplete="new-password"
          hint={`At least ${PASSWORD_MIN_LENGTH} characters.`}
          error={fields.newPassword}
        />
        <TextField
          label="Confirm new password"
          name="confirmPassword"
          type="password"
          autoComplete="new-password"
          error={fields.confirmPassword}
        />
        <div>
          <Button type="submit" loading={change.isPending}>
            Change password
          </Button>
        </div>
      </form>
    </Section>
  );
}
