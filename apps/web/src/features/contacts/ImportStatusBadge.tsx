import { IMPORT_STATUS_LABELS, type ImportStatus } from '@mailora/shared';
import { Badge } from '../../components/ui/Badge';

export function formatBytes(n: number): string {
  return n >= 1024 * 1024 ? `${Math.round(n / (1024 * 1024))} MB` : `${Math.round(n / 1024)} KB`;
}

export function ImportStatusBadge({ status }: { status: ImportStatus }) {
  const tone =
    status === 'completed'
      ? 'success'
      : status === 'failed'
        ? 'danger'
        : status === 'cancelled'
          ? 'neutral'
          : 'brand';
  return <Badge tone={tone}>{IMPORT_STATUS_LABELS[status]}</Badge>;
}
