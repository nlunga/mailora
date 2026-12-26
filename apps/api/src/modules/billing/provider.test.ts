import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { addMonth, BillingProviderError, createPaystackProvider, hmacMatches } from './provider.js';

const SECRET = 'sk_test_0123456789abcdef0123';

function mockFetch(responses: Array<{ status: number; body: unknown }>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = responses.shift() ?? { status: 500, body: {} };
    return new Response(JSON.stringify(next.body), { status: next.status });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
}

describe('Paystack provider', () => {
  it('starts a checkout for a plan in rand, with the reference and metadata', async () => {
    const { fetch, calls } = mockFetch([
      {
        status: 200,
        body: { status: true, data: { authorization_url: 'https://checkout.paystack.com/x' } },
      },
    ]);
    const p = createPaystackProvider({ secretKey: SECRET, fetch });
    const out = await p.initializeCheckout({
      email: 'owner@example.com',
      amountMinor: 24900,
      planCode: 'PLN_abc',
      reference: 'mlr-0123',
      callbackUrl: 'https://app.example.com/app/settings/billing?reference=mlr-0123',
      metadata: { organisationId: 'org-1', reference: 'mlr-0123' },
    });
    expect(out.authorizationUrl).toBe('https://checkout.paystack.com/x');
    expect(calls[0]!.url).toBe('https://api.paystack.co/transaction/initialize');
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe(
      `Bearer ${SECRET}`,
    );
    expect(calls[0]!.init.redirect).toBe('error');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      email: 'owner@example.com',
      amount: '24900',
      currency: 'ZAR',
      reference: 'mlr-0123',
      callback_url: 'https://app.example.com/app/settings/billing?reference=mlr-0123',
      plan: 'PLN_abc',
      metadata: JSON.stringify({ organisationId: 'org-1', reference: 'mlr-0123' }),
    });
  });

  it('refuses a payment page that is not https', async () => {
    const { fetch } = mockFetch([
      { status: 200, body: { status: true, data: { authorization_url: 'http://evil.example' } } },
    ]);
    const p = createPaystackProvider({ secretKey: SECRET, fetch });
    await expect(
      p.initializeCheckout({
        email: 'a@b.c',
        amountMinor: 1,
        planCode: null,
        reference: 'r',
        callbackUrl: 'https://x',
        metadata: {},
      }),
    ).rejects.toThrow(/no payment page/);
  });

  it('reads a verified transaction, keeping only reusable card authorizations', async () => {
    const data = {
      reference: 'mlr-1',
      status: 'success',
      amount: 24900,
      currency: 'ZAR',
      paid_at: '2026-12-25T10:00:00.000Z',
      metadata: JSON.stringify({ organisationId: 'org-1' }),
      customer: { customer_code: 'CUS_1', email: 'o@example.com' },
      authorization: { authorization_code: 'AUTH_1', reusable: true },
      plan_object: { plan_code: 'PLN_1' },
    };
    const { fetch, calls } = mockFetch([
      { status: 200, body: { status: true, data } },
      {
        status: 200,
        body: {
          status: true,
          data: { ...data, authorization: { authorization_code: 'AUTH_2', reusable: false } },
        },
      },
      { status: 404, body: { status: false, message: 'Transaction reference not found' } },
    ]);
    const p = createPaystackProvider({ secretKey: SECRET, fetch });
    expect(await p.verifyTransaction('mlr-1')).toEqual({
      reference: 'mlr-1',
      status: 'success',
      amountMinor: 24900,
      currency: 'ZAR',
      paidAt: '2026-12-25T10:00:00.000Z',
      customerCode: 'CUS_1',
      customerEmail: 'o@example.com',
      authorizationCode: 'AUTH_1',
      planCode: 'PLN_1',
      metadata: { organisationId: 'org-1' },
    });
    expect((await p.verifyTransaction('mlr-1'))!.authorizationCode).toBeNull();
    expect(await p.verifyTransaction('missing')).toBeNull();
    expect(calls[0]!.url).toBe('https://api.paystack.co/transaction/verify/mlr-1');
  });

  it('maps subscriptions, treating unknown statuses as needing attention', async () => {
    const { fetch } = mockFetch([
      {
        status: 200,
        body: {
          status: true,
          data: {
            subscription_code: 'SUB_1',
            status: 'non-renewing',
            plan: { plan_code: 'PLN_1' },
            customer: { customer_code: 'CUS_1' },
            email_token: 'tok',
            next_payment_date: '2027-01-25T00:00:00.000Z',
          },
        },
      },
      {
        status: 200,
        body: { status: true, data: { subscription_code: 'SUB_2', status: 'weird' } },
      },
    ]);
    const p = createPaystackProvider({ secretKey: SECRET, fetch });
    expect(await p.fetchSubscription('SUB_1')).toEqual({
      code: 'SUB_1',
      status: 'non-renewing',
      planCode: 'PLN_1',
      customerCode: 'CUS_1',
      emailToken: 'tok',
      nextPaymentDate: '2027-01-25T00:00:00.000Z',
      createdAt: null,
    });
    expect((await p.fetchSubscription('SUB_2'))!.status).toBe('attention');
  });

  it('marks outages as worth retrying and refusals as final, without echoing the request', async () => {
    const { fetch } = mockFetch([
      { status: 503, body: {} },
      { status: 400, body: { status: false, message: 'Subscription already inactive' } },
    ]);
    const p = createPaystackProvider({ secretKey: SECRET, fetch });
    const outage = await p.disableSubscription('SUB_1', 'tok').catch((e: unknown) => e);
    expect(outage).toBeInstanceOf(BillingProviderError);
    expect((outage as BillingProviderError).transient).toBe(true);
    const refusal = await p.disableSubscription('SUB_1', 'tok').catch((e: unknown) => e);
    expect((refusal as BillingProviderError).transient).toBe(false);
    expect((refusal as Error).message).toBe(
      'Paystack refused the request: Subscription already inactive',
    );
    const down = createPaystackProvider({
      secretKey: SECRET,
      fetch: (async () => {
        throw new TypeError('fetch failed');
      }) as unknown as typeof globalThis.fetch,
    });
    const err = await down.fetchSubscription('x').catch((e: unknown) => e);
    expect((err as BillingProviderError).transient).toBe(true);
  });
});

describe('webhook signatures', () => {
  const body = Buffer.from('{"event":"charge.success"}');
  const good = createHmac('sha512', SECRET).update(body).digest('hex');

  it('accepts the HMAC-SHA512 of the raw body and nothing else', () => {
    expect(hmacMatches(SECRET, body, good)).toBe(true);
    expect(hmacMatches(SECRET, body, good.toUpperCase())).toBe(true);
    expect(hmacMatches(SECRET, Buffer.from('{"event":"charge.success" }'), good)).toBe(false);
    expect(hmacMatches('sk_test_other', body, good)).toBe(false);
    expect(hmacMatches(SECRET, body, undefined)).toBe(false);
    expect(hmacMatches(SECRET, body, good.slice(0, 64))).toBe(false);
    expect(hmacMatches(SECRET, body, `${good.slice(0, 127)}z`)).toBe(false);
  });
});

describe('addMonth', () => {
  it('moves a calendar month on, ending short months on their last day', () => {
    expect(addMonth(new Date('2026-01-31T10:00:00Z')).toISOString()).toBe(
      '2026-02-28T10:00:00.000Z',
    );
    expect(addMonth(new Date('2028-01-31T10:00:00Z')).toISOString()).toBe(
      '2028-02-29T10:00:00.000Z',
    );
    expect(addMonth(new Date('2026-12-15T00:00:00Z')).toISOString()).toBe(
      '2027-01-15T00:00:00.000Z',
    );
  });
});
