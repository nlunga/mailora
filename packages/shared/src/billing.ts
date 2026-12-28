/**
 * Billing, plans and plan limits (ADR-0016). Plans and their limits live in
 * the database; this module only names them, describes the shapes the API
 * returns, and holds the calculations both sides share.
 */
import { z } from 'zod';
import { emailSchema } from './schemas/auth.js';

export const PLAN_KEYS = ['free', 'starter', 'professional', 'business', 'enterprise'] as const;
export type PlanKey = (typeof PLAN_KEYS)[number];

/** Every limit a plan sets. `null` in a plan means no limit. */
export const LIMIT_KEYS = [
  'contacts',
  'monthlyEmails',
  'users',
  'audiences',
  'automations',
  'integrations',
  'monthlyApiRequests',
  'imageStorageMb',
] as const;
export type LimitKey = (typeof LIMIT_KEYS)[number];
export type PlanLimits = Record<LimitKey, number | null>;

export const LIMIT_LABELS: Record<LimitKey, string> = {
  contacts: 'Contacts',
  monthlyEmails: 'Emails this month',
  users: 'Users',
  audiences: 'Audiences',
  automations: 'Automations',
  integrations: 'Integrations (API keys and webhooks)',
  monthlyApiRequests: 'API requests this month',
  imageStorageMb: 'Image storage (MB)',
};

export const planLimitsSchema = z.object(
  Object.fromEntries(LIMIT_KEYS.map((k) => [k, z.number().int().min(0).nullable()])) as Record<
    LimitKey,
    z.ZodNullable<z.ZodNumber>
  >,
);

export const BILLING_SETTINGS = {
  currency: 'ZAR',
  /** Days a plan is kept after a failed renewal before Free limits apply. */
  graceDays: 7,
  /** An active plan is honoured this long past its period end while the renewal arrives. */
  renewalLeewayHours: 48,
  /** Usage warnings are sent at these shares of a limit, once a month each. */
  warnAt: [0.8, 1] as const,
  /** Billing events (webhook bodies) are kept this long. */
  eventRetentionDays: 90,
} as const;

export const PLAN_SUBSCRIPTION_STATUSES = [
  'active',
  'non_renewing',
  'past_due',
  'cancelled',
] as const;
export type PlanSubscriptionStatus = (typeof PLAN_SUBSCRIPTION_STATUSES)[number];

export const PLAN_SUBSCRIPTION_STATUS_LABELS: Record<PlanSubscriptionStatus, string> = {
  active: 'Active',
  non_renewing: 'Cancelled at the end of the period',
  past_due: 'Payment failed',
  cancelled: 'Ended',
};

export interface PlanSummary {
  key: PlanKey;
  name: string;
  /** Monthly price in cents (ZAR). */
  priceMinor: number;
  currency: string;
  /** Bought in the app; Enterprise is agreed and assigned. */
  selfServe: boolean;
  limits: PlanLimits;
}

/** The plans anyone can sign up for, as the public home page shows them. */
export interface PublicPlans {
  plans: PlanSummary[];
  /** Prices include VAT. */
  vatIncluded: boolean;
}

export interface SubscriptionInput {
  planKey: PlanKey;
  status: PlanSubscriptionStatus;
  currentPeriodEnd: string | null;
  graceUntil: string | null;
}

/**
 * Which plan's limits apply now (ADR-0016): the subscribed plan while it is
 * active or cancelled-but-paid-up, or within the grace after a failed
 * payment; otherwise Free. Nothing here deletes anything.
 */
export function effectivePlanKey(sub: SubscriptionInput | null, now = Date.now()): PlanKey {
  if (!sub) return 'free';
  const until = (iso: string | null) => (iso ? Date.parse(iso) : Number.NaN);
  switch (sub.status) {
    case 'active':
      // Enterprise and other assigned plans may have no period end.
      return sub.currentPeriodEnd === null ||
        until(sub.currentPeriodEnd) + BILLING_SETTINGS.renewalLeewayHours * 3_600_000 > now
        ? sub.planKey
        : 'free';
    case 'non_renewing':
      return until(sub.currentPeriodEnd) > now ? sub.planKey : 'free';
    case 'past_due':
      return until(sub.graceUntil) > now ? sub.planKey : 'free';
    case 'cancelled':
      return 'free';
  }
}

export type Usage = Record<LimitKey, number>;

export interface UsageMeter {
  key: LimitKey;
  used: number;
  limit: number | null;
  /** 0–1 share of the limit used, or null without a limit. */
  share: number | null;
  over: boolean;
}

export function usageMeters(usage: Usage, limits: PlanLimits): UsageMeter[] {
  return LIMIT_KEYS.map((key) => {
    const limit = limits[key];
    const used = usage[key];
    return {
      key,
      used,
      limit,
      share: limit === null ? null : limit === 0 ? (used > 0 ? 1 : 0) : Math.min(used / limit, 1),
      over: limit !== null && used > limit,
    };
  });
}

/** How many more of something fit: Infinity without a limit, never below 0. */
export function remaining(limit: number | null, used: number): number {
  return limit === null ? Number.POSITIVE_INFINITY : Math.max(0, limit - used);
}

/**
 * VAT inside a VAT-inclusive price, in cents, rounded half up (ADR-0016).
 * A rate of 0 means the seller is not VAT registered.
 */
export function vatIncluded(
  totalMinor: number,
  rate: number,
): { netMinor: number; vatMinor: number } {
  if (rate <= 0) return { netMinor: totalMinor, vatMinor: 0 };
  const vatMinor = Math.round((totalMinor * rate) / (1 + rate));
  return { netMinor: totalMinor - vatMinor, vatMinor };
}

/** "R 1 799,00"-style money for ZAR cents (en-ZA). */
export function formatRand(minor: number, locale = 'en-ZA'): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency: 'ZAR' }).format(minor / 100);
}

/** First day of the calendar month (UTC) containing `at`, as YYYY-MM-DD. */
export function usagePeriod(at = new Date()): string {
  return `${at.getUTCFullYear()}-${String(at.getUTCMonth() + 1).padStart(2, '0')}-01`;
}

/** The first moment of the next calendar month (UTC). */
export function nextUsagePeriodStart(at = new Date()): Date {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1));
}

// ---- Requests and answers ----------------------------------------------------

export const checkoutSchema = z.object({ planKey: z.enum(PLAN_KEYS) });
export type CheckoutInput = z.infer<typeof checkoutSchema>;

export const changePlanSchema = z.object({ planKey: z.enum(PLAN_KEYS) });

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .default(null);

export const billingProfileSchema = z.object({
  legalName: optionalText(200),
  address: optionalText(500),
  vatNumber: optionalText(40),
  /** Where billing emails go besides the owners. */
  billingEmail: z
    .union([z.literal(''), emailSchema])
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .default(null),
});
export type BillingProfileInput = z.input<typeof billingProfileSchema>;
export type BillingProfile = z.output<typeof billingProfileSchema>;

export interface BillingOverview {
  plan: PlanSummary;
  /** The plan paid for, when it differs from the one that applies now. */
  subscribedPlanKey: PlanKey | null;
  status: PlanSubscriptionStatus | null;
  currentPeriodEnd: string | null;
  graceUntil: string | null;
  pendingPlanKey: PlanKey | null;
  provider: 'paystack' | 'fake' | null;
  meters: UsageMeter[];
  /** When monthly counts start again. */
  usageResetsAt: string;
  plans: PlanSummary[];
  profile: BillingProfile;
  vatRate: number;
}

export interface CheckoutStarted {
  reference: string;
  /** Paystack's payment page (or the fake one in development). */
  authorizationUrl: string;
}

export const INVOICE_STATUSES = ['paid', 'failed'] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export interface InvoiceSummary {
  id: string;
  number: string;
  planKey: PlanKey;
  planName: string;
  periodStart: string | null;
  periodEnd: string | null;
  totalMinor: number;
  vatMinor: number;
  currency: string;
  status: InvoiceStatus;
  createdAt: string;
  paidAt: string | null;
}

export interface InvoiceDetail extends InvoiceSummary {
  netMinor: number;
  vatRate: number;
  reference: string | null;
  seller: { name: string; address: string | null; vatNumber: string | null; email: string | null };
  buyer: { name: string; address: string | null; vatNumber: string | null };
}

/** `details` of a 402 PLAN_LIMIT error. */
export interface PlanLimitDetails {
  limit: LimitKey;
  allowed: number;
  planKey: PlanKey;
}
