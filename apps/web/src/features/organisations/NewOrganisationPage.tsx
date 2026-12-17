import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { createOrganisationSchema } from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { PageHeader } from '../../components/ui/PageHeader';
import { TextField } from '../../components/ui/TextField';
import { apiErrorState, zodFieldErrors, type FieldErrors } from '../../lib/forms';
import { useCreateOrganisation } from '../auth/session';

export default function NewOrganisationPage() {
  const navigate = useNavigate();
  const create = useCreateOrganisation();
  const [fields, setFields] = useState<FieldErrors>({});
  const [message, setMessage] = useState<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = createOrganisationSchema.safeParse({
      name: new FormData(event.currentTarget).get('name'),
    });
    if (!parsed.success) {
      setFields(zodFieldErrors(parsed.error));
      return;
    }
    setFields({});
    setMessage(null);
    try {
      await create.mutateAsync(parsed.data.name);
      navigate('/app', { replace: true });
    } catch (err) {
      const state = apiErrorState(err);
      setFields(state.fields);
      setMessage(state.message);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="New organisation"
        description="Each organisation has its own contacts, campaigns, team and settings."
      />
      <Card className="max-w-lg p-6">
        <form noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
          {message && <Alert tone="danger">{message}</Alert>}
          <TextField
            label="Organisation name"
            name="name"
            autoComplete="organization"
            required
            autoFocus
            error={fields.name}
          />
          <div className="flex gap-2">
            <Button type="submit" loading={create.isPending}>
              Create organisation
            </Button>
            <Link
              to="/app"
              className="inline-flex h-10 items-center rounded-md px-4 text-sm font-medium text-ink-700 hover:bg-ink-100"
            >
              Cancel
            </Link>
          </div>
        </form>
      </Card>
    </div>
  );
}
