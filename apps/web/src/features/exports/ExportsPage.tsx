import { useCallback, useEffect, useRef } from 'react';
import { EXPORT_LIMITS, type ExportStatus, type ExportSummary } from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import { ConfirmButton } from '../../components/ui/ConfirmButton';
import { PageHeader } from '../../components/ui/PageHeader';
import { Spinner } from '../../components/ui/Spinner';
import { downloadUrl, useExports, useRemoveExport } from './api';

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const count = new Intl.NumberFormat();

const STATUS: Record<
  ExportStatus,
  { label: string; tone: 'neutral' | 'brand' | 'success' | 'danger' }
> = {
  queued: { label: 'Waiting', tone: 'neutral' },
  running: { label: 'Being built', tone: 'brand' },
  ready: { label: 'Ready', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },
  expired: { label: 'Expired', tone: 'neutral' },
};

function size(bytes: number | null): string {
  if (bytes === null) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function Row({ item, refreshSoon }: { item: ExportSummary; refreshSoon: () => void }) {
  const remove = useRemoveExport();
  const status = STATUS[item.status];
  return (
    <li className="flex flex-wrap items-center gap-4 px-5 py-4">
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 text-sm font-medium text-ink-900">
          {item.label} <Badge tone={status.tone}>{status.label}</Badge>
        </p>
        <p className="truncate text-sm text-ink-600">{item.description}</p>
        <p className="text-xs text-ink-500">
          Asked for {when.format(new Date(item.createdAt))}
          {item.status === 'ready' && item.rows !== null && (
            <>
              {' '}
              · {count.format(item.rows)} {item.rows === 1 ? 'row' : 'rows'}, {size(item.bytes)}
            </>
          )}
          {item.status === 'ready' && item.expiresAt && (
            <> · can be downloaded until {when.format(new Date(item.expiresAt))}</>
          )}
        </p>
        {item.status === 'failed' && item.error && (
          <p className="mt-1 text-sm text-danger-700">{item.error}</p>
        )}
        {remove.isError && (
          <p role="alert" className="mt-1 text-sm text-danger-700">
            Not removed: {remove.error.message}
          </p>
        )}
      </div>
      <div className="flex items-center gap-2">
        {item.status === 'ready' && (
          <a
            href={downloadUrl(item.id)}
            download={item.fileName}
            // A download the server refuses (expired, or no longer allowed) shows in the
            // browser's downloads; the list is read again so its state shows here too.
            onClick={refreshSoon}
            className="inline-flex h-10 items-center rounded-md bg-brand-600 px-4 text-sm font-medium text-white shadow-xs hover:bg-brand-700"
          >
            Download
            <span className="sr-only">
              {' '}
              {item.label}, {item.description}
            </span>
          </a>
        )}
        {(item.status === 'queued' || item.status === 'running') && (
          <Spinner className="size-4 text-ink-500" label="Building the file" />
        )}
        <ConfirmButton
          confirmLabel="Remove for good?"
          loading={remove.isPending}
          onConfirm={() => remove.mutate(item.id)}
          aria-label={`Remove ${item.label}, ${item.description}`}
        >
          Remove
        </ConfirmButton>
      </div>
    </li>
  );
}

export default function ExportsPage() {
  const exports = useExports();
  const { refetch } = exports;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const refreshSoon = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void refetch(), 2_000);
  }, [refetch]);
  const items = exports.data?.items ?? [];
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Exports"
        description={`Files you asked for, built in the background. Only you can download them, for ${EXPORT_LIMITS.keepDays} days.`}
      />
      {exports.isError && <Alert tone="danger">{exports.error.message}</Alert>}
      {exports.isPending && (
        <div className="flex justify-center py-12 text-ink-500">
          <Spinner className="size-5" label="Loading your exports" />
        </div>
      )}
      {exports.data && items.length === 0 && (
        <Card className="p-6 text-sm text-ink-600">
          No exports yet. Ask for one with <strong>Export</strong> on the contacts list, a
          campaign&apos;s report or the audit log.
        </Card>
      )}
      {items.length > 0 && (
        <Card className="overflow-hidden">
          <ul className="divide-y divide-ink-100" aria-label="Your exports">
            {items.map((item) => (
              <Row key={item.id} item={item} refreshSoon={refreshSoon} />
            ))}
          </ul>
        </Card>
      )}
      <p className="text-xs text-ink-500">
        Exports may hold personal data: keep downloaded files safe, and delete them when you no
        longer need them. Finished exports leave this list after {EXPORT_LIMITS.listDays} days.
      </p>
    </div>
  );
}
