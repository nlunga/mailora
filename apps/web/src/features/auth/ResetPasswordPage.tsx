import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { passwordResetConfirmSchema } from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { TextField } from '../../components/ui/TextField';
import { apiErrorState, zodFieldErrors, type FieldErrors } from '../../lib/forms';
import { useUrlToken } from '../../lib/use-url-token';
import { AuthLayout } from './AuthLayout';
import { useConfirmPasswordReset } from './session';

export default function ResetPasswordPage() {
  const token = useUrlToken();
  const confirm = useConfirmPasswordReset();
  const [fields, setFields] = useState<FieldErrors>({});
  const [message, setMessage] = useState<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const password = form.get('password');
    if (password !== form.get('confirm')) {
      setFields({ confirm: 'The passwords do not match' });
      return;
    }
    const parsed = passwordResetConfirmSchema.safeParse({ token, password });
    if (!parsed.success) {
      const errors = zodFieldErrors(parsed.error);
      setFields(errors);
      setMessage(errors.token ?? null);
      return;
    }
    setFields({});
    setMessage(null);
    try {
      await confirm.mutateAsync(parsed.data);
    } catch (err) {
      const state = apiErrorState(err);
      setFields(state.fields);
      setMessage(state.message);
    }
  }

  const requestNew = (
    <Link to="/forgot-password" className="font-medium text-brand-700 hover:underline">
      Request a new link
    </Link>
  );

  if (confirm.isSuccess) {
    return (
      <AuthLayout title="Password changed">
        <div className="flex flex-col gap-4">
          <Alert tone="success">
            Your password has been changed and you've been signed out on every device.
          </Alert>
          <Link
            to="/login"
            className="inline-flex h-11 items-center justify-center rounded-md bg-brand-600 px-5 font-medium text-white hover:bg-brand-700"
          >
            Sign in
          </Link>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title="Choose a new password" footer={requestNew}>
      {!token ? (
        <Alert tone="danger">
          This reset link is incomplete. Open the link from your email again.
        </Alert>
      ) : (
        <form noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
          {message && <Alert tone="danger">{message}</Alert>}
          <TextField
            label="New password"
            name="password"
            type="password"
            autoComplete="new-password"
            hint="At least 12 characters."
            required
            error={fields.password}
          />
          <TextField
            label="Confirm new password"
            name="confirm"
            type="password"
            autoComplete="new-password"
            required
            error={fields.confirm}
          />
          <Button type="submit" size="lg" loading={confirm.isPending} className="mt-2 w-full">
            Change password
          </Button>
        </form>
      )}
    </AuthLayout>
  );
}
