import { Link, useParams } from 'react-router';
import type { ImportDetail } from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Card } from '../../components/ui/Card';
import { ConfirmButton } from '../../components/ui/ConfirmButton';
import { PageHeader } from '../../components/ui/PageHeader';
import { Spinner } from '../../components/ui/Spinner';
import { apiErrorState } from '../../lib/forms';
import { useAudiences, useCustomFields, useTags } from './api';
import { ImportMapping } from './ImportMapping';
import { ImportStatusBadge } from './ImportStatusBadge';
import { useCancelImport, useImport } from './imports-api';

const number = new Intl.NumberFormat();

const linkButton =
  'inline-flex h-10 items-center rounded-md border border-ink-200 bg-white px-4 text-sm font-medium text-ink-800 shadow-xs hover:bg-ink-50';

export default function ImportDetailPage() {
  const { id = '' } = useParams();
  const imp = useImport(id);
  const audiences = useAudiences();
  const tags = useTags();
  const fields = useCustomFields();

  if (
    imp.isPending ||
    (imp.data?.status === 'uploaded' && (audiences.isPending || tags.isPending || fields.isPending))
  ) {
    return <Spinner />;
  }
  if (imp.isError) {
    return (
      <div className="flex flex-col gap-4">
        <Alert tone="danger">{apiErrorState(imp.error).message}</Alert>
        <Link
          to="/app/contacts/imports"
          className="text-sm font-medium text-brand-700 hover:underline"
        >
          Back to imports
        </Link>
      </div>
    );
  }
  const detail = imp.data;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={detail.status === 'uploaded' ? 'Import contacts' : 'Import'}
        description={
          <span className="inline-flex flex-wrap items-center gap-2">
            <span className="break-all">{detail.fileName}</span>
            <ImportStatusBadge status={detail.status} />
          </span>
        }
        actions={
          <Link to="/app/contacts/imports" className={linkButton}>
            All imports
          </Link>
        }
      />
      {detail.status === 'uploaded' ? (
        <ImportMapping
          detail={detail}
          audiences={audiences.data ?? []}
          tags={tags.data ?? []}
          fields={fields.data ?? []}
        />
      ) : (
        <ImportProgress detail={detail} />
      )}
    </div>
  );
}

function ImportProgress({ detail }: { detail: ImportDetail }) {
  const cancel = useCancelImport(detail.id);
  const running =
    detail.status === 'queued' || detail.status === 'processing' || detail.status === 'uploading';
  const percent =
    detail.totalRows > 0 ? Math.floor((detail.processedRows / detail.totalRows) * 100) : 0;
  const counts: Array<[string, number]> = [
    ['Added', detail.counts.created],
    ['Updated', detail.counts.updated],
    ['Already up to date', detail.counts.unchanged],
    ['Skipped (duplicates)', detail.counts.skipped],
    ['Could not import', detail.counts.failed],
  ];
  const problems = detail.counts.failed + detail.counts.skipped;

  return (
    <div className="flex flex-col gap-6">
      <Card className="flex flex-col gap-4 p-5">
        <div className="flex items-baseline justify-between gap-4">
          <h2 aria-live="polite" className="text-base font-semibold text-ink-900">
            {running
              ? 'Importing…'
              : detail.status === 'completed'
                ? 'Import finished'
                : 'Import stopped'}
          </h2>
          <span className="text-sm text-ink-600">
            {number.format(detail.processedRows)} of {number.format(detail.totalRows)} rows
          </span>
        </div>
        <div
          role="progressbar"
          aria-label="Import progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          className="h-2 overflow-hidden rounded-full bg-ink-100"
        >
          <div
            className="h-full rounded-full bg-brand-600 transition-[width]"
            style={{ width: `${percent}%` }}
          />
        </div>
        {detail.status === 'queued' && (
          <p className="text-sm text-ink-500">Waiting for the background worker to pick this up.</p>
        )}
        {detail.errorMessage && <Alert tone="danger">{detail.errorMessage}</Alert>}
        {detail.status === 'cancelled' && detail.processedRows > 0 && (
          <Alert tone="warning">
            The import was stopped. Rows imported before that stay imported.
          </Alert>
        )}
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          {counts.map(([label, value]) => (
            <div key={label} className="rounded-md bg-ink-50 px-3 py-2">
              <dt className="text-xs text-ink-500">{label}</dt>
              <dd className="text-lg font-semibold text-ink-900">{number.format(value)}</dd>
            </div>
          ))}
        </dl>
      </Card>

      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:justify-end">
        {running && (
          <ConfirmButton
            confirmLabel="Stop the import?"
            loading={cancel.isPending}
            onConfirm={() => cancel.mutate()}
          >
            Stop import
          </ConfirmButton>
        )}
        {detail.errorReportAvailable && (
          <a href={`/api/imports/${detail.id}/errors.csv`} download className={linkButton}>
            Download {number.format(problems)} problem {problems === 1 ? 'row' : 'rows'}
          </a>
        )}
        {!running && (
          <>
            <Link to="/app/contacts/imports" className={linkButton}>
              Import another file
            </Link>
            <Link
              to="/app/contacts"
              className="inline-flex h-10 items-center justify-center rounded-md bg-brand-600 px-4 text-sm font-medium text-white shadow-xs hover:bg-brand-700"
            >
              View contacts
            </Link>
          </>
        )}
      </div>
      {cancel.isError && <Alert tone="danger">{apiErrorState(cancel.error).message}</Alert>}
    </div>
  );
}
