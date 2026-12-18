import { useId, useRef, useState, type DragEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { PageHeader } from '../../components/ui/PageHeader';
import { Spinner } from '../../components/ui/Spinner';
import { apiErrorState } from '../../lib/forms';
import { cn } from '../../lib/cn';
import { ImportStatusBadge, formatBytes } from './ImportStatusBadge';
import { useImportLimits, useImports, useUploadImport } from './imports-api';

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const number = new Intl.NumberFormat();

export default function ImportsPage() {
  const navigate = useNavigate();
  const limits = useImportLimits();
  const imports = useImports();
  const upload = useUploadImport();
  const inputRef = useRef<HTMLInputElement>(null);
  const hintId = useId();
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function send(file: File | undefined) {
    if (!file) return;
    setError(null);
    if (!/\.(csv|txt|tsv)$/i.test(file.name)) {
      setError('Choose a CSV file. In Excel or Google Sheets, use “Download as CSV”.');
      return;
    }
    if (limits.data && file.size > limits.data.maxBytes) {
      setError(
        `This file is larger than ${formatBytes(limits.data.maxBytes)}. Split it into smaller files.`,
      );
      return;
    }
    upload.mutate(file, {
      onSuccess: (detail) => navigate(`/app/contacts/imports/${detail.id}`),
      onError: (err) => setError(apiErrorState(err).message),
    });
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    send(e.dataTransfer.files[0]);
  }

  const items = imports.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Import contacts"
        description="Upload a CSV file, match its columns, then import in the background."
      />

      <Card className="p-5">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className={cn(
            'flex flex-col items-center gap-3 rounded-lg border-2 border-dashed px-4 py-10 text-center',
            dragging ? 'border-brand-500 bg-brand-50' : 'border-ink-200',
          )}
        >
          {upload.isPending ? (
            <>
              <Spinner />
              <p className="text-sm text-ink-700">Uploading and reading the file…</p>
            </>
          ) : (
            <>
              <p className="text-sm font-medium text-ink-900">Drop a CSV file here, or</p>
              <Button
                variant="secondary"
                onClick={() => inputRef.current?.click()}
                aria-describedby={hintId}
              >
                Choose file
              </Button>
              <input
                ref={inputRef}
                type="file"
                accept=".csv,.tsv,.txt,text/csv"
                className="sr-only"
                tabIndex={-1}
                aria-hidden="true"
                onChange={(e) => {
                  send(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              <p id={hintId} className="max-w-md text-sm text-ink-500">
                The first row must name the columns, and one column must hold email addresses.
                {limits.data &&
                  ` Up to ${formatBytes(limits.data.maxBytes)} and ${number.format(limits.data.maxRows)} rows per file.`}
              </p>
            </>
          )}
        </div>
        {error && (
          <Alert tone="danger" className="mt-4">
            {error}
          </Alert>
        )}
      </Card>

      <section aria-labelledby="history-heading" className="flex flex-col gap-3">
        <h2 id="history-heading" className="text-base font-semibold text-ink-900">
          Recent imports
        </h2>
        {imports.isPending ? (
          <Spinner />
        ) : imports.isError ? (
          <Alert tone="danger">{apiErrorState(imports.error).message}</Alert>
        ) : items.length === 0 ? (
          <p className="text-sm text-ink-500">No imports yet.</p>
        ) : (
          <Card>
            <ul className="divide-y divide-ink-100">
              {items.map((i) => (
                <li key={i.id}>
                  <Link
                    to={`/app/contacts/imports/${i.id}`}
                    className="flex flex-col gap-1 px-4 py-3 hover:bg-ink-50 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-ink-900">
                        {i.fileName}
                      </span>
                      <span className="block text-xs text-ink-500">
                        {dateTime.format(new Date(i.createdAt))}
                        {i.createdByName && ` · ${i.createdByName}`} · {number.format(i.totalRows)}{' '}
                        rows
                        {i.status === 'completed' &&
                          ` · ${number.format(i.counts.created)} added, ${number.format(i.counts.updated)} updated`}
                      </span>
                    </span>
                    <ImportStatusBadge status={i.status} />
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        )}
        {imports.hasNextPage && (
          <Button
            variant="secondary"
            className="self-start"
            loading={imports.isFetchingNextPage}
            onClick={() => void imports.fetchNextPage()}
          >
            Load more imports
          </Button>
        )}
      </section>
    </div>
  );
}
