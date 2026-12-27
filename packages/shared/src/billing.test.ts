import { describe, expect, it } from 'vitest';
import {
  BILLING_SETTINGS,
  billingProfileSchema,
  effectivePlanKey,
  formatRand,
  nextUsagePeriodStart,
  planLimitsSchema,
  remaining,
  usageMeters,
  usagePeriod,
  vatIncluded,
  type PlanLimits,
} from './billing.js';

const NOW = Date.parse('2026-06-15T12:00:00Z');
const day = 86_400_000;
const at = (ms: number) => new Date(ms).toISOString();

describe('effectivePlanKey', () => {
  const sub = (over: Partial<Parameters<typeof effectivePlanKey>[0] & object>) => ({
    planKey: 'starter' as const,
    status: 'active' as const,
    currentPeriodEnd: at(NOW + 10 * day),
    graceUntil: null,
    ...over,
  });

  it('is Free without a subscription', () => {
    expect(effectivePlanKey(null, NOW)).toBe('free');
  });

  it('keeps an active plan to its period end, plus the renewal leeway', () => {
    expect(effectivePlanKey(sub({}), NOW)).toBe('starter');
    const leeway = BILLING_SETTINGS.renewalLeewayHours * 3_600_000;
    expect(effectivePlanKey(sub({ currentPeriodEnd: at(NOW - leeway + 1000) }), NOW)).toBe(
      'starter',
    );
    expect(effectivePlanKey(sub({ currentPeriodEnd: at(NOW - leeway - 1000) }), NOW)).toBe('free');
    // Arranged plans may have no period end.
    expect(effectivePlanKey(sub({ currentPeriodEnd: null }), NOW)).toBe('starter');
  });

  it('keeps a cancelled plan exactly to its period end, with no leeway', () => {
    const s = (end: number) => sub({ status: 'non_renewing', currentPeriodEnd: at(end) });
    expect(effectivePlanKey(s(NOW + 1000), NOW)).toBe('starter');
    expect(effectivePlanKey(s(NOW - 1000), NOW)).toBe('free');
    expect(effectivePlanKey(sub({ status: 'non_renewing', currentPeriodEnd: null }), NOW)).toBe(
      'free',
    );
  });

  it('keeps an unpaid plan through its grace, then Free; an ended one is Free', () => {
    expect(effectivePlanKey(sub({ status: 'past_due', graceUntil: at(NOW + day) }), NOW)).toBe(
      'starter',
    );
    expect(effectivePlanKey(sub({ status: 'past_due', graceUntil: at(NOW - 1) }), NOW)).toBe(
      'free',
    );
    expect(effectivePlanKey(sub({ status: 'past_due', graceUntil: null }), NOW)).toBe('free');
    expect(effectivePlanKey(sub({ status: 'cancelled' }), NOW)).toBe('free');
  });
});

describe('vatIncluded', () => {
  it('splits VAT out of an inclusive price, rounding to the cent', () => {
    expect(vatIncluded(24900, 0.15)).toEqual({ netMinor: 21652, vatMinor: 3248 });
    expect(vatIncluded(115, 0.15)).toEqual({ netMinor: 100, vatMinor: 15 });
    // 23 × 0.15 / 1.15 = 3.0: exact.
    expect(vatIncluded(23, 0.15)).toEqual({ netMinor: 20, vatMinor: 3 });
    // 5 × 0.5 / 1.5 = 1.67 cents of VAT: rounded to 2.
    expect(vatIncluded(5, 0.5)).toEqual({ netMinor: 3, vatMinor: 2 });
  });

  it('has no VAT when the seller is not registered', () => {
    expect(vatIncluded(24900, 0)).toEqual({ netMinor: 24900, vatMinor: 0 });
  });
});

describe('usage', () => {
  const limits: PlanLimits = {
    contacts: 100,
    monthlyEmails: 1000,
    users: 0,
    audiences: null,
    automations: 5,
    integrations: 2,
    monthlyApiRequests: null,
    imageStorageMb: 100,
  };
  const usage = {
    contacts: 80,
    monthlyEmails: 1500,
    users: 1,
    audiences: 40,
    automations: 0,
    integrations: 2,
    monthlyApiRequests: 7,
    imageStorageMb: 25,
  };

  it('describes each limit as a meter, capped at full', () => {
    const meters = Object.fromEntries(usageMeters(usage, limits).map((m) => [m.key, m]));
    expect(meters.contacts).toMatchObject({ share: 0.8, over: false });
    expect(meters.monthlyEmails).toMatchObject({ share: 1, over: true });
    expect(meters.users).toMatchObject({ share: 1, over: true, limit: 0 });
    expect(meters.audiences).toMatchObject({ share: null, over: false, limit: null });
    expect(meters.automations).toMatchObject({ share: 0, over: false });
    expect(meters.integrations).toMatchObject({ share: 1, over: false });
  });

  it('counts what is left, never below zero', () => {
    expect(remaining(null, 10)).toBe(Number.POSITIVE_INFINITY);
    expect(remaining(10, 3)).toBe(7);
    expect(remaining(10, 30)).toBe(0);
  });

  it('names calendar months in UTC', () => {
    expect(usagePeriod(new Date('2026-12-31T23:59:59Z'))).toBe('2026-12-01');
    expect(usagePeriod(new Date('2027-01-01T00:00:00Z'))).toBe('2027-01-01');
    expect(nextUsagePeriodStart(new Date('2026-12-31T23:59:59Z')).toISOString()).toBe(
      '2027-01-01T00:00:00.000Z',
    );
  });
});

describe('schemas', () => {
  it('requires every limit, as a whole number or none', () => {
    const ok = {
      contacts: 1,
      monthlyEmails: null,
      users: 1,
      audiences: 1,
      automations: 1,
      integrations: 0,
      monthlyApiRequests: 0,
      imageStorageMb: 100,
    };
    expect(planLimitsSchema.safeParse(ok).success).toBe(true);
    expect(planLimitsSchema.safeParse({ ...ok, contacts: -1 }).success).toBe(false);
    expect(planLimitsSchema.safeParse({ ...ok, contacts: 1.5 }).success).toBe(false);
    const { users: _u, ...missing } = ok;
    expect(planLimitsSchema.safeParse(missing).success).toBe(false);
  });

  it('cleans billing details, empty meaning none', () => {
    expect(
      billingProfileSchema.parse({
        legalName: '  Acme (Pty) Ltd ',
        address: '',
        vatNumber: null,
        billingEmail: 'Accounts@Acme.example',
      }),
    ).toEqual({
      legalName: 'Acme (Pty) Ltd',
      address: null,
      vatNumber: null,
      billingEmail: 'accounts@acme.example',
    });
    expect(billingProfileSchema.safeParse({ billingEmail: 'nope' }).success).toBe(false);
  });

  it('formats rand amounts from cents', () => {
    expect(formatRand(179900)).toMatch(/^R\s?1[\s\u00a0]?799[,.]00$/);
  });
});
