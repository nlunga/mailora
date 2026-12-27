import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { SUBSCRIBER_STATES, SUBSCRIBER_STATE_LABELS, type SubscriberState } from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Checkbox } from '../../components/ui/Checkbox';
import { PageHeader } from '../../components/ui/PageHeader';
import { SelectField } from '../../components/ui/SelectField';
import { Spinner } from '../../components/ui/Spinner';
import { TextField } from '../../components/ui/TextField';
import { useDebounced } from '../../lib/use-debounced';
import { useCan } from '../auth/session';
import type { ContactExportFilters } from '@mailora/shared';
import { ExportButton } from '../exports/ExportButton';
import { useAudiences, useContacts, useTags, type ContactFilters } from './api';
import { useSegments } from '../segments/api';
import { BulkActionBar } from './BulkActionBar';
import { StateBadge, contactName } from './StateBadge';

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

const secondaryLink =
  'inline-flex h-10 items-center rounded-md border border-ink-200 bg-white px-4 text-sm font-medium text-ink-800 shadow-xs hover:bg-ink-50';

/** The background export of exactly what the list is showing (slice B). */
function exportFilters(filters: ContactFilters): ContactExportFilters {
  const out: ContactExportFilters = {};
  if (filters.search) out.search = filters.search;
  if (filters.audienceId) out.audienceId = filters.audienceId;
  if (filters.tagId) out.tagId = filters.tagId;
  if (filters.segmentId) out.segmentId = filters.segmentId;
  if (filters.state) out.state = filters.state;
  return out;
}

export default function ContactsPage() {
  const canWrite = useCan('contacts:write');
  const canImport = useCan('contacts:import');
  const canExport = useCan('contacts:export');
  const [params, setParams] = useSearchParams();
  const [searchText, setSearchText] = useState(params.get('search') ?? '');
  const search = useDebounced(searchText.trim(), 300);
  // Keep the search in the address like the other filters, so it survives
  // reloads and back-navigation (AUD-057).
  useEffect(() => {
    if ((params.get('search') ?? '') === search) return;
    const next = new URLSearchParams(params);
    if (search) next.set('search', search);
    else next.delete('search');
    setParams(next, { replace: true });
  }, [search, params, setParams]);
  const filters: ContactFilters = {
    search,
    audienceId: params.get('audienceId') ?? '',
    tagId: params.get('tagId') ?? '',
    segmentId: params.get('segmentId') ?? '',
    state: (params.get('state') ?? '') as SubscriberState | '',
  };
  const setFilter = (key: keyof ContactFilters, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
    setSelected(new Set());
  };

  const audiences = useAudiences();
  const tags = useTags();
  const segments = useSegments();
  const contacts = useContacts(filters);
  const items = useMemo(() => contacts.data?.pages.flatMap((p) => p.items) ?? [], [contacts.data]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const allSelected = items.length > 0 && items.every((c) => selected.has(c.id));
  const toggle = (id: string) => {
    setNotice(null);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const audienceName = audiences.data?.find((a) => a.id === filters.audienceId)?.name;
  const filtered = Boolean(
    filters.search || filters.audienceId || filters.tagId || filters.segmentId || filters.state,
  );

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Contacts"
        description="Everyone you can reach, with their subscriptions and history."
        actions={
          <>
            {canImport && (
              <Link to="/app/contacts/imports" className={secondaryLink}>
                Import
              </Link>
            )}
            {canExport && (
              <ExportButton
                key={JSON.stringify(filters)}
                request={{ kind: 'contacts', filters: exportFilters(filters) }}
              />
            )}
            <Link to="/app/contacts/settings" className={secondaryLink}>
              Fields &amp; tags
            </Link>
            {canWrite && (
              <Link
                to="/app/contacts/new"
                className="inline-flex h-10 items-center rounded-md bg-brand-600 px-4 text-sm font-medium text-white shadow-xs hover:bg-brand-700"
              >
                Add contact
              </Link>
            )}
          </>
        }
      />

      <div role="search" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <TextField
          label="Search"
          type="search"
          placeholder="Start of email, domain or name"
          value={searchText}
          onChange={(e) => {
            setSearchText(e.target.value);
            setSelected(new Set());
          }}
        />
        <SelectField
          label="Audience"
          value={filters.audienceId}
          onChange={(e) => setFilter('audienceId', e.target.value)}
          options={[
            { value: '', label: 'All contacts' },
            ...(audiences.data ?? []).map((a) => ({ value: a.id, label: a.name })),
          ]}
        />
        <SelectField
          label="Status"
          value={filters.state}
          onChange={(e) => setFilter('state', e.target.value)}
          options={[
            { value: '', label: 'Any status' },
            ...SUBSCRIBER_STATES.map((s) => ({ value: s, label: SUBSCRIBER_STATE_LABELS[s] })),
          ]}
        />
        <SelectField
          label="Tag"
          value={filters.tagId}
          onChange={(e) => setFilter('tagId', e.target.value)}
          options={[
            { value: '', label: 'Any tag' },
            ...(tags.data ?? []).map((t) => ({ value: t.id, label: t.name })),
          ]}
        />
        <SelectField
          label="Segment"
          value={filters.segmentId}
          onChange={(e) => setFilter('segmentId', e.target.value)}
          options={[
            { value: '', label: 'No segment' },
            // A segment named in the address but since deleted stays visible,
            // so the filter (and its error) can be seen and cleared.
            ...(filters.segmentId &&
            segments.data &&
            !segments.data.some((g) => g.id === filters.segmentId)
              ? [{ value: filters.segmentId, label: 'Deleted segment' }]
              : []),
            ...(segments.data ?? []).map((g) => ({ value: g.id, label: g.name })),
          ]}
        />
      </div>

      {canWrite && selected.size > 0 && (
        <BulkActionBar
          contactIds={[...selected]}
          audiences={audiences.data ?? []}
          tags={tags.data ?? []}
          onDone={(summary) => {
            setSelected(new Set());
            setNotice(summary);
          }}
        />
      )}
      {notice && selected.size === 0 && <Alert tone="success">{notice}</Alert>}

      {contacts.isPending && (
        <div className="flex justify-center py-12 text-ink-500">
          <Spinner className="size-5" label="Loading contacts" />
        </div>
      )}
      {contacts.isError && <Alert tone="danger">{contacts.error.message}</Alert>}

      {contacts.data && items.length === 0 && (
        <Card className="px-6 py-12 text-center">
          <h2 className="text-base font-semibold text-ink-900">
            {filtered ? 'No contacts match these filters' : 'No contacts yet'}
          </h2>
          <p className="mt-1 text-sm text-ink-500">
            {filtered
              ? 'Try a different search or clear the filters.'
              : canWrite
                ? 'Add your first contact to start building an audience.'
                : 'Contacts added by your team will appear here.'}
          </p>
        </Card>
      )}

      {items.length > 0 && (
        <Card className="overflow-hidden">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Contacts</caption>
            <thead className="border-b border-ink-200 bg-ink-50 text-xs font-medium tracking-wide text-ink-500 uppercase">
              <tr>
                {canWrite && (
                  <th scope="col" className="w-10 py-3 pl-5">
                    <Checkbox
                      label="Select all contacts shown"
                      hideLabel
                      checked={allSelected}
                      onChange={() =>
                        setSelected(allSelected ? new Set() : new Set(items.map((c) => c.id)))
                      }
                    />
                  </th>
                )}
                <th scope="col" className="px-5 py-3">
                  Contact
                </th>
                <th scope="col" className="hidden px-5 py-3 sm:table-cell">
                  {audienceName ? `Status in ${audienceName}` : 'Address'}
                </th>
                <th scope="col" className="hidden px-5 py-3 md:table-cell">
                  Tags
                </th>
                <th scope="col" className="hidden px-5 py-3 lg:table-cell">
                  Added
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ink-100">
              {items.map((c) => {
                const name = contactName(c);
                // In an audience view, the status there; otherwise only address problems stand out.
                const state: SubscriberState | null =
                  c.audienceState ?? (c.emailStatus === 'active' ? null : c.emailStatus);
                return (
                  <tr key={c.id} className="hover:bg-ink-50/60">
                    {canWrite && (
                      <td className="py-3.5 pl-5 align-top">
                        <Checkbox
                          label={`Select ${c.email}`}
                          hideLabel
                          checked={selected.has(c.id)}
                          onChange={() => toggle(c.id)}
                        />
                      </td>
                    )}
                    <td className="max-w-0 px-5 py-3.5">
                      <Link
                        to={`/app/contacts/${c.id}`}
                        className="block truncate font-medium text-ink-900 hover:text-brand-700 hover:underline"
                      >
                        {name || c.email}
                      </Link>
                      {name && <p className="truncate text-ink-500">{c.email}</p>}
                      {state && (
                        <div className="mt-1 sm:hidden">
                          <StateBadge state={state} />
                        </div>
                      )}
                    </td>
                    <td className="hidden px-5 py-3.5 whitespace-nowrap sm:table-cell">
                      {state ? (
                        <StateBadge state={state} />
                      ) : (
                        <span className="text-ink-600">Active</span>
                      )}
                    </td>
                    <td className="hidden px-5 py-3.5 md:table-cell">
                      <div className="flex flex-wrap gap-1">
                        {c.tags.map((t) => (
                          <Badge key={t.id}>{t.name}</Badge>
                        ))}
                      </div>
                    </td>
                    <td className="hidden px-5 py-3.5 whitespace-nowrap text-ink-600 lg:table-cell">
                      {dateFormat.format(new Date(c.createdAt))}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {contacts.hasNextPage && (
            <div className="border-t border-ink-100 p-3 text-center">
              <Button
                variant="secondary"
                size="sm"
                loading={contacts.isFetchingNextPage}
                onClick={() => void contacts.fetchNextPage()}
              >
                Load more
              </Button>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
