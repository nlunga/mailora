/**
 * Payment providers (ADR-0016): Paystack in production, a fake for local
 * development, end-to-end tests and unit tests. The rest of billing talks to
 * this interface only.
 *
 * Paystack's response fields below follow its API documentation; the
 * published OpenAPI description does not describe responses. Items marked †
 * in ADR-0016 must be checked with test keys before going live.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export type ProviderName = 'paystack' | 'fake';

export interface VerifiedTransaction {
  reference: string;
  status: 'success' | 'failed' | 'abandoned' | 'pending';
  amountMinor: number;
  currency: string;
  paidAt: string | null;
  customerCode: string | null;
  customerEmail: string | null;
  /** A reusable card authorization, when the card can be charged again. */
  authorizationCode: string | null;
  planCode: string | null;
  metadata: Record<string, unknown>;
}

export type ProviderSubscriptionStatus =
  'active' | 'non-renewing' | 'attention' | 'completed' | 'cancelled';

export interface ProviderSubscription {
  code: string;
  status: ProviderSubscriptionStatus;
  planCode: string | null;
  customerCode: string | null;
  emailToken: string | null;
  nextPaymentDate: string | null;
  createdAt: string | null;
}

export interface CheckoutRequest {
  email: string;
  amountMinor: number;
  planCode: string | null;
  reference: string;
  callbackUrl: string;
  metadata: Record<string, string>;
}

export interface BillingProvider {
  readonly name: ProviderName;
  initializeCheckout(input: CheckoutRequest): Promise<{ authorizationUrl: string }>;
  /** Null when the provider does not know the reference. */
  verifyTransaction(reference: string): Promise<VerifiedTransaction | null>;
  fetchSubscription(code: string): Promise<ProviderSubscription | null>;
  /**
   * A customer's subscriptions, newest first (at most 10). A paid plan
   * checkout creates one, perhaps a little after the payment (†).
   */
  customerSubscriptions(customerCode: string): Promise<ProviderSubscription[]>;
  createSubscription(input: {
    customerCode: string;
    planCode: string;
    authorizationCode: string;
    startDate: string;
  }): Promise<ProviderSubscription>;
  disableSubscription(code: string, emailToken: string): Promise<void>;
  enableSubscription(code: string, emailToken: string): Promise<void>;
  /** A page where the customer updates the card. */
  manageLink(code: string): Promise<string>;
  /** Constant-time check of a webhook's signature over the raw body. */
  verifyWebhookSignature(rawBody: Buffer, signature: string | undefined): boolean;
}

export class BillingProviderError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    /** Worth retrying later (network trouble, 5xx, 429). */
    readonly transient: boolean,
  ) {
    super(message);
    this.name = 'BillingProviderError';
  }
}

// ---- Paystack ------------------------------------------------------------------

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

const SUBSCRIPTION_STATUSES = new Set<ProviderSubscriptionStatus>([
  'active',
  'non-renewing',
  'attention',
  'completed',
  'cancelled',
]);

function toSubscription(data: Json): ProviderSubscription | null {
  const code = str(data.subscription_code);
  if (!code) return null;
  const status = str(data.status) as ProviderSubscriptionStatus | null;
  return {
    code,
    status: status && SUBSCRIPTION_STATUSES.has(status) ? status : 'attention',
    planCode: str(obj(data.plan).plan_code) ?? str(data.plan),
    customerCode: str(obj(data.customer).customer_code) ?? str(data.customer),
    emailToken: str(data.email_token),
    nextPaymentDate: str(data.next_payment_date),
    createdAt: str(data.createdAt) ?? str(data.created_at),
  };
}

function parseMetadata(v: unknown): Record<string, unknown> {
  if (typeof v === 'string') {
    try {
      return obj(JSON.parse(v));
    } catch {
      return {};
    }
  }
  return obj(v);
}

export interface PaystackOptions {
  secretKey: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export function createPaystackProvider(options: PaystackOptions): BillingProvider {
  const base = (options.baseUrl ?? 'https://api.paystack.co').replace(/\/$/, '');
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;

  async function call(method: 'GET' | 'POST', path: string, body?: Json): Promise<Json | null> {
    let res: Response;
    try {
      res = await doFetch(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${options.secretKey}`,
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new BillingProviderError(
        `Paystack could not be reached: ${(err as Error).name}`,
        null,
        true,
      );
    }
    if (res.status === 404) return null;
    const text = await res.text();
    let json: Json = {};
    try {
      json = obj(JSON.parse(text));
    } catch {
      json = {};
    }
    if (!res.ok || json.status !== true) {
      // Paystack's message only: never the request (it may hold an email).
      const message = str(json.message)?.slice(0, 200) ?? `HTTP ${res.status}`;
      throw new BillingProviderError(
        `Paystack refused the request: ${message}`,
        res.status,
        res.status >= 500 || res.status === 429,
      );
    }
    return json;
  }

  return {
    name: 'paystack',
    async initializeCheckout(input) {
      const json = await call('POST', '/transaction/initialize', {
        email: input.email,
        // An integer in the currency's smallest unit; metadata an object (AUD-250,
        // checked against Paystack's OpenAPI description).
        amount: input.amountMinor,
        currency: 'ZAR',
        reference: input.reference,
        callback_url: input.callbackUrl,
        ...(input.planCode ? { plan: input.planCode } : {}),
        metadata: input.metadata,
      });
      const url = str(obj(json?.data).authorization_url);
      if (!url || !url.startsWith('https://')) {
        throw new BillingProviderError('Paystack returned no payment page.', null, false);
      }
      return { authorizationUrl: url };
    },
    async verifyTransaction(reference) {
      const json = await call('GET', `/transaction/verify/${encodeURIComponent(reference)}`);
      if (!json) return null;
      const data = obj(json.data);
      const status = str(data.status);
      const auth = obj(data.authorization);
      return {
        reference: str(data.reference) ?? '',
        status:
          status === 'success' || status === 'failed' || status === 'abandoned'
            ? status
            : 'pending',
        amountMinor: num(data.amount),
        currency: str(data.currency) ?? '',
        paidAt: str(data.paid_at) ?? str(data.paidAt),
        customerCode: str(obj(data.customer).customer_code),
        customerEmail: str(obj(data.customer).email),
        authorizationCode: auth.reusable === true ? str(auth.authorization_code) : null,
        planCode: str(obj(data.plan_object).plan_code) ?? str(data.plan),
        metadata: parseMetadata(data.metadata),
      };
    },
    async fetchSubscription(code) {
      const json = await call('GET', `/subscription/${encodeURIComponent(code)}`);
      return json ? toSubscription(obj(json.data)) : null;
    },
    async customerSubscriptions(customerCode) {
      // The customer record lists its subscriptions (†); each is fetched for
      // its full details, since the embedded copies may leave fields out.
      const json = await call('GET', `/customer/${encodeURIComponent(customerCode)}`);
      const listed = Array.isArray(obj(json?.data).subscriptions)
        ? (obj(json?.data).subscriptions as unknown[])
        : [];
      const codes = listed
        .map((s) => obj(s))
        .sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')))
        .map((s) => str(s.subscription_code))
        .filter((c): c is string => c !== null)
        .slice(0, 10);
      const subs: ProviderSubscription[] = [];
      for (const code of codes) {
        const sub = await this.fetchSubscription(code);
        if (sub) subs.push(sub);
      }
      return subs;
    },
    async createSubscription(input) {
      const json = await call('POST', '/subscription', {
        customer: input.customerCode,
        plan: input.planCode,
        authorization: input.authorizationCode,
        start_date: input.startDate,
      });
      const sub = toSubscription(obj(json?.data));
      if (!sub) throw new BillingProviderError('Paystack returned no subscription.', null, false);
      return sub;
    },
    async disableSubscription(code, token) {
      await call('POST', '/subscription/disable', { code, token });
    },
    async enableSubscription(code, token) {
      await call('POST', '/subscription/enable', { code, token });
    },
    async manageLink(code) {
      const json = await call('GET', `/subscription/${encodeURIComponent(code)}/manage/link`);
      const link = str(obj(json?.data).link);
      if (!link || !link.startsWith('https://')) {
        throw new BillingProviderError('Paystack returned no card update page.', null, false);
      }
      return link;
    },
    verifyWebhookSignature(rawBody, signature) {
      return hmacMatches(options.secretKey, rawBody, signature);
    },
  };
}

/** HMAC-SHA512 of the raw body with the secret key, compared in constant time. */
export function hmacMatches(secret: string, rawBody: Buffer, signature: string | undefined) {
  if (!signature || !/^[0-9a-f]{128}$/i.test(signature)) return false;
  const expected = createHmac('sha512', secret).update(rawBody).digest();
  const given = Buffer.from(signature, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

// ---- Fake ----------------------------------------------------------------------

/**
 * Stands in for Paystack: checkout goes to a page in the app that approves or
 * declines the payment. State lives in this process; tests can script it.
 * Never used in production (the configuration refuses it).
 */
export class FakeBillingProvider implements BillingProvider {
  readonly name = 'fake' as const;
  readonly transactions = new Map<string, VerifiedTransaction>();
  readonly subscriptions = new Map<string, ProviderSubscription>();
  readonly calls: Array<{ op: string; arg: unknown }> = [];
  /** Make the next calls fail, for tests. */
  failNext: BillingProviderError | null = null;
  /** Fail only the next call of this operation, for tests. */
  failOp: { op: string; error: BillingProviderError } | null = null;
  /**
   * Hold back the subscription a payment creates until `releaseSubscriptions`,
   * as Paystack may create it a little after the charge (tests).
   */
  holdSubscriptions = false;
  private readonly held: ProviderSubscription[] = [];
  readonly webhookSecret: string;

  constructor(
    private readonly appOrigin: string,
    webhookSecret = 'fake-paystack-secret',
  ) {
    this.webhookSecret = webhookSecret;
  }

  private check(op: string, arg: unknown) {
    this.calls.push({ op, arg });
    if (this.failOp?.op === op) {
      const { error } = this.failOp;
      this.failOp = null;
      throw error;
    }
    const err = this.failNext;
    if (err) {
      this.failNext = null;
      throw err;
    }
  }

  async initializeCheckout(input: CheckoutRequest) {
    this.check('initializeCheckout', { reference: input.reference, planCode: input.planCode });
    this.transactions.set(input.reference, {
      reference: input.reference,
      status: 'pending',
      amountMinor: input.amountMinor,
      currency: 'ZAR',
      paidAt: null,
      customerCode: this.customerFor(input.email),
      customerEmail: input.email,
      authorizationCode: null,
      planCode: input.planCode,
      metadata: input.metadata,
    });
    return {
      authorizationUrl: `${this.appOrigin}/app/settings/billing/fake-checkout?reference=${encodeURIComponent(input.reference)}`,
    };
  }

  private readonly customers = new Map<string, string>();
  /** One customer per email, as Paystack does. */
  customerFor(email: string): string {
    let code = this.customers.get(email);
    if (!code) {
      code = `CUS_fake_${randomBytes(4).toString('hex')}`;
      this.customers.set(email, code);
    }
    return code;
  }

  /** The subscriptions held back by `holdSubscriptions`, created now. */
  releaseSubscriptions(): ProviderSubscription[] {
    const out = this.held.splice(0);
    for (const sub of out) this.subscriptions.set(sub.code, sub);
    return out;
  }

  /**
   * What the fake payment page does: approve or decline. Approving a plan
   * payment creates its subscription, as Paystack does; a declined attempt
   * can be retried on the same reference (`allowRetry`).
   */
  settle(
    reference: string,
    outcome: 'success' | 'failed' | 'abandoned',
    allowRetry = false,
  ): boolean {
    const t = this.transactions.get(reference);
    if (!t || (t.status !== 'pending' && !(allowRetry && t.status !== 'success'))) return false;
    if (outcome === 'success' && t.planCode) {
      const now = new Date();
      const sub: ProviderSubscription = {
        code: `SUB_fake_${randomBytes(6).toString('hex')}`,
        status: 'active',
        planCode: t.planCode,
        customerCode: t.customerCode,
        emailToken: `tok_${randomBytes(6).toString('hex')}`,
        nextPaymentDate: addMonth(now).toISOString(),
        createdAt: now.toISOString(),
      };
      if (this.holdSubscriptions) this.held.push(sub);
      else this.subscriptions.set(sub.code, sub);
    }
    this.transactions.set(reference, {
      ...t,
      status: outcome,
      paidAt: outcome === 'success' ? new Date().toISOString() : null,
      authorizationCode:
        outcome === 'success' ? `AUTH_fake_${randomBytes(4).toString('hex')}` : null,
    });
    return true;
  }

  async verifyTransaction(reference: string) {
    this.check('verifyTransaction', reference);
    return this.transactions.get(reference) ?? null;
  }

  async fetchSubscription(code: string) {
    this.check('fetchSubscription', code);
    return this.subscriptions.get(code) ?? null;
  }

  async customerSubscriptions(customerCode: string) {
    this.check('customerSubscriptions', customerCode);
    return [...this.subscriptions.values()]
      .filter((s) => s.customerCode === customerCode)
      .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))
      .slice(0, 10);
  }

  async createSubscription(input: {
    customerCode: string;
    planCode: string;
    authorizationCode: string;
    startDate: string;
  }) {
    this.check('createSubscription', input);
    const sub: ProviderSubscription = {
      code: `SUB_fake_${randomBytes(6).toString('hex')}`,
      status: 'active',
      planCode: input.planCode,
      customerCode: input.customerCode,
      emailToken: `tok_${randomBytes(6).toString('hex')}`,
      nextPaymentDate: input.startDate,
      createdAt: new Date().toISOString(),
    };
    this.subscriptions.set(sub.code, sub);
    return sub;
  }

  async disableSubscription(code: string, emailToken: string) {
    this.check('disableSubscription', { code, emailToken });
    const sub = this.subscriptions.get(code);
    if (sub) this.subscriptions.set(code, { ...sub, status: 'non-renewing' });
  }

  async enableSubscription(code: string, emailToken: string) {
    this.check('enableSubscription', { code, emailToken });
    const sub = this.subscriptions.get(code);
    if (sub) this.subscriptions.set(code, { ...sub, status: 'active' });
  }

  async manageLink(code: string) {
    this.check('manageLink', code);
    return `${this.appOrigin}/app/settings/billing?card=updated`;
  }

  verifyWebhookSignature(rawBody: Buffer, signature: string | undefined) {
    return hmacMatches(this.webhookSecret, rawBody, signature);
  }
}

/** One calendar month later (the 31st becomes the last day of a shorter month). */
export function addMonth(from: Date): Date {
  const d = new Date(from);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + 1);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d;
}
