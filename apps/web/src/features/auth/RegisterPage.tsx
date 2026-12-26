import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { PASSWORD_MIN_LENGTH, registerSchema } from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { TextField } from '../../components/ui/TextField';
import { apiErrorState, zodFieldErrors, type FieldErrors } from '../../lib/forms';
import { AuthLayout } from './AuthLayout';
import { useRegister } from './session';
import { usePlatformStatus } from '../admin/api';

export default function RegisterPage() {
  const navigate = useNavigate();
  const register = useRegister();
  const [fields, setFields] = useState<FieldErrors>({});
  const [message, setMessage] = useState<string | null>(null);
  const closed = usePlatformStatus().data?.signupsEnabled === false;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const parsed = registerSchema.safeParse({
      name: form.get('name'),
      email: form.get('email'),
      password: form.get('password'),
      organisationName: form.get('organisationName'),
    });
    if (!parsed.success) {
      setFields(zodFieldErrors(parsed.error));
      setMessage(null);
      return;
    }
    setFields({});
    setMessage(null);
    try {
      await register.mutateAsync(parsed.data);
      navigate('/app', { replace: true });
    } catch (err) {
      const state = apiErrorState(err);
      setFields(state.fields);
      setMessage(state.message);
    }
  }

  return (
    <AuthLayout
      title="Create your Mailora account"
      subtitle="Set up your account and your first workspace."
      footer={
        <>
          Already have an account?{' '}
          <Link to="/login" className="font-medium text-brand-700 hover:underline">
            Sign in
          </Link>
        </>
      }
    >
      <form noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        {closed && (
          <Alert tone="warning">
            New accounts cannot be created right now. If you were invited, use the link in your
            invitation email.
          </Alert>
        )}
        {message && <Alert tone="danger">{message}</Alert>}
        <TextField label="Your name" name="name" autoComplete="name" required error={fields.name} />
        <TextField
          label="Work email"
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
          autoComplete="new-password"
          required
          hint={`At least ${PASSWORD_MIN_LENGTH} characters. A short phrase works well.`}
          error={fields.password}
        />
        <TextField
          label="Organisation name"
          name="organisationName"
          autoComplete="organization"
          required
          hint="You can rename it or add more organisations later."
          error={fields.organisationName}
        />
        <Button type="submit" size="lg" loading={register.isPending} className="mt-2 w-full">
          Create account
        </Button>
      </form>
    </AuthLayout>
  );
}
