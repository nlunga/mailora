import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { renameOrganisationSchema } from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Checkbox } from '../../components/ui/Checkbox';
import { PageHeader } from '../../components/ui/PageHeader';
import { TextField } from '../../components/ui/TextField';
import { apiErrorState, zodFieldErrors, type FieldErrors } from '../../lib/forms';
import { useOrganisationSecurity, useRenameOrganisation } from '../account/api';
import { useCan, useSession } from '../auth/session';

/** The active organisation's settings: its name (slice 22a, AUD-362). */
export default function OrganisationSettingsPage() {
  const me = useSession();
  const active = me.activeOrganisation;
  if (!active) {
    return <PageHeader title="Organisation" description="Join or create an organisation first." />;
  }
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Organisation" description={`Settings for ${active.name}.`} />
      {/* Keyed by organisation, so switching starts from that organisation's name. */}
      <NameCard key={active.id} organisationId={active.id} name={active.name} />
      <SecurityCard
        key={`${active.id}-security`}
        organisationId={active.id}
        required={active.requireMfa}
        ownMfa={me.user.mfaEnabled}
      />
    </div>
  );
}

function NameCard({ organisationId, name: current }: { organisationId: string; name: string }) {
  const canUpdate = useCan('organisation:update');
  const rename = useRenameOrganisation();
  const [name, setName] = useState(current);
  const [fields, setFields] = useState<FieldErrors>({});
  const [message, setMessage] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setSaved(false);
    setMessage(null);
    const parsed = renameOrganisationSchema.safeParse({ organisationId, name });
    if (!parsed.success) return setFields(zodFieldErrors(parsed.error));
    setFields({});
    try {
      await rename.mutateAsync(parsed.data);
      setSaved(true);
    } catch (err) {
      const state = apiErrorState(err);
      setFields(state.fields);
      setMessage(state.message);
    }
  }

  return (
    <Card className="p-5">
      <h2 className="text-base font-semibold text-ink-900">Name</h2>
      <p className="mt-1 text-sm text-ink-500">
        Shown to your team and in invitation and billing emails. Contacts see it too: on your hosted
        forms and their confirmation emails, on the unsubscribe page, and wherever an email uses the
        organisation name merge field, from the next email sent.
      </p>
      {canUpdate ? (
        <form noValidate onSubmit={onSubmit} className="mt-4 flex flex-col gap-3 sm:max-w-md">
          {message && <Alert tone="danger">{message}</Alert>}
          {saved && <Alert tone="success">The organisation is renamed.</Alert>}
          <TextField
            label="Organisation name"
            name="name"
            autoComplete="organization"
            value={name}
            onChange={(e) => setName(e.target.value)}
            error={fields.name}
          />
          <div>
            <Button type="submit" loading={rename.isPending} disabled={name.trim() === current}>
              Rename organisation
            </Button>
          </div>
        </form>
      ) : (
        <p className="mt-4 text-sm text-ink-700">
          <strong>{current}</strong>. Only owners and administrators can rename it.
        </p>
      )}
    </Card>
  );
}

/** Two-factor sign-in for every member (AUD-400). */
function SecurityCard({
  organisationId,
  required,
  ownMfa,
}: {
  organisationId: string;
  required: boolean;
  ownMfa: boolean;
}) {
  const canUpdate = useCan('organisation:update');
  const security = useOrganisationSecurity();
  const [message, setMessage] = useState<string | null>(null);
  // Turning it on needs it on your own account first; turning it off never does.
  const locked = !canUpdate || security.isPending || (!required && !ownMfa);

  return (
    <Card className="p-5">
      <h2 className="text-base font-semibold text-ink-900">Two-factor sign-in</h2>
      <p className="mt-1 text-sm text-ink-500">
        When required, everyone in this organisation must turn on two-factor sign-in before they can
        open it. Members without it see a message asking them to set it up.
      </p>
      <Checkbox
        className="mt-4"
        label="Require two-factor sign-in for everyone"
        checked={required}
        disabled={locked}
        onChange={(e) => {
          setMessage(null);
          security.mutate(
            { organisationId, requireMfa: e.target.checked },
            { onError: (err) => setMessage(apiErrorState(err).message) },
          );
        }}
      />
      {canUpdate && !required && !ownMfa && (
        <p className="mt-2 text-sm text-ink-600">
          Turn on two-factor sign-in for{' '}
          <Link to="/app/settings/account" className="text-brand-700 underline">
            your own account
          </Link>{' '}
          first.
        </p>
      )}
      {message && (
        <Alert tone="danger" className="mt-3">
          {message}
        </Alert>
      )}
    </Card>
  );
}
