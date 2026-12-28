import type { DeliverabilityOverview, SendingDomain } from '@mailora/shared';

export const DOMAIN_ID = '7b0f7e43-2c1d-4c55-9a51-3f7f1a0c2b10';

export function domain(overrides: Partial<SendingDomain> = {}): SendingDomain {
  return {
    id: DOMAIN_ID,
    domain: 'example.com',
    ready: false,
    dkim: { status: 'not_found', selector: 'mailora-1a2b3c4d' },
    dkimRotation: null,
    previousDkim: null,
    tracking: null,
    spf: { status: 'missing', detail: null, lookups: null },
    dmarc: { status: 'missing', detail: null },
    provider: { status: 'pending', detail: null },
    mailFrom: null,
    checking: false,
    lastCheckedAt: new Date().toISOString(),
    verifiedAt: null,
    createdAt: new Date().toISOString(),
    records: [
      {
        purpose: 'dkim',
        type: 'TXT',
        name: 'mailora-1a2b3c4d._domainkey.example.com',
        value: 'v=DKIM1; k=rsa; p=MIIBIjANBg',
        required: true,
        done: false,
      },
      {
        purpose: 'dmarc',
        type: 'TXT',
        name: '_dmarc.example.com',
        value: 'v=DMARC1; p=none; adkim=r; aspf=r',
        required: false,
        done: false,
      },
    ],
    issues: [
      {
        severity: 'error',
        code: 'DKIM_NOT_FOUND',
        message: 'The DKIM record was not found yet.',
      },
    ],
    ...overrides,
  };
}

export function overview(overrides: Partial<DeliverabilityOverview> = {}): DeliverabilityOverview {
  const days = Array.from({ length: 30 }, (_, i) => ({
    day: new Date(Date.UTC(2026, 11, 1 + i)).toISOString().slice(0, 10),
    sent: i === 29 ? 1200 : 40,
    delivered: 0,
    hardBounces: i === 29 ? 60 : 0,
    softBounces: 0,
    complaints: 0,
  }));
  return {
    periodDays: 30,
    softBounceLimit: 3,
    domains: [],
    totals: {
      sent: 2360,
      delivered: 0,
      hardBounces: 60,
      softBounces: 0,
      complaints: 1,
      unsubscribes: 4,
      failed: 3,
      skipped: 2,
    },
    bounceRate: 60 / 2360,
    complaintRate: 1 / 2360,
    days,
    failures: [{ failure: 'refused_by_provider', count: 3 }],
    suppression: {
      suppressedAddresses: 5,
      byReason: [{ reason: 'unsubscribed', count: 5 }],
      bouncedContacts: 60,
      suppressedContacts: 1,
    },
    automaticPauses: [
      {
        campaignId: 'c1',
        name: 'December news',
        pausedAt: new Date().toISOString(),
        reason: 'Paused: the email provider refused every message.',
        cause: 'provider',
        stillPaused: true,
      },
    ],
    sending: { ratePerSecond: 10, sentLast24Hours: 1200, dailyAverage: 40 },
    warnings: [
      {
        severity: 'warning',
        code: 'HIGH_BOUNCE_RATE',
        message: '2.5% of emails in the last 30 days hard-bounced.',
      },
    ],
    ...overrides,
  };
}
