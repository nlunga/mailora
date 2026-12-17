import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  ROLE_LABELS,
  acceptInvitationNewAccountSchema,
  type InvitationPreview,
  type MeResponse,
} from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Spinner } from '../../components/ui/Spinner';
import { TextField } from '../../components/ui/TextField';
import { api } from '../../lib/api';
import { apiErrorState, zodFieldErrors, type FieldErrors } from '../../lib/forms';
import { useUrlToken } from '../../lib/use-url-token';
import { AuthLayout } from '../auth/AuthLayout';
import { useLogout, useMe, useSetSession } from '../auth/session';

/** Accept an invitation: signed in (matching email), sign in first, or create an account. */
/**
 * The invitation token survives a sign-in or sign-out detour in this tab's
 * sessionStorage, never in a URL (history, logs, Referer).
 */
const PENDING_INVITE_KEY = 'mailora.pendingInvitation';

function usePendingInvitationToken(): string | null {
  const fromUrl = useUrlToken();
  const [token] = useState(() => {
    if (fromUrl) {
      sessionStorage.setItem(PENDING_INVITE_KEY, fromUrl);
      return fromUrl;
    }
    return sessionStorage.getItem(PENDING_INVITE_KEY);
  });
  return token;
}

const forgetPendingInvitation = () => sessionStorage.removeItem(PENDING_INVITE_KEY);

export default function InvitePage() {
  const token = usePendingInvitationToken();
  const me = useMe();
  const preview = useQuery({
    queryKey: ['invitation-preview', token],
    queryFn: () =>
      api<InvitationPreview>('/api/invitations/preview', { method: 'POST', body: { token } }),
    enabled: Boolean(token),
    retry: false,
    staleTime: Infinity,
  });

  // A dead invitation should not resurface on the next visit to /invite.
  useEffect(() => {
    if (preview.isError) forgetPendingInvitation();
  }, [preview.isError]);

  if (!token) {
    return (
      <AuthLayout title="Invitation link incomplete">
        <Alert tone="danger">Open the link from your invitation email again.</Alert>
      </AuthLayout>
    );
  }
  if (preview.isPending || me.isPending) {
    return (
      <AuthLayout title="Loading invitation">
        <p className="flex items-center gap-2 text-sm text-ink-600">
          <Spinner label="Loading" /> Checking your invitation…
        </p>
      </AuthLayout>
    );
  }
  if (preview.isError) {
    return (
      <AuthLayout
        title="Invitation unavailable"
        footer={
          <Link
            to={me.data ? '/app' : '/login'}
            className="font-medium text-brand-700 hover:underline"
          >
            {me.data ? 'Go to Mailora' : 'Sign in'}
          </Link>
        }
      >
        <Alert tone="danger">{preview.error.message}</Alert>
      </AuthLayout>
    );
  }

  const invitation = preview.data;
  const subtitle = (
    <>
      {invitation.inviterName ?? 'A colleague'} invited <strong>{invitation.email}</strong> to join{' '}
      <strong>{invitation.organisationName}</strong> as {ROLE_LABELS[invitation.role]}.
    </>
  );
  const title = `Join ${invitation.organisationName}`;

  if (me.data) {
    return (
      <AuthLayout title={title} subtitle={subtitle}>
        {me.data.user.email === invitation.email ? (
          <AcceptSignedIn token={token} />
        ) : (
          <WrongAccount signedInAs={me.data.user.email} />
        )}
      </AuthLayout>
    );
  }

  if (invitation.accountExists) {
    const next = encodeURIComponent('/invite');
    return (
      <AuthLayout title={title} subtitle={subtitle}>
        <div className="flex flex-col gap-4">
          <p className="text-sm text-ink-600">
            You already have a Mailora account. Sign in as {invitation.email} to accept.
          </p>
          <Link
            to={`/login?next=${next}`}
            className="inline-flex h-11 items-center justify-center rounded-md bg-brand-600 px-5 font-medium text-white hover:bg-brand-700"
          >
            Sign in to accept
          </Link>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title={title} subtitle={subtitle}>
      <CreateAccountAndAccept token={token} email={invitation.email} />
    </AuthLayout>
  );
}

function AcceptSignedIn({ token }: { token: string }) {
  const setSession = useSetSession();
  const navigate = useNavigate();
  const accept = useMutation({
    mutationFn: () =>
      api<MeResponse>('/api/invitations/accept', { method: 'POST', body: { token } }),
    onSuccess: async (me) => {
      forgetPendingInvitation();
      await setSession(me);
      navigate('/app', { replace: true });
    },
  });
  return (
    <div className="flex flex-col gap-4">
      {accept.isError && <Alert tone="danger">{accept.error.message}</Alert>}
      <Button
        size="lg"
        className="w-full"
        loading={accept.isPending}
        onClick={() => accept.mutate()}
      >
        Accept invitation
      </Button>
    </div>
  );
}

function WrongAccount({ signedInAs }: { signedInAs: string }) {
  const logout = useLogout('/invite');
  return (
    <div className="flex flex-col gap-4">
      <Alert tone="warning">
        You're signed in as <strong>{signedInAs}</strong>. Sign out and continue with the invited
        address to accept.
      </Alert>
      <Button
        variant="secondary"
        size="lg"
        className="w-full"
        loading={logout.isPending}
        onClick={() => logout.mutate()}
      >
        Sign out and continue
      </Button>
    </div>
  );
}

function CreateAccountAndAccept({ token, email }: { token: string; email: string }) {
  const setSession = useSetSession();
  const navigate = useNavigate();
  const [fields, setFields] = useState<FieldErrors>({});
  const [message, setMessage] = useState<string | null>(null);
  const accept = useMutation({
    mutationFn: (input: { token: string; name: string; password: string }) =>
      api<MeResponse>('/api/invitations/accept-new', { method: 'POST', body: input }),
  });

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const parsed = acceptInvitationNewAccountSchema.safeParse({
      token,
      name: form.get('name'),
      password: form.get('password'),
    });
    if (!parsed.success) {
      setFields(zodFieldErrors(parsed.error));
      return;
    }
    setFields({});
    setMessage(null);
    try {
      const me = await accept.mutateAsync(parsed.data);
      forgetPendingInvitation();
      await setSession(me);
      navigate('/app', { replace: true });
    } catch (err) {
      const state = apiErrorState(err);
      setFields(state.fields);
      setMessage(state.message);
    }
  }

  return (
    <form noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
      {message && <Alert tone="danger">{message}</Alert>}
      <TextField label="Email" name="email" type="email" value={email} readOnly disabled />
      <TextField label="Your name" name="name" autoComplete="name" required error={fields.name} />
      <TextField
        label="Password"
        name="password"
        type="password"
        autoComplete="new-password"
        hint="At least 12 characters."
        required
        error={fields.password}
      />
      <Button type="submit" size="lg" loading={accept.isPending} className="mt-2 w-full">
        Create account and join
      </Button>
    </form>
  );
}
