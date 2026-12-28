import { useState, type FormEvent } from 'react';
import {
  TRACKING_LABEL_DEFAULT,
  type SendingDomain,
  type TrackingHostStatus,
} from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { ConfirmButton } from '../../components/ui/ConfirmButton';
import { TextField } from '../../components/ui/TextField';
import { useRemoveTrackingHost, useSetTrackingHost } from './api';

const STATUS: Record<
  TrackingHostStatus,
  { label: string; tone: 'success' | 'warning' | 'neutral' }
> = {
  unchecked: { label: 'Checking', tone: 'neutral' },
  not_found: { label: 'Waiting for DNS', tone: 'warning' },
  mismatch: { label: 'Wrong record', tone: 'warning' },
  awaiting_certificate: { label: 'Setting up HTTPS', tone: 'neutral' },
  live: { label: 'In use', tone: 'success' },
  error: { label: 'DNS unavailable', tone: 'neutral' },
};

/** Links in emails on the customer's own domain instead of Mailora's (ADR-0037). */
export function TrackingDomainCard({ domain: d }: { domain: SendingDomain }) {
  const [label, setLabel] = useState(TRACKING_LABEL_DEFAULT);
  const set = useSetTrackingHost();
  const remove = useRemoveTrackingHost();
  const error = set.error ?? remove.error;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    set.mutate({ id: d.id, label });
  };

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold text-ink-900">Tracking domain</h2>
        {d.tracking && (
          <Badge tone={STATUS[d.tracking.status].tone}>{STATUS[d.tracking.status].label}</Badge>
        )}
      </div>
      {error && (
        <div className="mt-3">
          <Alert tone="danger">{error.message}</Alert>
        </div>
      )}
      {d.tracking ? (
        <>
          <p className="mt-1 max-w-prose text-sm text-ink-500">
            {d.tracking.status === 'live' ? (
              <>
                Links in your emails use{' '}
                <span className="font-mono text-xs text-ink-900">{d.tracking.host}</span>.
              </>
            ) : (
              <>
                Links switch to{' '}
                <span className="font-mono text-xs text-ink-900">{d.tracking.host}</span> once its
                CNAME record (shown above) is found and its certificate is ready.
              </>
            )}{' '}
            Keep the DNS record for as long as people may open emails you have already sent, even
            after you stop using it here.
          </p>
          <div className="mt-3">
            <ConfirmButton
              confirmLabel="Stop using it?"
              loading={remove.isPending}
              onConfirm={() => remove.mutate(d.id)}
            >
              Stop using this domain
            </ConfirmButton>
          </div>
        </>
      ) : (
        <>
          <p className="mt-1 max-w-prose text-sm text-ink-500">
            Show your own domain in tracked links instead of Mailora&rsquo;s. It takes one more DNS
            record.
          </p>
          <form onSubmit={submit} className="mt-3 flex flex-wrap items-end gap-3">
            <div className="w-40">
              <TextField
                label="Name"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                required
              />
            </div>
            <span className="pb-2 font-mono text-sm text-ink-600">.{d.domain}</span>
            <Button type="submit" variant="secondary" loading={set.isPending}>
              Set up
            </Button>
          </form>
        </>
      )}
    </Card>
  );
}
