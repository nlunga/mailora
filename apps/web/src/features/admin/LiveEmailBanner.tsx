import type { LiveEmailWindow } from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { useLiveEmailOff } from './api';

export const untilText = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** On every page of the portal while a staging server sends real email (ADR-0038). */
export function LiveEmailBanner({ window: open }: { window: LiveEmailWindow }) {
  const off = useLiveEmailOff();
  return (
    <Alert tone="danger" className="mb-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p>
          <strong>Real email is on.</strong> Everything this staging server sends also goes to the
          real recipients until {untilText(open.expiresAt)}.
        </p>
        <Button variant="danger" loading={off.isPending} onClick={() => off.mutate(undefined)}>
          Turn off now
        </Button>
      </div>
      {off.isError && <p className="mt-2">Still on: {off.error.message}</p>}
    </Alert>
  );
}
