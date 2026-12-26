import { useState } from 'react';
import { Link } from 'react-router';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { PageHeader } from '../../components/ui/PageHeader';
import { SelectField } from '../../components/ui/SelectField';
import { Spinner } from '../../components/ui/Spinner';
import { TextField } from '../../components/ui/TextField';
import { useDebounced } from '../../lib/use-debounced';
import { AdminError } from './AdminLayout';
import { useOrganisations } from './api';
import { formatDate, number } from './shared';

export default function OrganisationsPage() {
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const debounced = useDebounced(search.trim(), 300);
  const list = useOrganisations(debounced, status);
  const rows = list.data?.pages.flatMap((p) => p.data) ?? [];

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Organisations" description="Every customer workspace." />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <TextField
          label="Search"
          placeholder="Name, slug or a member's exact email"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="sm:w-80"
        />
        <SelectField
          label="Status"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          options={[
            { value: '', label: 'Any' },
            { value: 'active', label: 'Active' },
            { value: 'suspended', label: 'Suspended' },
          ]}
          className="sm:w-40"
        />
      </div>
      {list.isError && <AdminError error={list.error} />}
      {list.isPending && <Spinner label="Loading" />}
      {list.data && rows.length === 0 && (
        <p className="text-sm text-ink-500">No organisations match.</p>
      )}
      {rows.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-ink-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-ink-200 bg-ink-50 text-xs text-ink-500">
              <tr>
                <th className="px-3 py-2 font-medium">Organisation</th>
                <th className="px-3 py-2 font-medium">Plan</th>
                <th className="px-3 py-2 text-right font-medium">Members</th>
                <th className="px-3 py-2 text-right font-medium">Emails this month</th>
                <th className="px-3 py-2 font-medium">Created</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ink-100">
              {rows.map((o) => (
                <tr key={o.id}>
                  <td className="px-3 py-2">
                    <Link
                      to={`/admin/organisations/${o.id}`}
                      className="font-medium text-brand-700 hover:underline"
                    >
                      {o.name}
                    </Link>{' '}
                    {o.status === 'suspended' && <Badge tone="danger">suspended</Badge>}
                    <p className="text-xs text-ink-500">{o.slug}</p>
                  </td>
                  <td className="px-3 py-2">
                    {o.planKey}
                    {o.subscriptionStatus && o.subscriptionStatus !== 'active' && (
                      <span className="text-ink-500">
                        {' '}
                        ({o.subscriptionStatus.replace('_', ' ')})
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{number(o.members)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{number(o.emailsThisMonth)}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{formatDate(o.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {list.hasNextPage && (
        <Button
          variant="secondary"
          className="self-start"
          loading={list.isFetchingNextPage}
          onClick={() => void list.fetchNextPage()}
        >
          Load more
        </Button>
      )}
    </div>
  );
}
