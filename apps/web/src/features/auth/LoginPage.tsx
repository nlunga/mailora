import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { loginSchema } from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { TextField } from '../../components/ui/TextField';
import { apiErrorState, zodFieldErrors, type FieldErrors } from '../../lib/forms';
import { AuthLayout } from './AuthLayout';
import { safeNextPath } from './guards';
import { useLogin, useMfaSignIn } from './session';
import { ApiError } from '../../lib/api';

export default function LoginPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const login = useLogin();
  const mfa = useMfaSignIn();
  const [fields, setFields] = useState<FieldErrors>({});
  const [message, setMessage] = useState<string | null>(null);
  // The password was right and two-factor sign-in is on: ask for the code.
  const [needsCode, setNeedsCode] = useState(false);
  // Kept when going back from the code step, so only the password is typed again.
  const [email, setEmail] = useState('');

  async function onCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = String(new FormData(event.currentTarget).get('code') ?? '').trim();
    if (!code) return setFields({ code: 'Enter the code' });
    setFields({});
    setMessage(null);
    try {
      await mfa.mutateAsync({ code });
      navigate(safeNextPath(params.get('next')), { replace: true });
    } catch (err) {
      const state = apiErrorState(err);
      if (err instanceof ApiError && err.code === 'MFA_CHALLENGE_INVALID') {
        // Timed out (10 minutes) or used: back to the password.
        setNeedsCode(false);
      }
      setFields(state.fields);
      setMessage(state.message);
    }
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const parsed = loginSchema.safeParse({
      email: form.get('email'),
      password: form.get('password'),
    });
    if (!parsed.success) {
      setFields(zodFieldErrors(parsed.error));
      setMessage(null);
      return;
    }
    setFields({});
    setMessage(null);
    try {
      const result = await login.mutateAsync(parsed.data);
      if ('status' in result) {
        setEmail(parsed.data.email);
        setNeedsCode(true);
        return;
      }
      navigate(safeNextPath(params.get('next')), { replace: true });
    } catch (err) {
      const state = apiErrorState(err);
      setFields(state.fields);
      setMessage(state.message);
    }
  }

  if (needsCode) {
    return (
      <AuthLayout
        title="Two-factor sign-in"
        subtitle="Enter the 6-digit code from your authenticator app."
      >
        <form key="code" noValidate onSubmit={onCode} className="flex flex-col gap-4">
          {message && <Alert tone="danger">{message}</Alert>}
          <TextField
            label="Authentication code"
            name="code"
            autoComplete="one-time-code"
            autoFocus
            hint="Lost your phone? Enter one of your recovery codes instead."
            error={fields.code}
          />
          <Button type="submit" size="lg" loading={mfa.isPending} className="mt-2 w-full">
            Verify
          </Button>
          <button
            type="button"
            onClick={() => {
              setNeedsCode(false);
              setFields({});
              setMessage(null);
            }}
            className="self-center text-sm font-medium text-brand-700 hover:underline"
          >
            Start over
          </button>
        </form>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title="Sign in to Mailora"
      subtitle="Welcome back. Enter your details to continue."
      footer={
        <>
          New to Mailora?{' '}
          <Link to="/register" className="font-medium text-brand-700 hover:underline">
            Create an account
          </Link>
        </>
      }
    >
      <form key="password" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        {message && <Alert tone="danger">{message}</Alert>}
        <TextField
          defaultValue={email}
          label="Email"
          name="email"
          type="email"
          autoComplete="email"
          required
          error={fields.email}
        />
        <TextField
          label="Password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          error={fields.password}
        />
        <Link
          to="/forgot-password"
          className="-mt-1 self-end text-sm font-medium text-brand-700 hover:underline"
        >
          Forgot password?
        </Link>
        <Button type="submit" size="lg" loading={login.isPending} className="mt-2 w-full">
          Sign in
        </Button>
      </form>
    </AuthLayout>
  );
}
