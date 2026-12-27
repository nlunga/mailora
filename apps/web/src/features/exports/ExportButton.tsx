import { Link } from 'react-router';
import type { CreateExportInput } from '@mailora/shared';
import { Button } from '../../components/ui/Button';
import { useAskForExport } from './api';

/**
 * Asks for a background export (slice B) and says where it will be: the
 * file is built in the background and emailed about, not downloaded here.
 */
export function ExportButton({
  request,
  label = 'Export',
}: {
  request: CreateExportInput;
  label?: string;
}) {
  const ask = useAskForExport();
  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        variant="secondary"
        loading={ask.isPending}
        onClick={() => ask.mutate(request)}
        disabled={ask.isSuccess}
      >
        {label}
      </Button>
      <p role="status" className="max-w-xs text-right text-xs">
        {ask.isSuccess && (
          <span className="text-ink-600">
            Your export is being built. We&apos;ll email you when it&apos;s ready, or see{' '}
            <Link to="/app/exports" className="font-medium text-brand-700 hover:underline">
              Exports
            </Link>
            .
          </span>
        )}
        {ask.isError && <span className="text-danger-700">{ask.error.message}</span>}
      </p>
    </div>
  );
}
