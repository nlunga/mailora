import { useSearchParams, Link } from 'react-router';
import { ADMIN_ACTION_LABELS } from '@mailora/shared';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Checkbox } from '../../components/ui/Checkbox';
import { PageHeader } from '../../components/ui/PageHeader';
import { Spinner } from '../../components/ui/Spinner';
import { AdminError } from './AdminLayout';
import { useAudit } from './api';
import { formatDate } from './shared';

function summary(metadata: Record<string, unknown>): string {
  const parts: string[] = [];
  if (typeof metadata.reason === 'string') parts.push(`“${metadata.reason}”`);
  if (typeof metadata.from === 'string' && typeof metadata.to === 'string') {
    parts.push(`${metadata.from} → ${metadata.to}`);
  }
  if (typeof metadata.domain === 'string') parts.push(metadata.domain);
  return parts.join(' · ');
}

export default function AuditPage() {
  const [params, setParams] = useSearchParams();
  const organisationId = params.get('organisationId') ?? undefined;
  const platformOnly = params.get('platformOnly') === 'true';
  const audit = useAudit(organisationId, platformOnly);
  const rows = audit.data?.pages.flatMap((p) => p.data) ?? [];

  const setFilter = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Audit log"
        description="Every recorded action across Mailora, newest first. Administrator actions are marked."
      />
      <div className="flex flex-wrap items-center gap-4">
        <Checkbox
          label="Administrator actions only"
          checked={platformOnly}
          onChange={(e) => setFilter('platformOnly', e.target.checked ? 'true' : null)}
        />
        {organisationId && (
          <span className="text-sm text-ink-600">
            One organisation only ·{' '}
            <button
              type="button"
              className="text-brand-700 hover:underline"
              onClick={() => setFilter('organisationId', null)}
            >
              show all
            </button>
          </span>
        )}
      </div>
      {audit.isError && <AdminError error={audit.error} />}
      {audit.isPending && <Spinner label="Loading" />}
      {audit.data && rows.length === 0 && <p className="text-sm text-ink-500">Nothing recorded.</p>}
      {rows.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-ink-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-ink-200 bg-ink-50 text-xs text-ink-500">
              <tr>
                <th className="px-3 py-2 font-medium">When</th>
                <th className="px-3 py-2 font-medium">Who</th>
                <th className="px-3 py-2 font-medium">What</th>
                <th className="px-3 py-2 font-medium">Organisation</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ink-100">
              {rows.map((e) => (
                <tr key={e.id}>
                  <td className="px-3 py-2 whitespace-nowrap">{formatDate(e.createdAt)}</td>
                  <td className="px-3 py-2">
                    {e.actorEmail ?? <span className="text-ink-500">system</span>}
                  </td>
                  <td className="px-3 py-2">
                    {e.isPlatformAction && <Badge tone="brand">admin</Badge>}{' '}
                    {ADMIN_ACTION_LABELS[e.action] ?? <code className="text-xs">{e.action}</code>}
                    {summary(e.metadata) && (
                      <p className="text-xs text-ink-500">{summary(e.metadata)}</p>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    {e.organisationId ? (
                      <Link
                        to={`/admin/organisations/${e.organisationId}`}
                        className="text-brand-700 hover:underline"
                      >
                        {e.organisationName ?? 'Deleted organisation'}
                      </Link>
                    ) : (
                      <span className="text-ink-500">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {audit.hasNextPage && (
        <Button
          variant="secondary"
          className="self-start"
          loading={audit.isFetchingNextPage}
          onClick={() => void audit.fetchNextPage()}
        >
          Older entries
        </Button>
      )}
    </div>
  );
}
