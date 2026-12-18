import { SUBSCRIBER_STATE_LABELS, type SubscriberState } from '@mailora/shared';
import { Badge } from '../../components/ui/Badge';

const TONES = {
  subscribed: 'success',
  pending: 'warning',
  unsubscribed: 'neutral',
  bounced: 'danger',
  suppressed: 'danger',
} as const;

export function StateBadge({ state }: { state: SubscriberState }) {
  return <Badge tone={TONES[state]}>{SUBSCRIBER_STATE_LABELS[state]}</Badge>;
}

export function contactName(c: { firstName: string | null; lastName: string | null }) {
  return [c.firstName, c.lastName].filter(Boolean).join(' ');
}
