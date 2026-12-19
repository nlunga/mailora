import type { SendingDomain } from '@mailora/shared';

type Tone = 'neutral' | 'success' | 'warning' | 'danger';

/** One plain-language summary of where a domain stands. */
export function domainState(d: Pick<SendingDomain, 'ready' | 'dkim' | 'provider'>): {
  label: string;
  tone: Tone;
} {
  if (d.ready) return { label: 'Verified', tone: 'success' };
  switch (d.dkim.status) {
    case 'unchecked':
      return { label: 'Not checked yet', tone: 'neutral' };
    case 'not_found':
      return { label: 'DKIM record not found', tone: 'warning' };
    case 'mismatch':
      return { label: 'DKIM record does not match', tone: 'danger' };
    case 'error':
      return { label: 'Could not check', tone: 'warning' };
    case 'verified':
      return d.provider.status === 'failed'
        ? { label: 'Provider refused', tone: 'danger' }
        : { label: 'Waiting for provider', tone: 'warning' };
  }
}

const SPF: Record<SendingDomain['spf']['status'], string> = {
  unchecked: 'Not checked',
  missing: 'No record',
  ok: 'OK',
  invalid: 'Invalid',
  not_included: 'Missing include',
  error: 'Could not check',
};

const DMARC: Record<SendingDomain['dmarc']['status'], string> = {
  unchecked: 'Not checked',
  missing: 'No record',
  none: 'Monitoring (p=none)',
  quarantine: 'Quarantine',
  reject: 'Reject',
  invalid: 'Invalid',
  error: 'Could not check',
};

export const spfLabel = (s: SendingDomain['spf']['status']) => SPF[s];
export const dmarcLabel = (s: SendingDomain['dmarc']['status']) => DMARC[s];

export function percent(rate: number | null): string {
  if (rate === null) return '—';
  return `${(rate * 100).toFixed(rate < 0.01 ? 2 : 1)}%`;
}
