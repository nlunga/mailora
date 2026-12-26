/**
 * What an organisation's plan allows, and what it uses (ADR-0016). Every
 * plan-limit check goes through here; nothing else names a limit.
 */
import { sql } from 'drizzle-orm';
import {
  BILLING_SETTINGS,
  effectivePlanKey,
  planLimitsSchema,
  usagePeriod,
  type LimitKey,
  type PlanKey,
  type PlanLimitDetails,
  type PlanLimits,
  type PlanSubscriptionStatus,
  type PlanSummary,
  type Usage,
} from '@mailora/shared';
import type { Transaction } from '../../db/client.js';
import { AppError } from '../../lib/errors.js';
import { lockForLimit } from '../contacts/service.js';

type PlanRow = {
  key: string;
  name: string;
  price_minor: number;
  currency: string;
  self_serve: boolean;
  paystack_plan_code: string | null;
  limits: unknown;
};

export interface PlanRecord extends PlanSummary {
  paystackPlanCode: string | null;
}

function toPlan(row: PlanRow): PlanRecord {
  return {
    key: row.key as PlanKey,
    name: row.name,
    priceMinor: row.price_minor,
    currency: row.currency,
    selfServe: row.self_serve,
    paystackPlanCode: row.paystack_plan_code,
    // A malformed row must not lift every limit: parse, and fail loudly.
    limits: planLimitsSchema.parse(row.limits) as PlanLimits,
  };
}

export async function loadPlans(tx: Transaction): Promise<PlanRecord[]> {
  const rows = (
    await tx.execute<PlanRow>(sql`
      select key, name, price_minor, currency, self_serve, paystack_plan_code, limits
      from plans order by sort_order, key`)
  ).rows;
  return rows.map(toPlan);
}

export async function loadPlan(tx: Transaction, key: string): Promise<PlanRecord | null> {
  const [row] = (
    await tx.execute<PlanRow>(sql`
      select key, name, price_minor, currency, self_serve, paystack_plan_code, limits
      from plans where key = ${key}`)
  ).rows;
  return row ? toPlan(row) : null;
}

export type SubscriptionRow = {
  plan_key: string;
  status: PlanSubscriptionStatus;
  provider: 'paystack' | 'fake' | 'manual';
  provider_customer_code: string | null;
  provider_subscription_code: string | null;
  provider_email_token: string | null;
  provider_authorization_enc: string | null;
  current_period_end: Date | null;
  pending_plan_key: string | null;
  pending_subscription_code: string | null;
  pending_email_token: string | null;
  grace_until: Date | null;
  checkout_paid_at: Date | null;
};

export async function loadSubscription(
  tx: Transaction,
  organisationId: string,
  options: { forUpdate?: boolean } = {},
): Promise<SubscriptionRow | null> {
  const [row] = (
    await tx.execute<SubscriptionRow>(sql`
      select plan_key, status, provider, provider_customer_code, provider_subscription_code,
             provider_email_token, provider_authorization_enc, current_period_end,
             pending_plan_key, pending_subscription_code, pending_email_token, grace_until,
             checkout_paid_at
      from organisation_subscriptions where organisation_id = ${organisationId}
      ${options.forUpdate ? sql`for update` : sql``}`)
  ).rows;
  return row ?? null;
}

const iso = (d: Date | string | null) => (d === null ? null : new Date(d).toISOString());

export interface Entitlements {
  plan: PlanRecord;
  subscription: SubscriptionRow | null;
}

/** The plan whose limits apply now, and the subscription behind it. */
export async function entitlements(tx: Transaction, organisationId: string): Promise<Entitlements> {
  const subscription = await loadSubscription(tx, organisationId);
  const key = effectivePlanKey(
    subscription
      ? {
          planKey: subscription.plan_key as PlanKey,
          status: subscription.status,
          currentPeriodEnd: iso(subscription.current_period_end),
          graceUntil: iso(subscription.grace_until),
        }
      : null,
  );
  const plan = (await loadPlan(tx, key)) ?? (await loadPlan(tx, 'free'));
  if (!plan) throw new Error('The free plan is missing from the plans table.');
  return { plan, subscription };
}

export async function limitOf(
  tx: Transaction,
  organisationId: string,
  key: LimitKey,
): Promise<{ limit: number | null; plan: PlanRecord }> {
  const { plan } = await entitlements(tx, organisationId);
  return { limit: plan.limits[key], plan };
}

/**
 * How many there are now. `cap` bounds the count (a limit + 1 is enough to
 * decide), so a large organisation is never counted in full on a write.
 */
export async function countUsage(
  tx: Transaction,
  organisationId: string,
  key: LimitKey,
  cap?: number,
): Promise<number> {
  const bounded = (from: ReturnType<typeof sql>) =>
    cap === undefined
      ? sql`select count(*)::int as n from (${from}) s`
      : sql`select count(*)::int as n from (${from} limit ${cap}) s`;
  const one = async (query: ReturnType<typeof sql>) =>
    ((await tx.execute<{ n: number }>(query)).rows[0]?.n ?? 0) as number;
  const period = usagePeriod();
  switch (key) {
    case 'contacts':
      return one(bounded(sql`select 1 from contacts where organisation_id = ${organisationId}`));
    case 'users': {
      const members = await one(
        sql`select count(*)::int as n from memberships where organisation_id = ${organisationId}`,
      );
      const pending = await one(sql`
        select count(*)::int as n from invitations
        where organisation_id = ${organisationId} and accepted_at is null
          and revoked_at is null and expires_at > now()`);
      return members + pending;
    }
    case 'audiences':
      return one(
        sql`select count(*)::int as n from audiences where organisation_id = ${organisationId}`,
      );
    case 'automations':
      return one(
        sql`select count(*)::int as n from automations where organisation_id = ${organisationId}`,
      );
    case 'integrations': {
      const keys = await one(sql`
        select count(*)::int as n from api_keys
        where organisation_id = ${organisationId} and revoked_at is null
          and (expires_at is null or expires_at > now())`);
      const hooks = await one(
        sql`select count(*)::int as n from webhook_endpoints where organisation_id = ${organisationId}`,
      );
      return keys + hooks;
    }
    case 'monthlyEmails':
      return one(sql`
        select coalesce(max(emails_sent), 0)::int as n from organisation_usage
        where organisation_id = ${organisationId} and period = ${period}`);
    case 'monthlyApiRequests':
      return one(sql`
        select coalesce(max(requests), 0)::int as n from organisation_api_usage
        where organisation_id = ${organisationId} and period = ${period}`);
  }
}

export async function currentUsage(tx: Transaction, organisationId: string): Promise<Usage> {
  const [contacts, users, audiences, automations, integrations, monthlyEmails, monthlyApiRequests] =
    [
      await countUsage(tx, organisationId, 'contacts'),
      await countUsage(tx, organisationId, 'users'),
      await countUsage(tx, organisationId, 'audiences'),
      await countUsage(tx, organisationId, 'automations'),
      await countUsage(tx, organisationId, 'integrations'),
      await countUsage(tx, organisationId, 'monthlyEmails'),
      await countUsage(tx, organisationId, 'monthlyApiRequests'),
    ];
  return {
    contacts,
    users,
    audiences,
    automations,
    integrations,
    monthlyEmails,
    monthlyApiRequests,
  };
}

const NOUNS: Record<LimitKey, string> = {
  contacts: 'contacts',
  monthlyEmails: 'emails a month',
  users: 'users (members and pending invitations)',
  audiences: 'audiences',
  automations: 'automations',
  integrations: 'integrations (API keys and webhook endpoints together)',
  monthlyApiRequests: 'API requests a month',
};

export function planLimitError(key: LimitKey, allowed: number, plan: PlanRecord): AppError {
  const details: PlanLimitDetails = { limit: key, allowed, planKey: plan.key };
  return new AppError(
    402,
    'PLAN_LIMIT',
    allowed === 0
      ? `The ${plan.name} plan does not include ${NOUNS[key]}. Upgrade under Settings → Billing.`
      : `The ${plan.name} plan allows ${allowed.toLocaleString('en-ZA')} ${NOUNS[key]}. Upgrade under Settings → Billing to add more.`,
    undefined,
    { ...details },
  );
}

/**
 * Room for `adding` more of a counted thing (contacts, users, audiences,
 * automations, integrations). Serialised per organisation and limit, so
 * parallel creates cannot overshoot. Throws 402 PLAN_LIMIT when full.
 */
export async function assertRoomFor(
  tx: Transaction,
  organisationId: string,
  key: Exclude<LimitKey, 'monthlyEmails' | 'monthlyApiRequests'>,
  adding = 1,
): Promise<void> {
  const room = await roomFor(tx, organisationId, key);
  if (room.available < adding) throw planLimitError(key, room.limit ?? 0, room.plan);
}

/**
 * How many more fit (Infinity without a limit), taking the same lock as
 * `assertRoomFor`. Imports use it to take what fits and refuse the rest.
 */
export async function roomFor(
  tx: Transaction,
  organisationId: string,
  key: Exclude<LimitKey, 'monthlyEmails' | 'monthlyApiRequests'>,
): Promise<{ available: number; used: number; limit: number | null; plan: PlanRecord }> {
  const { limit, plan } = await limitOf(tx, organisationId, key);
  if (limit === null) return { available: Number.POSITIVE_INFINITY, used: 0, limit, plan };
  await lockForLimit(tx, organisationId, `plan:${key}`);
  const used = await countUsage(tx, organisationId, key, limit + 1);
  return { available: Math.max(0, limit - used), used, limit, plan };
}

/**
 * Note a crossing of a warning level (80%, 100%) for this month, once per
 * level; the billing tick emails the owners. Same transaction as the change.
 */
export async function noteUsageLevel(
  tx: Transaction,
  organisationId: string,
  key: 'contacts' | 'monthlyEmails',
  used: number,
  limit: number | null,
): Promise<void> {
  if (limit === null || limit === 0) return;
  const levels = BILLING_SETTINGS.warnAt
    .filter((share) => used >= Math.ceil(limit * share))
    .map((share) => `${key}:${Math.round(share * 100)}`);
  if (levels.length === 0) return;
  // Only the highest level crossed is sent; lower ones are marked as done.
  const highest = levels[levels.length - 1] as string;
  await tx.execute(sql`
    insert into organisation_usage (organisation_id, period, warned, notify)
    values (${organisationId}, ${usagePeriod()},
            array[${sql.join(
              levels.map((l) => sql`${l}`),
              sql`, `,
            )}]::text[], array[${highest}]::text[])
    on conflict (organisation_id, period) do update
    set notify = case
          when ${highest} = any(organisation_usage.warned) then organisation_usage.notify
          else array(select distinct unnest(organisation_usage.notify || excluded.notify))
        end,
        warned = array(select distinct unnest(organisation_usage.warned || excluded.warned))`);
}

/**
 * Room for up to `wanted` new contacts: how many may be created now (all of
 * them without a limit). Holds the organisation's contact-limit lock until
 * the transaction ends and notes the 80% and 100% warnings.
 */
export async function reserveContacts(
  tx: Transaction,
  organisationId: string,
  wanted: number,
): Promise<{ allowed: number; limit: number | null; plan: PlanRecord }> {
  const room = await roomFor(tx, organisationId, 'contacts');
  const allowed = Math.min(wanted, room.available);
  if (room.limit !== null && allowed > 0) {
    await noteUsageLevel(tx, organisationId, 'contacts', room.used + allowed, room.limit);
  }
  return { allowed, limit: room.limit, plan: room.plan };
}

/**
 * Accepting an invitation (ADR-0016): room for one more member. Pending
 * invitations were counted when they were sent, so only members count here.
 */
export async function assertRoomForMember(tx: Transaction, organisationId: string): Promise<void> {
  const { limit, plan } = await limitOf(tx, organisationId, 'users');
  if (limit === null) return;
  await lockForLimit(tx, organisationId, 'plan:users');
  const [row] = (
    await tx.execute<{ n: number }>(
      sql`select count(*)::int as n from memberships where organisation_id = ${organisationId}`,
    )
  ).rows;
  if ((row?.n ?? 0) >= limit) throw planLimitError('users', limit, plan);
}
