import { Link } from 'react-router';
import { ROLE_LABELS } from '@mailora/shared';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import { PageHeader } from '../../components/ui/PageHeader';
import { useSession } from '../auth/session';

export default function OverviewPage() {
  const me = useSession();
  const org = me.activeOrganisation;
  const firstName = me.user.name.split(' ')[0];

  if (!org) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title={`Welcome, ${firstName}`} />
        <Card className="p-8 text-center">
          <h2 className="text-base font-semibold text-ink-900">You are not in an organisation</h2>
          <p className="mx-auto mt-1 max-w-sm text-sm text-ink-500">
            Create an organisation to start managing audiences and campaigns, or ask a colleague to
            invite you.
          </p>
          <Link
            to="/app/organisations/new"
            className="mt-5 inline-flex h-10 items-center rounded-md bg-brand-600 px-4 text-sm font-medium text-white shadow-xs hover:bg-brand-700"
          >
            Create organisation
          </Link>
        </Card>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={`Welcome, ${firstName}`} description={`You're working in ${org.name}.`} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Card className="p-5">
          <p className="text-sm text-ink-500">Organisation</p>
          <p className="mt-1 truncate text-lg font-semibold text-ink-900">{org.name}</p>
          <p className="mt-0.5 font-mono text-xs text-ink-400">{org.slug}</p>
        </Card>
        <Card className="p-5">
          <p className="text-sm text-ink-500">Your role</p>
          <div className="mt-1.5">
            <Badge tone="brand">{ROLE_LABELS[org.role]}</Badge>
          </div>
          <p className="mt-2 text-xs text-ink-500">
            {org.permissions.length} permissions in this organisation
          </p>
        </Card>
      </div>
    </div>
  );
}
