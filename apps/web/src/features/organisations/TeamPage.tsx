import { useQuery } from '@tanstack/react-query';
import { ROLE_LABELS, type MemberSummary } from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { PageHeader } from '../../components/ui/PageHeader';
import { Spinner } from '../../components/ui/Spinner';
import { api } from '../../lib/api';
import { useSession } from '../auth/session';

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

export default function TeamPage() {
  const me = useSession();
  const organisationId = me.activeOrganisation?.id;
  const members = useQuery({
    queryKey: ['organisation', organisationId, 'members'],
    queryFn: () =>
      api<{ members: MemberSummary[] }>('/api/organisation/members').then((r) => r.members),
    enabled: Boolean(organisationId),
  });

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Team"
        description={
          me.activeOrganisation ? `People with access to ${me.activeOrganisation.name}.` : undefined
        }
      />

      {members.isPending && organisationId && (
        <div className="flex justify-center py-12 text-ink-500">
          <Spinner className="size-5" label="Loading team members" />
        </div>
      )}

      {members.isError && (
        <Alert tone="danger">
          <div className="flex items-center justify-between gap-4">
            <span>{members.error.message}</span>
            <Button size="sm" variant="secondary" onClick={() => void members.refetch()}>
              Retry
            </Button>
          </div>
        </Alert>
      )}

      {members.data && (
        <Card className="overflow-hidden">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Team members</caption>
            <thead className="border-b border-ink-200 bg-ink-50 text-xs font-medium tracking-wide text-ink-500 uppercase">
              <tr>
                <th scope="col" className="px-5 py-3">
                  Name
                </th>
                <th scope="col" className="px-5 py-3">
                  Role
                </th>
                <th scope="col" className="hidden px-5 py-3 sm:table-cell">
                  Joined
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ink-100">
              {members.data.map((m) => (
                <tr key={m.userId}>
                  <td className="px-5 py-3.5">
                    <p className="font-medium text-ink-900">
                      {m.name}
                      {m.userId === me.user.id && (
                        <span className="ml-1.5 text-ink-400">(you)</span>
                      )}
                    </p>
                    <p className="text-ink-500">{m.email}</p>
                  </td>
                  <td className="px-5 py-3.5">
                    <Badge tone={m.role === 'owner' ? 'brand' : 'neutral'}>
                      {ROLE_LABELS[m.role]}
                    </Badge>
                  </td>
                  <td className="hidden px-5 py-3.5 text-ink-600 sm:table-cell">
                    {dateFormat.format(new Date(m.joinedAt))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {members.data.length === 1 && (
            <p className="border-t border-ink-100 bg-ink-50/60 px-5 py-3 text-sm text-ink-500">
              You're the only member so far. Team invitations are coming in the next release.
            </p>
          )}
        </Card>
      )}
    </div>
  );
}
