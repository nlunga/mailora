/**
 * Subscriptions, checkout, plan changes and provider events (ADR-0016).
 *
 * Provider calls never run inside a database transaction. State is re-read
 * and locked after each call, so a change made meanwhile is noticed.
 * Webhooks are never trusted on their own: the provider's API is read again.
 */
import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { BILLING_SETTINGS, vatIncluded, type CheckoutStarted, type PlanKey } from '@mailora/shared';
import type { Database, Transaction } from '../../db/client.js';
import { withTenant } from '../../db/tenant.js';
import { QUEUES, type JobSender, type PlatformEmailJob } from '../../jobs/queue.js';
import { transactionExecutor } from '../../jobs/tx-executor.js';
import { recordAudit } from '../../lib/audit.js';
import { AppError } from '../../lib/errors.js';
import type { SecretBox } from '../../lib/secret-box.js';
import {
  entitlements,
  loadPlan,
  loadPlans,
  loadSubscription,
  type PlanRecord,
} from './entitlements.js';
import {
  addMonth,
  BillingProviderError,
  type BillingProvider,
  type ProviderSubscription,
  type VerifiedTransaction,
} from './provider.js';

export interface SellerDetails {
  name: string;
  address: string | null;
  vatNumber: string | null;
  email: string | null;
}

export interface BillingDeps {
  provider: BillingProvider;
  secretBox: SecretBox;
  appOrigin: string;
  /** VAT rate included in prices, e.g. 0.15; 0 when not VAT registered. */
  vatRate: number;
  seller: SellerDetails;
  /** Queues billing emails in the same transaction (absent in some tests). */
  jobs?: JobSender;
  log: { warn: (obj: object, msg: string) => void; error: (obj: object, msg: string) => void };
}

export const authorizationContext = (organisationId: string) =>
  `billing-authorization:${organisationId}`;

/** The plan code the provider knows a plan by. */
export function providerPlanCode(deps: BillingDeps, plan: PlanRecord): string | null {
  if (deps.provider.name === 'fake') return `PLN_fake_${plan.key}`;
  return plan.paystackPlanCode;
}

function planByCode(deps: BillingDeps, plans: PlanRecord[], code: string | null) {
  return code ? (plans.find((p) => providerPlanCode(deps, p) === code) ?? null) : null;
}

const providerDown = () =>
  new AppError(
    502,
    'PAYMENT_PROVIDER_ERROR',
    'The payment provider could not be reached. Nothing was charged. Try again in a few minutes.',
  );

async function enqueueEmail(deps: BillingDeps, tx: Transaction, job: PlatformEmailJob) {
  if (!deps.jobs) return;
  await deps.jobs.send(QUEUES.platformEmail.name, job, { db: transactionExecutor(tx) });
}

// ---- Checkout ------------------------------------------------------------------

export async function startCheckout(
  deps: BillingDeps,
  db: Database,
  actor: { organisationId: string; userId: string; email: string; ipAddress: string | null },
  planKey: PlanKey,
): Promise<CheckoutStarted> {
  const { organisationId, userId } = actor;
  const prepared = await withTenant(db, { organisationId, userId }, async (tx) => {
    const plan = await loadPlan(tx, planKey);
    if (!plan || !plan.selfServe || plan.priceMinor <= 0) {
      throw new AppError(
        400,
        'PLAN_NOT_AVAILABLE',
        'This plan cannot be bought here. For Enterprise, contact us.',
      );
    }
    const code = providerPlanCode(deps, plan);
    if (!code) {
      throw new AppError(
        503,
        'BILLING_NOT_READY',
        'This plan is not set up for payment yet. Try again later.',
      );
    }
    const { plan: current, subscription } = await entitlements(tx, organisationId);
    if (subscription && current.key === planKey) {
      throw new AppError(
        409,
        'ALREADY_ON_PLAN',
        subscription.status === 'non_renewing'
          ? 'You are already on this plan until the end of the period. Use “Keep my plan” to continue it.'
          : subscription.status === 'past_due'
            ? 'You are already on this plan; the last payment failed. Update your card instead.'
            : 'You are already on this plan.',
      );
    }
    if (current.key !== 'free' && plan.priceMinor < current.priceMinor) {
      throw new AppError(
        409,
        'USE_CHANGE_PLAN',
        'To move to a cheaper plan, use “Change plan”: it applies at the end of the paid month.',
      );
    }
    const reference = `mlr-${randomBytes(12).toString('hex')}`;
    await tx.execute(sql`
      insert into billing_checkouts
        (organisation_id, reference, plan_key, amount_minor, provider, created_by)
      values (${organisationId}, ${reference}, ${plan.key}, ${plan.priceMinor},
              ${deps.provider.name}, ${userId})`);
    await recordAudit(tx, {
      organisationId,
      actorUserId: userId,
      action: 'billing.checkout_started',
      targetType: 'plan',
      metadata: { planKey: plan.key, amountMinor: plan.priceMinor },
      ipAddress: actor.ipAddress,
    });
    return { reference, code, amountMinor: plan.priceMinor };
  });

  try {
    const { authorizationUrl } = await deps.provider.initializeCheckout({
      email: actor.email,
      amountMinor: prepared.amountMinor,
      planCode: prepared.code,
      reference: prepared.reference,
      callbackUrl: `${deps.appOrigin}/app/settings/billing?reference=${prepared.reference}`,
      metadata: { organisationId, reference: prepared.reference },
    });
    return { reference: prepared.reference, authorizationUrl };
  } catch (err) {
    deps.log.warn({ err }, 'billing checkout could not start');
    await withTenant(db, { organisationId, userId }, (tx) =>
      tx.execute(sql`
        update billing_checkouts set status = 'failed'
        where organisation_id = ${organisationId} and reference = ${prepared.reference}
          and status = 'pending'`),
    );
    throw providerDown();
  }
}

export type CheckoutOutcome =
  | { status: 'completed'; planKey: PlanKey }
  | { status: 'failed' }
  | { status: 'pending' }
  | { status: 'unknown' };

type CheckoutRow = {
  plan_key: string;
  amount_minor: number;
  status: 'pending' | 'completed' | 'failed';
  provider: string;
  created_by: string | null;
};

async function orgByReference(db: Database, reference: string): Promise<string | null> {
  if (!/^mlr-[0-9a-f]{24}$/.test(reference)) return null;
  const [row] = (
    await db.execute<{ id: string | null }>(
      sql`select app_billing_org_by_reference(${reference}) as id`,
    )
  ).rows;
  return row?.id ?? null;
}

/** Why a successful payment does not match what was asked for, if it does not. */
export function checkoutMismatch(
  verified: VerifiedTransaction,
  expected: { reference: string; organisationId: string; amountMinor: number; planCode: string },
): string | null {
  if (verified.reference !== expected.reference) return 'reference';
  if (verified.currency !== 'ZAR') return 'currency';
  if (verified.amountMinor !== expected.amountMinor) return 'amount';
  if (verified.metadata.organisationId !== expected.organisationId) return 'organisation';
  if (verified.planCode !== null && verified.planCode !== expected.planCode) return 'plan';
  if (!verified.customerCode) return 'customer';
  return null;
}

/**
 * The subscription a payment created at the provider: this customer's, on
 * this plan, made since the payment (Paystack may take a moment, †), and
 * held by no other organisation. The earliest such one, so two checkouts
 * by one customer each find their own.
 */
async function findNewSubscription(
  deps: BillingDeps,
  db: Database,
  input: {
    organisationId: string;
    customerCode: string;
    planCode: string;
    paidAt: Date | null;
    exclude?: Array<string | null>;
  },
): Promise<ProviderSubscription | null> {
  const subs = await deps.provider.customerSubscriptions(input.customerCode);
  const since = input.paidAt ? input.paidAt.getTime() - 10 * 60_000 : null;
  const candidates = subs
    .filter(
      (s) =>
        s.customerCode === input.customerCode &&
        s.planCode === input.planCode &&
        (s.status === 'active' || s.status === 'attention' || s.status === 'non-renewing') &&
        !input.exclude?.includes(s.code) &&
        (since === null || !s.createdAt || new Date(s.createdAt).getTime() >= since),
    )
    .sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? ''));
  for (const candidate of candidates) {
    const holder = await subscriptionHolder(deps, db, candidate.code);
    if (!holder || holder === input.organisationId) return candidate;
  }
  return null;
}

async function subscriptionHolder(deps: BillingDeps, db: Database, code: string) {
  const [row] = (
    await db.execute<{ id: string | null }>(
      sql`select app_billing_subscription_holder(${deps.provider.name}, ${code}) as id`,
    )
  ).rows;
  return row?.id ?? null;
}

type CheckoutRowFull = CheckoutRow & { failure_reason: string | null; created_at: Date };

/**
 * Finish a checkout: called when the customer comes back and by the
 * `charge.success` webhook, whichever is first. Idempotent.
 *
 * Only the provider's answer counts. A payment that does not match the
 * checkout is never applied. A declined or abandoned attempt is not final
 * (the customer may try again on the same reference), and a checkout that
 * expired unpaid is still applied if the payment arrives later. A payment
 * that would move the organisation to a cheaper plan than one it has since
 * bought is not applied: its new subscription is stopped and it is flagged
 * for a refund.
 */
export async function completeCheckout(
  deps: BillingDeps,
  db: Database,
  reference: string,
  expectOrganisationId?: string,
): Promise<CheckoutOutcome> {
  const organisationId = await orgByReference(db, reference);
  if (!organisationId) return { status: 'unknown' };
  // A member of another organisation cannot finish this one's checkout.
  if (expectOrganisationId && expectOrganisationId !== organisationId) return { status: 'unknown' };
  const tenant = { organisationId, userId: null };

  const checkout = await withTenant(db, tenant, async (tx) => {
    const [row] = (
      await tx.execute<CheckoutRowFull>(sql`
        select plan_key, amount_minor, status, provider, created_by, failure_reason, created_at
        from billing_checkouts
        where organisation_id = ${organisationId} and reference = ${reference}`)
    ).rows;
    if (!row) return null;
    const plan = await loadPlan(tx, row.plan_key);
    return plan ? { row, plan } : null;
  });
  if (!checkout) return { status: 'unknown' };
  const { row, plan } = checkout;
  if (row.status === 'completed') return { status: 'completed', planKey: plan.key };
  // Settled for good: a payment that did not match, or one already refused.
  if (row.status === 'failed' && row.failure_reason !== 'expired') return { status: 'failed' };
  if (row.provider !== deps.provider.name) return { status: 'unknown' };

  const verified = await deps.provider.verifyTransaction(reference);
  if (!verified || verified.status === 'pending' || verified.status === 'abandoned') {
    return { status: 'pending' };
  }
  // Only an explicit success is ever applied.
  if (verified.status !== 'success') return { status: 'failed' };
  const planCode = providerPlanCode(deps, plan) ?? '';
  const mismatch = checkoutMismatch(verified, {
    reference,
    organisationId,
    amountMinor: row.amount_minor,
    planCode,
  });
  if (mismatch) {
    // Never applied. Logged without personal data for someone to look at
    // in the provider (the money may need refunding).
    deps.log.error(
      { reference, mismatch, organisationId },
      'billing payment does not match its checkout',
    );
    await failCheckout(db, organisationId, reference, plan.key, `mismatch:${mismatch}`);
    return { status: 'failed' };
  }
  const customerCode = verified.customerCode!;
  const paidAt = verified.paidAt ? new Date(verified.paidAt) : new Date();

  const state = await withTenant(db, tenant, async (tx) => {
    const before = await loadSubscription(tx, organisationId);
    const current = before ? await loadPlan(tx, before.plan_key) : null;
    const [later] = (
      await tx.execute<{ n: number }>(sql`
        select count(*)::int as n from billing_checkouts
        where organisation_id = ${organisationId} and status = 'completed'
          and created_at > ${new Date(row.created_at).toISOString()}`)
    ).rows;
    return { before, current, laterCompleted: (later?.n ?? 0) > 0 };
  });
  const { before, current } = state;
  const holdsPaidPlan =
    before !== null &&
    before.provider === deps.provider.name &&
    before.status !== 'cancelled' &&
    current !== null;
  if (state.laterCompleted || (holdsPaidPlan && current.priceMinor > plan.priceMinor)) {
    return supersede(deps, db, {
      organisationId,
      reference,
      plan,
      planCode,
      customerCode,
      paidAt,
      before,
    });
  }

  // Stop what this replaces from renewing before switching (no double
  // charges). A transient failure throws, and the caller tries again later.
  if (before && before.provider === deps.provider.name) {
    if (before.provider_subscription_code && before.provider_email_token) {
      await disableQuietly(deps, before.provider_subscription_code, before.provider_email_token);
    }
    if (before.pending_subscription_code && before.pending_email_token) {
      await disableQuietly(deps, before.pending_subscription_code, before.pending_email_token);
    }
  }
  // Perhaps not there yet: the billing tick looks again (P1, ADR-0016).
  const created = await findNewSubscription(deps, db, {
    organisationId,
    customerCode,
    planCode,
    paidAt,
    exclude: [
      before?.provider_subscription_code ?? null,
      before?.pending_subscription_code ?? null,
    ],
  });

  return withTenant(db, tenant, async (tx) => {
    const [locked] = (
      await tx.execute<{ status: string; failure_reason: string | null }>(sql`
        select status, failure_reason from billing_checkouts
        where organisation_id = ${organisationId} and reference = ${reference}
        for update`)
    ).rows;
    const open =
      locked?.status === 'pending' ||
      (locked?.status === 'failed' && locked.failure_reason === 'expired');
    if (!open) {
      return locked?.status === 'completed'
        ? { status: 'completed', planKey: plan.key }
        : { status: 'failed' };
    }
    const periodEnd = created?.nextPaymentDate
      ? new Date(created.nextPaymentDate)
      : addMonth(paidAt);
    await tx.execute(sql`
      insert into organisation_subscriptions
        (organisation_id, plan_key, status, provider, provider_customer_code,
         provider_subscription_code, provider_email_token, provider_authorization_enc,
         current_period_end, checkout_paid_at)
      values (${organisationId}, ${plan.key}, 'active', ${deps.provider.name},
              ${customerCode}, ${created?.code ?? null}, ${created?.emailToken ?? null},
              ${sealAuthorization(deps, organisationId, verified.authorizationCode)},
              ${periodEnd.toISOString()}, ${paidAt.toISOString()})
      on conflict (organisation_id) do update set
        plan_key = excluded.plan_key, status = 'active', provider = excluded.provider,
        provider_customer_code = excluded.provider_customer_code,
        provider_subscription_code = excluded.provider_subscription_code,
        provider_email_token = excluded.provider_email_token,
        provider_authorization_enc = coalesce(excluded.provider_authorization_enc,
                                              organisation_subscriptions.provider_authorization_enc),
        current_period_end = excluded.current_period_end,
        checkout_paid_at = excluded.checkout_paid_at,
        pending_plan_key = null, pending_subscription_code = null, pending_email_token = null,
        grace_until = null, last_synced_at = null, updated_at = now()`);
    const invoiceId = await issueInvoice(deps, tx, organisationId, {
      plan,
      totalMinor: verified.amountMinor,
      reference,
      periodStart: paidAt,
      periodEnd,
      paidAt,
    });
    await tx.execute(sql`
      update billing_checkouts
      set status = 'completed', failure_reason = null, completed_at = now()
      where organisation_id = ${organisationId} and reference = ${reference}`);
    await recordAudit(tx, {
      organisationId,
      actorUserId: row.created_by,
      action: 'billing.plan_changed',
      targetType: 'plan',
      metadata: { from: before?.plan_key ?? 'free', to: plan.key, via: 'checkout' },
    });
    if (invoiceId)
      await enqueueEmail(deps, tx, { kind: 'billing-receipt', organisationId, invoiceId });
    return { status: 'completed', planKey: plan.key };
  });
}

async function failCheckout(
  db: Database,
  organisationId: string,
  reference: string,
  planKey: string,
  reason: string,
) {
  await withTenant(db, { organisationId, userId: null }, async (tx) => {
    const failed = await tx.execute(sql`
      update billing_checkouts
      set status = 'failed', failure_reason = ${reason}, completed_at = now()
      where organisation_id = ${organisationId} and reference = ${reference}
        and (status = 'pending' or failure_reason = 'expired')
      returning id`);
    if (failed.rows.length > 0) {
      await recordAudit(tx, {
        organisationId,
        actorUserId: null,
        action: 'billing.checkout_failed',
        targetType: 'plan',
        metadata: { planKey, reason },
      });
    }
  });
}

/** A late payment for a plan the organisation has moved past: stop it, flag it. */
async function supersede(
  deps: BillingDeps,
  db: Database,
  input: {
    organisationId: string;
    reference: string;
    plan: PlanRecord;
    planCode: string;
    customerCode: string;
    paidAt: Date;
    before: Awaited<ReturnType<typeof loadSubscription>>;
  },
): Promise<CheckoutOutcome> {
  const stray = await findNewSubscription(deps, db, {
    organisationId: input.organisationId,
    customerCode: input.customerCode,
    planCode: input.planCode,
    paidAt: input.paidAt,
    exclude: [
      input.before?.provider_subscription_code ?? null,
      input.before?.pending_subscription_code ?? null,
    ],
  });
  if (stray?.emailToken) {
    await disableQuietly(deps, stray.code, stray.emailToken);
  } else if (Date.now() - input.paidAt.getTime() < 60 * 60_000) {
    // Its subscription is not there yet: try again (the webhook job retries,
    // the page polls) rather than leave it renewing.
    throw new BillingProviderError('The new subscription is not there yet.', null, true);
  }
  deps.log.error(
    { reference: input.reference, planKey: input.plan.key, organisationId: input.organisationId },
    'billing payment superseded by a later plan: refund it',
  );
  await failCheckout(db, input.organisationId, input.reference, input.plan.key, 'superseded');
  return { status: 'failed' };
}

function sealAuthorization(deps: BillingDeps, organisationId: string, code: string | null) {
  return code ? deps.secretBox.seal(code, authorizationContext(organisationId)) : null;
}

/** Disable at the provider; an already inactive subscription is fine. */
async function disableQuietly(deps: BillingDeps, code: string, token: string): Promise<void> {
  try {
    await deps.provider.disableSubscription(code, token);
  } catch (err) {
    if (err instanceof BillingProviderError && !err.transient) {
      deps.log.warn({ status: err.status }, 'billing subscription was already inactive');
      return;
    }
    throw err;
  }
}

async function issueInvoice(
  deps: BillingDeps,
  tx: Transaction,
  organisationId: string,
  input: {
    plan: PlanRecord;
    totalMinor: number;
    reference: string;
    periodStart: Date | null;
    periodEnd: Date | null;
    paidAt: Date;
  },
): Promise<string | null> {
  const { vatMinor } = vatIncluded(input.totalMinor, deps.vatRate);
  const [profile] = (
    await tx.execute<{
      legal_name: string | null;
      address: string | null;
      vat_number: string | null;
    }>(
      sql`select legal_name, address, vat_number from organisation_billing_profiles
          where organisation_id = ${organisationId}`,
    )
  ).rows;
  const [org] = (
    await tx.execute<{ name: string }>(
      sql`select name from organisations where id = ${organisationId}`,
    )
  ).rows;
  const buyer = {
    name: profile?.legal_name ?? org?.name ?? '',
    address: profile?.address ?? null,
    vatNumber: profile?.vat_number ?? null,
  };
  const [row] = (
    await tx.execute<{ id: string }>(sql`
      insert into billing_invoices
        (organisation_id, number, plan_key, plan_name, period_start, period_end, total_minor,
         vat_minor, vat_rate, currency, status, provider_reference, paid_at, seller, buyer)
      select ${organisationId}, app_next_invoice_number(), ${input.plan.key}, ${input.plan.name},
             ${input.periodStart?.toISOString() ?? null}, ${input.periodEnd?.toISOString() ?? null},
             ${input.totalMinor}, ${vatMinor}, ${String(deps.vatRate)}, 'ZAR', 'paid',
             ${input.reference}, ${input.paidAt.toISOString()},
             ${JSON.stringify(deps.seller)}::jsonb, ${JSON.stringify(buyer)}::jsonb
      where not exists (
        select 1 from billing_invoices
        where organisation_id = ${organisationId} and provider_reference = ${input.reference})
      on conflict (organisation_id, provider_reference) do nothing
      returning id`)
  ).rows;
  return row?.id ?? null;
}

// ---- Plan changes ----------------------------------------------------------------

const notReady = () =>
  new AppError(
    409,
    'BILLING_NOT_READY',
    'Your subscription is still being set up with the payment provider. Try again in a few minutes.',
  );

/**
 * One plan change at a time per organisation, while it talks to the
 * provider outside any transaction. A claim left by a crashed process
 * lapses after two minutes.
 */
async function withChangeLock<T>(
  db: Database,
  tenant: { organisationId: string; userId: string | null },
  fn: () => Promise<T>,
): Promise<T> {
  const claimed = await withTenant(db, tenant, (tx) =>
    tx.execute(sql`
      update organisation_subscriptions set change_started_at = now()
      where organisation_id = ${tenant.organisationId}
        and (change_started_at is null or change_started_at < now() - interval '2 minutes')
      returning 1`),
  );
  if (claimed.rows.length === 0) {
    const exists = await withTenant(db, tenant, (tx) =>
      loadSubscription(tx, tenant.organisationId),
    );
    if (!exists) return fn();
    throw new AppError(
      409,
      'CHANGE_IN_PROGRESS',
      'Another change to this plan is in progress. Try again in a moment.',
    );
  }
  try {
    return await fn();
  } finally {
    await withTenant(db, tenant, (tx) =>
      tx.execute(sql`
        update organisation_subscriptions set change_started_at = null
        where organisation_id = ${tenant.organisationId}`),
    );
  }
}

/**
 * Move to a cheaper paid plan at the end of the paid month: a new
 * subscription starts then on the saved card, and the current one stops
 * renewing. Moving to Free is cancelling.
 */
export async function scheduleDowngrade(
  deps: BillingDeps,
  db: Database,
  actor: { organisationId: string; userId: string; ipAddress: string | null },
  planKey: PlanKey,
): Promise<void> {
  const { organisationId, userId } = actor;
  const tenant = { organisationId, userId };
  return withChangeLock(db, tenant, async () => {
    const state = await withTenant(db, tenant, async (tx) => {
      const target = await loadPlan(tx, planKey);
      const sub = await loadSubscription(tx, organisationId);
      const current = sub ? await loadPlan(tx, sub.plan_key) : null;
      return { target, sub, current };
    });
    const { target, sub, current } = state;
    if (!sub || !current || sub.status !== 'active' || sub.provider !== deps.provider.name) {
      throw new AppError(409, 'NO_ACTIVE_SUBSCRIPTION', 'There is no paid plan to change.');
    }
    if (!target || !target.selfServe || target.priceMinor <= 0) {
      throw new AppError(
        400,
        'PLAN_NOT_AVAILABLE',
        'Choose a paid plan, or cancel to move to Free.',
      );
    }
    if (target.priceMinor >= current.priceMinor) {
      throw new AppError(
        409,
        'USE_CHECKOUT',
        'Upgrades are paid at once: choose the plan and pay for it instead.',
      );
    }
    const planCode = providerPlanCode(deps, target);
    const authorization = sub.provider_authorization_enc
      ? deps.secretBox.open(sub.provider_authorization_enc, authorizationContext(organisationId))
      : null;
    if (
      !planCode ||
      !authorization ||
      !sub.provider_customer_code ||
      !sub.provider_subscription_code ||
      !sub.provider_email_token ||
      !sub.current_period_end
    ) {
      throw notReady();
    }
    const periodEnd = new Date(sub.current_period_end);

    // Each step is recorded before the next, so a failure part-way never
    // leaves a subscription at the provider that Mailora does not know of.
    try {
      if (sub.pending_subscription_code && sub.pending_email_token) {
        await disableQuietly(deps, sub.pending_subscription_code, sub.pending_email_token);
        await setPending(db, tenant, null);
      }
    } catch (err) {
      deps.log.warn({ err }, 'billing downgrade could not replace the earlier one');
      throw providerDown();
    }
    let created: ProviderSubscription;
    try {
      created = await deps.provider.createSubscription({
        customerCode: sub.provider_customer_code,
        planCode,
        authorizationCode: authorization,
        startDate: periodEnd.toISOString(),
      });
    } catch (err) {
      deps.log.warn({ err }, 'billing downgrade could not be scheduled');
      throw providerDown();
    }
    await setPending(db, tenant, { planKey: target.key, sub: created });
    try {
      await disableQuietly(deps, sub.provider_subscription_code, sub.provider_email_token);
    } catch (err) {
      // Undo: the current plan keeps renewing as before. If even that fails,
      // the new subscription stays recorded, so a retry or cancel stops it,
      // and the swap at period end stops the old one.
      deps.log.warn({ err }, 'billing downgrade could not stop the current plan');
      try {
        if (created.emailToken) await disableQuietly(deps, created.code, created.emailToken);
        await setPending(db, tenant, null);
      } catch (undoErr) {
        deps.log.warn({ err: undoErr }, 'billing downgrade could not be undone yet');
      }
      throw providerDown();
    }

    await withTenant(db, tenant, async (tx) => {
      await recordAudit(tx, {
        organisationId,
        actorUserId: userId,
        action: 'billing.downgrade_scheduled',
        targetType: 'plan',
        metadata: { from: current.key, to: target.key, at: periodEnd.toISOString() },
        ipAddress: actor.ipAddress,
      });
      await enqueueEmail(deps, tx, {
        kind: 'billing-notice',
        organisationId,
        notice: 'downgrade_scheduled',
      });
    });
  });
}

async function setPending(
  db: Database,
  tenant: { organisationId: string; userId: string | null },
  pending: { planKey: string; sub: ProviderSubscription } | null,
) {
  await withTenant(db, tenant, (tx) =>
    tx.execute(sql`
      update organisation_subscriptions
      set pending_plan_key = ${pending?.planKey ?? null},
          pending_subscription_code = ${pending?.sub.code ?? null},
          pending_email_token = ${pending?.sub.emailToken ?? null},
          updated_at = now()
      where organisation_id = ${tenant.organisationId}`),
  );
}

/**
 * Stop renewing; the plan lasts until the end of the paid period, then Free.
 * Also stops a scheduled downgrade.
 */
export async function cancelSubscription(
  deps: BillingDeps,
  db: Database,
  actor: { organisationId: string; userId: string; ipAddress: string | null },
): Promise<void> {
  const { organisationId, userId } = actor;
  const tenant = { organisationId, userId };
  return withChangeLock(db, tenant, async () => {
    const sub = await withTenant(db, tenant, (tx) => loadSubscription(tx, organisationId));
    const cancellable =
      sub !== null &&
      (sub.status === 'active' ||
        sub.status === 'past_due' ||
        (sub.status === 'non_renewing' && sub.pending_plan_key !== null));
    if (!sub || !cancellable) {
      throw new AppError(409, 'NO_ACTIVE_SUBSCRIPTION', 'There is no paid plan to cancel.');
    }
    if (sub.provider === 'manual') {
      throw new AppError(
        409,
        'MANUAL_PLAN',
        'This plan was arranged with us. Contact us to change it.',
      );
    }
    // Without the provider's subscription, cancelling here would not stop it
    // renewing there.
    if (!sub.provider_subscription_code || !sub.provider_email_token) throw notReady();
    try {
      await disableQuietly(deps, sub.provider_subscription_code, sub.provider_email_token);
      if (sub.pending_subscription_code && sub.pending_email_token) {
        await disableQuietly(deps, sub.pending_subscription_code, sub.pending_email_token);
      }
    } catch (err) {
      deps.log.warn({ err }, 'billing cancellation could not reach the provider');
      throw providerDown();
    }
    await withTenant(db, tenant, async (tx) => {
      await tx.execute(sql`
        update organisation_subscriptions
        set status = case when status = 'past_due' then 'cancelled' else 'non_renewing' end,
            grace_until = null,
            pending_plan_key = null, pending_subscription_code = null, pending_email_token = null,
            updated_at = now()
        where organisation_id = ${organisationId}`);
      await recordAudit(tx, {
        organisationId,
        actorUserId: userId,
        action: 'billing.cancelled',
        targetType: 'plan',
        metadata: { planKey: sub.plan_key },
        ipAddress: actor.ipAddress,
      });
      await enqueueEmail(deps, tx, { kind: 'billing-notice', organisationId, notice: 'cancelled' });
    });
  });
}

/** Undo a cancellation before the period ends. */
export async function resumeSubscription(
  deps: BillingDeps,
  db: Database,
  actor: { organisationId: string; userId: string; ipAddress: string | null },
): Promise<void> {
  const { organisationId, userId } = actor;
  const tenant = { organisationId, userId };
  return withChangeLock(db, tenant, async () => {
    const sub = await withTenant(db, tenant, (tx) => loadSubscription(tx, organisationId));
    if (
      !sub ||
      sub.status !== 'non_renewing' ||
      !sub.current_period_end ||
      new Date(sub.current_period_end).getTime() <= Date.now()
    ) {
      throw new AppError(409, 'NOT_CANCELLED', 'There is no cancellation to undo.');
    }
    if (!sub.provider_subscription_code || !sub.provider_email_token) throw notReady();
    try {
      // Keeping the plan replaces a scheduled downgrade: never both renewing.
      if (sub.pending_subscription_code && sub.pending_email_token) {
        await disableQuietly(deps, sub.pending_subscription_code, sub.pending_email_token);
        await setPending(db, tenant, null);
      }
      await deps.provider.enableSubscription(
        sub.provider_subscription_code,
        sub.provider_email_token,
      );
    } catch (err) {
      deps.log.warn({ err }, 'billing resume could not reach the provider');
      throw providerDown();
    }
    await withTenant(db, tenant, async (tx) => {
      await tx.execute(sql`
        update organisation_subscriptions
        set status = 'active', pending_plan_key = null, pending_subscription_code = null,
            pending_email_token = null, updated_at = now()
        where organisation_id = ${organisationId} and status = 'non_renewing'`);
      await recordAudit(tx, {
        organisationId,
        actorUserId: userId,
        action: 'billing.resumed',
        targetType: 'plan',
        metadata: { planKey: sub.plan_key },
        ipAddress: actor.ipAddress,
      });
    });
  });
}

export async function cardUpdateLink(
  deps: BillingDeps,
  db: Database,
  organisationId: string,
  userId: string,
): Promise<string> {
  const sub = await withTenant(db, { organisationId, userId }, (tx) =>
    loadSubscription(tx, organisationId),
  );
  if (!sub?.provider_subscription_code || sub.provider !== deps.provider.name) {
    throw new AppError(409, 'NO_ACTIVE_SUBSCRIPTION', 'There is no card on file to update.');
  }
  try {
    return await deps.provider.manageLink(sub.provider_subscription_code);
  } catch (err) {
    deps.log.warn({ err }, 'billing card link failed');
    throw providerDown();
  }
}

// ---- Provider state ------------------------------------------------------------

/**
 * Bring an organisation's subscription in line with the provider and the
 * clock: renewals, failed payments, cancellations and downgrades that are
 * due. A subscription not known yet is looked up at the provider (this
 * customer's, on the plan paid for, made since the payment, held by no
 * other organisation). `afterCharge`: a charge just succeeded, so an ended
 * subscription the provider still renews is taken up again.
 */
export async function syncSubscription(
  deps: BillingDeps,
  db: Database,
  organisationId: string,
  options: { afterCharge?: boolean } = {},
): Promise<void> {
  const tenant = { organisationId, userId: null };
  const sub = await withTenant(db, tenant, async (tx) => {
    // Looked at now, whatever happens next: the tick takes the oldest first.
    await tx.execute(sql`
      update organisation_subscriptions set last_synced_at = now()
      where organisation_id = ${organisationId}`);
    return loadSubscription(tx, organisationId);
  });
  if (!sub || sub.provider === 'manual' || sub.provider !== deps.provider.name) return;
  const now = Date.now();
  const periodEnd = sub.current_period_end ? new Date(sub.current_period_end).getTime() : null;

  // 1. A scheduled downgrade whose time has come. The old subscription is
  // stopped first (it should be already), so the two never both renew.
  if (sub.pending_plan_key && periodEnd !== null && periodEnd <= now) {
    if (sub.provider_subscription_code && sub.provider_email_token) {
      await disableQuietly(deps, sub.provider_subscription_code, sub.provider_email_token);
    }
    const next = sub.pending_subscription_code
      ? await deps.provider.fetchSubscription(sub.pending_subscription_code)
      : null;
    await withTenant(db, tenant, async (tx) => {
      const locked = await loadSubscription(tx, organisationId, { forUpdate: true });
      if (!locked?.pending_plan_key) return;
      await tx.execute(sql`
        update organisation_subscriptions
        set plan_key = pending_plan_key, status = 'active',
            provider_subscription_code = pending_subscription_code,
            provider_email_token = pending_email_token,
            current_period_end = ${next?.nextPaymentDate ?? new Date(now).toISOString()},
            checkout_paid_at = null,
            pending_plan_key = null, pending_subscription_code = null, pending_email_token = null,
            grace_until = null, updated_at = now()
        where organisation_id = ${organisationId}`);
      await recordAudit(tx, {
        organisationId,
        actorUserId: null,
        action: 'billing.plan_changed',
        targetType: 'plan',
        metadata: { from: locked.plan_key, to: locked.pending_plan_key, via: 'downgrade' },
      });
      await enqueueEmail(deps, tx, {
        kind: 'billing-notice',
        organisationId,
        notice: 'plan_changed',
      });
    });
    return;
  }

  // 2. Times that need no provider: an ended cancellation, an ended grace.
  if (sub.status === 'non_renewing' && periodEnd !== null && periodEnd <= now) {
    await endSubscription(deps, db, organisationId, sub, 'non_renewing');
    return;
  }
  if (sub.status === 'past_due' && sub.grace_until && new Date(sub.grace_until).getTime() <= now) {
    await endSubscription(deps, db, organisationId, sub, 'past_due');
    return;
  }
  if (sub.status === 'non_renewing') return;
  if (sub.status === 'cancelled' && !options.afterCharge) return;

  // 3. What the provider says about the current subscription.
  let code = sub.provider_subscription_code;
  let remote: ProviderSubscription | null = null;
  if (code) {
    remote = await deps.provider.fetchSubscription(code);
  } else if (sub.provider_customer_code && sub.status !== 'cancelled') {
    const plans = await withTenant(db, tenant, (tx) => loadPlans(tx));
    const plan = plans.find((p) => p.key === sub.plan_key);
    const planCode = plan ? providerPlanCode(deps, plan) : null;
    if (planCode) {
      remote = await findNewSubscription(deps, db, {
        organisationId,
        customerCode: sub.provider_customer_code,
        planCode,
        paidAt: sub.checkout_paid_at ? new Date(sub.checkout_paid_at) : null,
      });
      code = remote?.code ?? null;
    }
  }
  if (!code || !remote) {
    // The fake's state lives in another process: renew locally in development.
    if (
      deps.provider.name === 'fake' &&
      sub.status === 'active' &&
      periodEnd !== null &&
      periodEnd <= now
    ) {
      await withTenant(db, tenant, (tx) =>
        tx.execute(sql`
          update organisation_subscriptions
          set current_period_end = ${addMonth(new Date(periodEnd)).toISOString()}, updated_at = now()
          where organisation_id = ${organisationId}`),
      );
    }
    return;
  }

  const nextPayment = remote.nextPaymentDate ? new Date(remote.nextPaymentDate) : null;
  await withTenant(db, tenant, async (tx) => {
    const locked = await loadSubscription(tx, organisationId, { forUpdate: true });
    if (!locked || (locked.provider_subscription_code ?? code) !== code) return;
    if (locked.status === 'cancelled') {
      // Ended here, but the provider charged it again (a card updated after
      // the grace): the plan is back.
      if (remote.status !== 'active') return;
      await tx.execute(sql`
        update organisation_subscriptions
        set status = 'active', grace_until = null,
            current_period_end = coalesce(${nextPayment?.toISOString() ?? null}::timestamptz,
                                          current_period_end),
            updated_at = now()
        where organisation_id = ${organisationId}`);
      await recordAudit(tx, {
        organisationId,
        actorUserId: null,
        action: 'billing.plan_changed',
        targetType: 'plan',
        metadata: { from: 'free', to: locked.plan_key, via: 'renewed' },
      });
      await enqueueEmail(deps, tx, {
        kind: 'billing-notice',
        organisationId,
        notice: 'plan_changed',
      });
      return;
    }
    if (remote.status === 'attention') {
      // A renewal failed: keep the plan through the grace, tell the owners once.
      if (locked.status !== 'past_due') {
        const grace = new Date(now + BILLING_SETTINGS.graceDays * 86_400_000);
        await tx.execute(sql`
          update organisation_subscriptions
          set status = 'past_due', grace_until = ${grace.toISOString()},
              provider_subscription_code = ${code},
              provider_email_token = coalesce(provider_email_token, ${remote.emailToken}),
              updated_at = now()
          where organisation_id = ${organisationId}`);
        await recordAudit(tx, {
          organisationId,
          actorUserId: null,
          action: 'billing.payment_failed',
          targetType: 'plan',
          metadata: { planKey: locked.plan_key },
        });
        await enqueueEmail(deps, tx, {
          kind: 'billing-notice',
          organisationId,
          notice: 'payment_failed',
        });
      }
      return;
    }
    if (remote.status === 'active') {
      await tx.execute(sql`
        update organisation_subscriptions
        set status = 'active', grace_until = null,
            provider_subscription_code = ${code},
            provider_email_token = coalesce(${remote.emailToken}, provider_email_token),
            current_period_end = coalesce(${nextPayment?.toISOString() ?? null}::timestamptz,
                                          current_period_end),
            updated_at = now()
        where organisation_id = ${organisationId}`);
      return;
    }
    if (locked.pending_plan_key) {
      // A scheduled downgrade stops the current subscription on purpose: the
      // plan stays active until the swap at period end.
      await tx.execute(sql`
        update organisation_subscriptions
        set provider_subscription_code = ${code}, updated_at = now()
        where organisation_id = ${organisationId}`);
      return;
    }
    // Not renewing, completed or cancelled at the provider (perhaps from its
    // own pages): the plan lasts until the paid period ends.
    await tx.execute(sql`
      update organisation_subscriptions
      set status = case when current_period_end > now() then 'non_renewing' else 'cancelled' end,
          provider_subscription_code = ${code},
          provider_email_token = coalesce(provider_email_token, ${remote.emailToken}),
          updated_at = now()
      where organisation_id = ${organisationId}`);
  });
}

/**
 * Back to Free. An unpaid subscription is stopped at the provider first, so
 * it is not charged again once Mailora has ended it (a transient failure
 * throws, and the tick tries again).
 */
async function endSubscription(
  deps: BillingDeps,
  db: Database,
  organisationId: string,
  sub: NonNullable<Awaited<ReturnType<typeof loadSubscription>>>,
  from: 'non_renewing' | 'past_due',
) {
  if (from === 'past_due' && sub.provider_subscription_code && sub.provider_email_token) {
    await disableQuietly(deps, sub.provider_subscription_code, sub.provider_email_token);
  }
  await withTenant(db, { organisationId, userId: null }, async (tx) => {
    const ended = await tx.execute<{ plan_key: string }>(sql`
      update organisation_subscriptions
      set status = 'cancelled', grace_until = null, updated_at = now()
      where organisation_id = ${organisationId} and status = ${from}
      returning plan_key`);
    const row = ended.rows[0];
    if (!row) return;
    await recordAudit(tx, {
      organisationId,
      actorUserId: null,
      action: 'billing.plan_changed',
      targetType: 'plan',
      metadata: {
        from: row.plan_key,
        to: 'free',
        via: from === 'past_due' ? 'unpaid' : 'cancelled',
      },
    });
    await enqueueEmail(deps, tx, { kind: 'billing-notice', organisationId, notice: 'ended' });
  });
}

/**
 * A renewal charge (not one of Mailora's checkouts): sync, then invoice it.
 * A charge on a subscription that stays ended is not invoiced as a plan: it
 * is flagged for a refund.
 */
async function recordRenewal(
  deps: BillingDeps,
  db: Database,
  organisationId: string,
  reference: string,
): Promise<void> {
  const verified = await deps.provider.verifyTransaction(reference);
  if (!verified || verified.status !== 'success' || verified.currency !== 'ZAR') return;
  const tenant = { organisationId, userId: null };
  const sub = await withTenant(db, tenant, (tx) => loadSubscription(tx, organisationId));
  if (!sub || verified.customerCode !== sub.provider_customer_code) return;
  await syncSubscription(deps, db, organisationId, { afterCharge: true });
  await withTenant(db, tenant, async (tx) => {
    const now = await loadSubscription(tx, organisationId);
    const plans = await loadPlans(tx);
    // A plan's old price has its own provider code: fall back to the plan
    // the organisation is on.
    const plan =
      planByCode(deps, plans, verified.planCode) ??
      plans.find((p) => p.key === now?.plan_key) ??
      null;
    if (!now || !plan || now.status === 'cancelled') {
      deps.log.error(
        { reference, organisationId },
        'billing charge on an ended subscription: refund it',
      );
      await recordAudit(tx, {
        organisationId,
        actorUserId: null,
        action: 'billing.charge_unapplied',
        targetType: 'plan',
        metadata: { reference, amountMinor: verified.amountMinor },
      });
      return;
    }
    const paidAt = verified.paidAt ? new Date(verified.paidAt) : new Date();
    const invoiceId = await issueInvoice(deps, tx, organisationId, {
      plan,
      totalMinor: verified.amountMinor,
      reference,
      periodStart: paidAt,
      periodEnd: now.current_period_end ? new Date(now.current_period_end) : null,
      paidAt,
    });
    if (invoiceId)
      await enqueueEmail(deps, tx, { kind: 'billing-receipt', organisationId, invoiceId });
  });
}

// ---- Webhooks ------------------------------------------------------------------

/** The key a webhook is stored under: the same body twice is one event. */
export function billingEventKey(rawBody: Buffer): string {
  return createHash('sha256').update(rawBody).digest('hex');
}

const HANDLED_EVENTS = new Set([
  'charge.success',
  'subscription.create',
  'subscription.not_renew',
  'subscription.disable',
  'subscription.expiring_cards',
  'invoice.create',
  'invoice.update',
  'invoice.payment_failed',
]);

export const isHandledBillingEvent = (type: string) => HANDLED_EVENTS.has(type);

/** How long an event that matched no organisation waits before another try. */
export const UNMATCHED_RETRY_SECONDS = 300;

type StoredEvent = {
  provider: string;
  event_type: string;
  payload: unknown;
  processed_at: Date | null;
};

const field = (v: unknown, ...path: string[]): string | null => {
  let cur: unknown = v;
  for (const p of path) {
    if (!cur || typeof cur !== 'object') return null;
    cur = (cur as Record<string, unknown>)[p];
  }
  return typeof cur === 'string' && cur !== '' ? cur : null;
};

/**
 * Process a stored webhook event. The body only says which organisation
 * and reference to look at; what changes comes from the provider's API.
 * An event that matches no organisation yet (it may arrive before the
 * checkout is finished) is deferred and tried again by the billing tick
 * until it is a day old.
 */
export async function processBillingEvent(
  deps: BillingDeps,
  db: Database,
  eventId: number,
): Promise<{ status: 'done' | 'skipped' | 'deferred'; reason?: string }> {
  const [event] = (
    await db.execute<StoredEvent>(
      sql`select provider, event_type, payload, processed_at from app_billing_event(${eventId})`,
    )
  ).rows;
  if (!event) return { status: 'skipped', reason: 'event deleted' };
  if (event.processed_at) return { status: 'skipped', reason: 'already processed' };
  const finish = (org: string | null, error: string | null) =>
    db.execute(sql`select app_finish_billing_event(${eventId}, ${org}::uuid, ${error})`);
  if (event.provider !== deps.provider.name || !isHandledBillingEvent(event.event_type)) {
    await finish(null, 'ignored');
    return { status: 'skipped', reason: 'not handled' };
  }

  const data = (event.payload as { data?: unknown } | null)?.data;
  const reference = field(data, 'reference');
  const subscriptionCode =
    field(data, 'subscription_code') ?? field(data, 'subscription', 'subscription_code');
  const customerCode = field(data, 'customer', 'customer_code');
  const chargedPlanCode = field(data, 'plan', 'plan_code');
  const paidAt = field(data, 'paid_at') ?? field(data, 'paidAt');

  if (event.event_type === 'charge.success' && reference) {
    const fromCheckout = await orgByReference(db, reference);
    if (fromCheckout) {
      await completeCheckout(deps, db, reference);
      await finish(fromCheckout, null);
      return { status: 'done' };
    }
  }

  const plans = await db.transaction((tx) => loadPlans(tx));
  const planKey = planByCode(deps, plans, chargedPlanCode)?.key ?? null;
  const at = paidAt && !Number.isNaN(Date.parse(paidAt)) ? new Date(paidAt).toISOString() : null;
  const [found] = (
    await db.execute<{ id: string | null }>(sql`
      select app_billing_org_by_codes(${deps.provider.name}, ${subscriptionCode},
        ${customerCode}, ${planKey}, ${at}::timestamptz) as id`)
  ).rows;
  const organisationId = found?.id ?? null;
  if (!organisationId) {
    await db.execute(
      sql`select app_defer_billing_event(${eventId}, 'no matching organisation', ${UNMATCHED_RETRY_SECONDS})`,
    );
    return { status: 'deferred', reason: 'no matching organisation' };
  }
  if (event.event_type === 'charge.success' && reference) {
    await recordRenewal(deps, db, organisationId, reference);
  } else {
    await syncSubscription(deps, db, organisationId);
  }
  await finish(organisationId, null);
  return { status: 'done' };
}

/** For the billing page: the plans with their provider codes left out. */
export function publicPlan(plan: PlanRecord) {
  const { paystackPlanCode: _omit, ...rest } = plan;
  return rest;
}
