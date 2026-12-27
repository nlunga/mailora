import { useEffect } from 'react';
import { useSearchParams } from 'react-router';
import {
  AUDIT_CATEGORIES,
  AUDIT_CATEGORY_LABELS,
  type AuditCategory,
  type AuditEntry,
  type AuditFilters as AuditExportFilters,
} from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { PageHeader } from '../../components/ui/PageHeader';
import { SelectField } from '../../components/ui/SelectField';
import { Spinner } from '../../components/ui/Spinner';
import { TextField } from '../../components/ui/TextField';
import { useCan, useSession } from '../auth/session';
import { useMembers } from '../organisations/team-api';
import { ExportButton } from '../exports/ExportButton';
import { useAuditLog, type AuditFilters } from './api';

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** Words for a recorded detail's name, e.g. `mfaTurnedOff` → "mfa turned off". */
function detailName(key: string): string {
  return key
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .toLowerCase();
}

/** Plain details only (text, numbers, yes or no, short lists of them), at most eight. */
function details(metadata: Record<string, unknown>): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const [key, value] of Object.entries(metadata)) {
    let text: string | null = null;
    if (typeof value === 'string') text = value;
    else if (typeof value === 'number') text = String(value);
    else if (typeof value === 'boolean') text = value ? 'yes' : 'no';
    else if (
      Array.isArray(value) &&
      value.length <= 10 &&
      value.every((v) => typeof v === 'string' || typeof v === 'number')
    ) {
      text = value.join(', ');
    }
    if (text !== null && text !== '') {
      out.push([detailName(key), text.length > 120 ? `${text.slice(0, 119)}…` : text]);
    }
    if (out.length === 8) break;
  }
  return out;
}

function Actor({ entry }: { entry: AuditEntry }) {
  switch (entry.actorKind) {
    case 'member':
      return (
        <>
          <p className="text-ink-800">{entry.actor?.name}</p>
          <p className="text-xs text-ink-500">{entry.actor?.email}</p>
        </>
      );
    case 'staff':
      return <Badge tone="brand">Mailora staff</Badge>;
    case 'former_member':
      return <span className="text-ink-600">A former member</span>;
    case 'api_key':
      return (
        <>
          <p className="text-ink-800">API key</p>
          {entry.apiKeyName && <p className="text-xs text-ink-500">{entry.apiKeyName}</p>}
        </>
      );
    case 'outside':
      return (
        <span className="text-ink-600">Not a member (an API key, form or unsubscribe link)</span>
      );
    default:
      return <span className="text-ink-500">Mailora (automatic)</span>;
  }
}

function Row({ entry }: { entry: AuditEntry }) {
  const shown = details(entry.metadata);
  return (
    <tr className="align-top">
      <td className="px-4 py-3 whitespace-nowrap text-ink-600">
        <time dateTime={entry.createdAt}>{when.format(new Date(entry.createdAt))}</time>
      </td>
      <td className="px-4 py-3">
        <Actor entry={entry} />
      </td>
      <td className="px-4 py-3">
        <p className="text-ink-800">{entry.label}</p>
        {shown.length > 0 && (
          <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 text-xs text-ink-500">
            {shown.map(([k, v], i) => (
              <div key={i} className="contents">
                <dt>{k}</dt>
                <dd className="break-all text-ink-600">{v}</dd>
              </div>
            ))}
          </dl>
        )}
      </td>
      <td className="px-4 py-3 whitespace-nowrap text-xs text-ink-500">{entry.ipAddress ?? '—'}</td>
    </tr>
  );
}

function auditExportFilters(filters: AuditFilters): AuditExportFilters {
  const out: AuditExportFilters = {};
  if (filters.category) out.category = filters.category;
  if (filters.actorUserId) out.actorUserId = filters.actorUserId;
  if (filters.from) out.from = filters.from;
  if (filters.to) out.to = filters.to;
  return out;
}

const CATEGORY_OPTIONS = [
  { value: '', label: 'All actions' },
  ...(Object.keys(AUDIT_CATEGORIES) as AuditCategory[]).map((c) => ({
    value: c,
    label: AUDIT_CATEGORY_LABELS[c],
  })),
];

export default function AuditLogPage() {
  const me = useSession();
  const orgId = me.activeOrganisation?.id;
  const canRead = useCan('audit:read');
  const [params, setParams] = useSearchParams();
  const filters: AuditFilters = {
    category: (params.get('category') as AuditCategory | null) ?? undefined,
    actorUserId: params.get('member') ?? undefined,
    from: params.get('from') ?? undefined,
    to: params.get('to') ?? undefined,
  };
  const log = useAuditLog(canRead ? orgId : undefined, filters);
  const members = useMembers(canRead ? orgId : undefined);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = members;
  // The member list pages by 100: load every page so larger teams are all choosable.
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);
  const memberOptions = (members.data?.members ?? []).map((m) => ({
    value: m.userId,
    label: `${m.name} (${m.email})`,
  }));
  if (filters.actorUserId && !memberOptions.some((o) => o.value === filters.actorUserId)) {
    memberOptions.push({ value: filters.actorUserId, label: 'A former member' });
  }
  const entries = log.data?.pages.flatMap((p) => p.items) ?? [];
  const filtered = Boolean(filters.category || filters.actorUserId || filters.from || filters.to);

  const setFilter = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };

  if (!canRead) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Audit log" />
        <Alert tone="info">Only owners and admins can see the audit log.</Alert>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Audit log"
        description="What members of this organisation did, and what Mailora did on its behalf, newest first."
        actions={
          <ExportButton
            key={JSON.stringify(filters)}
            label="Export CSV"
            request={{ kind: 'audit', filters: auditExportFilters(filters) }}
          />
        }
      />
      <Card className="grid gap-4 p-4 sm:grid-cols-2 lg:grid-cols-4">
        <SelectField
          label="Actions"
          value={filters.category ?? ''}
          options={CATEGORY_OPTIONS}
          onChange={(e) => setFilter('category', e.target.value)}
        />
        <SelectField
          label="Member"
          value={filters.actorUserId ?? ''}
          options={[{ value: '', label: 'Anyone' }, ...memberOptions]}
          onChange={(e) => setFilter('member', e.target.value)}
        />
        <TextField
          label="From"
          type="date"
          value={filters.from ?? ''}
          max={filters.to}
          onChange={(e) => setFilter('from', e.target.value)}
        />
        <TextField
          label="To"
          type="date"
          value={filters.to ?? ''}
          min={filters.from}
          onChange={(e) => setFilter('to', e.target.value)}
        />
      </Card>
      {log.isError && <Alert tone="danger">{log.error.message}</Alert>}
      {log.isPending && (
        <div className="flex justify-center py-12 text-ink-500">
          <Spinner className="size-5" label="Loading the audit log" />
        </div>
      )}
      {log.data && entries.length === 0 && (
        <p className="text-sm text-ink-500">
          {filtered ? 'Nothing matches these filters.' : 'Nothing has been recorded yet.'}
        </p>
      )}
      {entries.length > 0 && (
        <Card className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Audit log entries, newest first</caption>
            <thead className="border-b border-ink-100 bg-ink-50 text-xs text-ink-500">
              <tr>
                <th scope="col" className="px-4 py-2 font-medium">
                  When
                </th>
                <th scope="col" className="px-4 py-2 font-medium">
                  Who
                </th>
                <th scope="col" className="px-4 py-2 font-medium">
                  What
                </th>
                <th scope="col" className="px-4 py-2 font-medium">
                  Address
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ink-100">
              {entries.map((e) => (
                <Row key={e.id} entry={e} />
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {log.hasNextPage && (
        <Button
          variant="secondary"
          className="self-start"
          loading={log.isFetchingNextPage}
          onClick={() => void log.fetchNextPage()}
        >
          Older entries
        </Button>
      )}
      <p className="text-xs text-ink-500">
        Entries are kept for as long as the organisation exists. For actions by Mailora staff, the
        staff member and their notes are not shown.
      </p>
    </div>
  );
}
