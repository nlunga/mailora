import { useState } from 'react';
import { Link } from 'react-router';
import type { SegmentSummary } from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { PageHeader } from '../../components/ui/PageHeader';
import { Spinner } from '../../components/ui/Spinner';
import { timeAgo } from '../../lib/time';
import { useCan } from '../auth/session';
import { useCountSegment, useSegments } from './api';

const numberFormat = new Intl.NumberFormat();
export default function SegmentsPage() {
  const canWrite = useCan('contacts:write');
  const segments = useSegments();

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Segments"
        description="Saved filters over your contacts, kept up to date automatically."
        actions={
          canWrite && (
            <Link
              to="/app/segments/new"
              className="inline-flex h-10 items-center rounded-md bg-brand-600 px-4 text-sm font-medium text-white shadow-xs hover:bg-brand-700"
            >
              New segment
            </Link>
          )
        }
      />
      {segments.isPending && (
        <div className="flex justify-center py-12 text-ink-500">
          <Spinner className="size-5" label="Loading segments" />
        </div>
      )}
      {segments.isError && <Alert tone="danger">{segments.error.message}</Alert>}
      {segments.data && segments.data.length === 0 && (
        <Card className="px-6 py-12 text-center">
          <h2 className="text-base font-semibold text-ink-900">No segments yet</h2>
          <p className="mt-1 text-sm text-ink-500">
            {canWrite
              ? 'Group contacts by what you know about them, such as tags, audience status, custom fields or when they were added.'
              : 'Segments created by your team will appear here.'}
          </p>
        </Card>
      )}
      {segments.data && segments.data.length > 0 && (
        <Card className="overflow-hidden">
          <ul className="divide-y divide-ink-100">
            {segments.data.map((s) => (
              <SegmentRow key={s.id} segment={s} />
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

function SegmentRow({ segment: s }: { segment: SegmentSummary }) {
  const countNow = useCountSegment();
  const [error, setError] = useState<string | null>(null);
  const broken = s.problemCount > 0;
  return (
    <li className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <Link
            to={`/app/segments/${s.id}`}
            className="font-medium text-ink-900 hover:text-brand-700"
          >
            {s.name}
          </Link>
          {broken && <Badge tone="warning">Needs editing</Badge>}
        </div>
        {s.description && <p className="mt-0.5 truncate text-sm text-ink-500">{s.description}</p>}
        <p className="mt-0.5 text-xs text-ink-500">
          {s.conditionCount} {s.conditionCount === 1 ? 'condition' : 'conditions'}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-3 text-sm" aria-live="polite">
        {error ? (
          <span className="text-danger-700">{error}</span>
        ) : s.lastCount !== null && s.lastCountedAt ? (
          <span className="text-ink-700">
            <span className="font-semibold text-ink-900">{numberFormat.format(s.lastCount)}</span>{' '}
            {s.lastCount === 1 ? 'contact' : 'contacts'}
            <span className="text-ink-500"> · {timeAgo(s.lastCountedAt)}</span>
          </span>
        ) : (
          <span className="text-ink-500">Not counted yet</span>
        )}
        {!broken && (
          <Button
            variant="secondary"
            size="sm"
            loading={countNow.isPending}
            aria-label={`Count contacts in ${s.name}`}
            onClick={() => {
              setError(null);
              countNow.mutate(s.id, { onError: (err) => setError(err.message) });
            }}
          >
            Count
          </Button>
        )}
      </div>
    </li>
  );
}
