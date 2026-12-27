/**
 * Delivery progress and the delivery log (ADR-0010). Counts come from the
 * frozen recipients; delivered, bounced and complaint counts arrive later
 * from the email provider, where it reports them.
 */
import { useState } from 'react';
import {
  RECIPIENT_FAILURE_LABELS,
  RECIPIENT_STATUS_LABELS,
  type CampaignDelivery,
  type CampaignRecipientEntry,
  type RecipientLogQuery,
  type RecipientStatus,
} from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { SelectField } from '../../components/ui/SelectField';
import { Spinner } from '../../components/ui/Spinner';
import { useCampaignRecipients } from './api';
import { formatWhen } from './CampaignsPage';

const STATUS_TONES: Record<
  RecipientStatus,
  'neutral' | 'brand' | 'success' | 'warning' | 'danger'
> = {
  pending: 'neutral',
  held: 'neutral',
  sending: 'brand',
  sent: 'success',
  failed: 'danger',
  skipped: 'warning',
};

function Stat({ label, value, hint }: { label: string; value: number; hint?: string }) {
  return (
    <div className="flex flex-col">
      <dt className="text-xs text-ink-500">{label}</dt>
      <dd className="text-lg font-semibold text-ink-900 tabular-nums" title={hint}>
        {value.toLocaleString()}
      </dd>
    </div>
  );
}

export function DeliveryCard({
  campaignId,
  delivery,
  live,
  stopped = false,
  canSeeContacts,
}: {
  campaignId: string;
  delivery: CampaignDelivery;
  /** Still sending: the log refreshes itself. */
  live: boolean;
  /** Cancelled or failed: anyone still waiting will never be sent to. */
  stopped?: boolean;
  canSeeContacts: boolean;
}) {
  const done = delivery.sent + delivery.failed + delivery.skipped;
  const percent = delivery.total > 0 ? Math.round((done / delivery.total) * 100) : 0;
  return (
    <Card className="flex flex-col gap-4 p-5">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-base font-semibold text-ink-900">Delivery</h2>
        <span className="text-sm text-ink-500">
          {done.toLocaleString()} of {delivery.total.toLocaleString()} handled
        </span>
      </div>
      <div
        role="progressbar"
        aria-label="Delivery progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="h-2 overflow-hidden rounded-full bg-ink-100"
      >
        <div className="h-full bg-brand-600 transition-[width]" style={{ width: `${percent}%` }} />
      </div>
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Stat label="Sent" value={delivery.sent} />
        {stopped ? (
          <Stat
            label="Never sent"
            value={delivery.pending + delivery.held + delivery.sending}
            hint="The campaign stopped before their turn"
          />
        ) : (
          <Stat
            label="Waiting"
            value={delivery.pending + delivery.held + delivery.sending}
            hint={
              delivery.held > 0
                ? `${delivery.held.toLocaleString()} for the A/B test's winner`
                : undefined
            }
          />
        )}
        <Stat label="Not sent" value={delivery.failed} />
        <Stat
          label="Skipped"
          value={delivery.skipped}
          hint="Unsubscribed, bounced, suppressed or deleted after the campaign was queued"
        />
        <Stat label="Delivered" value={delivery.delivered} />
        <Stat label="Bounced" value={delivery.bounced} />
        <Stat label="Complaints" value={delivery.complained} />
        <Stat label="Unsubscribed" value={delivery.unsubscribed} />
      </dl>
      <p className="text-xs text-ink-500">
        “Sent” means the email provider accepted the message. Deliveries, bounces and complaints are
        reported by the provider afterwards, where it supports them, and can take a while.
      </p>
      {canSeeContacts && <DeliveryLog campaignId={campaignId} live={live} stopped={stopped} />}
    </Card>
  );
}

const isSettled = (r: CampaignRecipientEntry) =>
  r.status !== 'pending' && r.status !== 'held' && r.status !== 'sending';

const FILTERS: Array<{ value: string; label: string }> = [
  { value: '', label: 'Everyone' },
  { value: 'sent', label: 'Sent' },
  { value: 'pending', label: 'Waiting' },
  { value: 'held', label: 'Waiting for the test' },
  { value: 'failed', label: 'Not sent' },
  { value: 'skipped', label: 'Skipped' },
  { value: 'bounced', label: 'Bounced' },
  { value: 'complained', label: 'Complaints' },
  { value: 'unsubscribed', label: 'Unsubscribed' },
];

function detailFor(r: CampaignRecipientEntry, stopped: boolean): string {
  if (r.complainedAt) return 'Marked it as spam';
  if (r.bouncedAt)
    return r.bounceType === 'hard' ? 'Bounced (address does not exist)' : 'Bounced (temporary)';
  if (r.unsubscribedAt) return 'Unsubscribed from this email';
  if (r.failure) return RECIPIENT_FAILURE_LABELS[r.failure];
  if (r.deliveredAt) return 'Delivered';
  if (stopped && (r.status === 'pending' || r.status === 'held'))
    return 'Never sent: the campaign stopped first';
  if (stopped && r.status === 'sending') return 'Outcome unknown: sending was interrupted';
  if (r.status === 'pending' && r.attempts > 0) return `Retrying (attempt ${r.attempts + 1})`;
  return '';
}

function DeliveryLog({
  campaignId,
  live,
  stopped,
}: {
  campaignId: string;
  live: boolean;
  stopped: boolean;
}) {
  const [status, setStatus] = useState<RecipientLogQuery['status']>(undefined);
  const log = useCampaignRecipients(campaignId, status, live);
  const rows = log.data?.pages.flatMap((p) => p.recipients) ?? [];
  return (
    <div className="flex flex-col gap-3 border-t border-ink-100 pt-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h3 className="text-sm font-semibold text-ink-900">Recipients</h3>
        <SelectField
          label="Show"
          className="w-44"
          value={status ?? ''}
          options={FILTERS}
          onChange={(e) => setStatus((e.target.value || undefined) as RecipientLogQuery['status'])}
        />
      </div>
      {log.isPending ? (
        <div className="flex justify-center py-4 text-ink-500">
          <Spinner className="size-4" label="Loading recipients" />
        </div>
      ) : log.isError ? (
        <Alert tone="danger">{log.error.message}</Alert>
      ) : rows.length === 0 ? (
        <p className="text-sm text-ink-500">Nobody here.</p>
      ) : (
        <ul className="divide-y divide-ink-100">
          {rows.map((r) => (
            <li
              key={r.id}
              className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
            >
              <div className="min-w-0">
                <p className="truncate text-ink-900">
                  {r.contact ? r.contact.email : <em className="text-ink-500">Deleted contact</em>}
                </p>
                <p className="text-xs text-ink-500">
                  {[detailFor(r, stopped), r.sentAt ? `sent ${formatWhen(r.sentAt)}` : '']
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
              <Badge tone={stopped && !isSettled(r) ? 'neutral' : STATUS_TONES[r.status]}>
                {stopped && !isSettled(r) ? 'Never sent' : RECIPIENT_STATUS_LABELS[r.status]}
              </Badge>
            </li>
          ))}
        </ul>
      )}
      {log.hasNextPage && (
        <Button
          variant="secondary"
          size="sm"
          loading={log.isFetchingNextPage}
          onClick={() => void log.fetchNextPage()}
        >
          Show more
        </Button>
      )}
    </div>
  );
}
