import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { loginSchema } from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { TextField } from '../../components/ui/TextField';
import { apiErrorState, zodFieldErrors, type FieldErrors } from '../../lib/forms';
import { AuthLayout } from './AuthLayout';
import { safeNextPath } from './guards';
import { useLogin } from './session';

export default function LoginPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const login = useLogin();
  const [fields, setFields] = useState<FieldErrors>({});
  const [message, setMessage] = useState<string | null>(null);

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
      await login.mutateAsync(parsed.data);
      navigate(safeNextPath(params.get('next')), { replace: true });
    } catch (err) {
      const state = apiErrorState(err);
      setFields(state.fields);
      setMessage(state.message);
    }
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
      <form noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        {message && <Alert tone="danger">{message}</Alert>}
        <TextField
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
