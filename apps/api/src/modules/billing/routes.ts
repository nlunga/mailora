/**
 * Billing routes (ADR-0016): the billing page, checkout, plan changes,
 * invoices, the fake provider's payment page, and the provider's webhook.
 */
import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  billingProfileSchema,
  changePlanSchema,
  checkoutSchema,
  nextUsagePeriodStart,
  usageMeters,
  type BillingOverview,
  type BillingProfile,
  type CheckoutStarted,
  type InvoiceDetail,
  type InvoiceSummary,
  type PlanKey,
  type PublicPlans,
} from '@mailora/shared';
import { QUEUES, type BillingEventJob } from '../../jobs/queue.js';
import { transactionExecutor } from '../../jobs/tx-executor.js';
import { recordAudit } from '../../lib/audit.js';
import { AppError, notFound, parseInput } from '../../lib/errors.js';
import { clientMeta, requireAuth, userRateLimitKey } from '../../lib/http.js';
import { inActiveOrganisation } from '../../lib/organisation-scope.js';
import type { AuthContext } from '../auth/sessions.js';
import { currentUsage, entitlements, loadPlans } from './entitlements.js';
import { FakeBillingProvider } from './provider.js';
import {
  billingEventKey,
  cancelSubscription,
  cardUpdateLink,
  completeCheckout,
  publicPlan,
  resumeSubscription,
  scheduleDowngrade,
  startCheckout,
  type BillingDeps,
  type CheckoutOutcome,
} from './service.js';

const referenceParams = z.object({ reference: z.string().regex(/^mlr-[0-9a-f]{24}$/) });
const idParams = z.object({ id: z.uuid() });
const fakeOutcomeSchema = z.object({ outcome: z.enum(['success', 'failed']) });
const manageLimit = { max: 30, timeWindow: '1 hour', keyGenerator: userRateLimitKey };

type InvoiceRow = {
  id: string;
  number: string;
  plan_key: string;
  plan_name: string;
  period_start: Date | null;
  period_end: Date | null;
  total_minor: number;
  vat_minor: number;
  vat_rate: string;
  currency: string;
  status: 'paid' | 'failed';
  provider_reference: string | null;
  paid_at: Date | null;
  created_at: Date;
  seller: InvoiceDetail['seller'];
  buyer: InvoiceDetail['buyer'];
};

const iso = (d: Date | string | null) => (d === null ? null : new Date(d).toISOString());

function toInvoiceSummary(r: InvoiceRow): InvoiceSummary {
  return {
    id: r.id,
    number: r.number,
    planKey: r.plan_key as PlanKey,
    planName: r.plan_name,
    periodStart: iso(r.period_start),
    periodEnd: iso(r.period_end),
    totalMinor: r.total_minor,
    vatMinor: r.vat_minor,
    currency: r.currency,
    status: r.status,
    createdAt: iso(r.created_at)!,
    paidAt: iso(r.paid_at),
  };
}

function requireVerifiedEmail(auth: AuthContext): void {
  if (!auth.user.emailVerified) {
    throw new AppError(
      403,
      'EMAIL_NOT_VERIFIED',
      'Verify your email address before paying for a plan.',
    );
  }
}

export function billingRoutes(deps: BillingDeps) {
  return async (app: FastifyInstance): Promise<void> => {
    /** The caller may manage billing for the active organisation. */
    const manager = (auth: AuthContext) =>
      inActiveOrganisation(
        app.db,
        auth,
        'billing:manage',
        async ({ organisationId }) => organisationId,
      );

    /** Public: the plans on the home page. Platform data only, nothing about any organisation. */
    app.get('/api/plans', async (_request, reply): Promise<PublicPlans> => {
      const plans = await app.db.transaction((tx) => loadPlans(tx));
      reply.header('cache-control', 'public, max-age=300');
      return {
        plans: plans.filter((p) => p.selfServe).map(publicPlan),
        vatIncluded: deps.vatRate > 0,
      };
    });

    app.get('/api/billing', async (request): Promise<BillingOverview> => {
      const auth = await requireAuth(request);
      return inActiveOrganisation(app.db, auth, 'billing:read', async ({ tx, organisationId }) => {
        const { plan, subscription } = await entitlements(tx, organisationId);
        const plans = await loadPlans(tx);
        const usage = await currentUsage(tx, organisationId);
        const [profile] = (
          await tx.execute<{
            legal_name: string | null;
            address: string | null;
            vat_number: string | null;
            billing_email: string | null;
          }>(sql`
            select legal_name, address, vat_number, billing_email
            from organisation_billing_profiles where organisation_id = ${organisationId}`)
        ).rows;
        return {
          plan: publicPlan(plan),
          subscribedPlanKey: (subscription?.plan_key as PlanKey | undefined) ?? null,
          status: subscription?.status ?? null,
          currentPeriodEnd: iso(subscription?.current_period_end ?? null),
          graceUntil: iso(subscription?.grace_until ?? null),
          pendingPlanKey: (subscription?.pending_plan_key as PlanKey | null | undefined) ?? null,
          provider:
            subscription && subscription.provider !== 'manual' ? subscription.provider : null,
          meters: usageMeters(usage, plan.limits),
          usageResetsAt: nextUsagePeriodStart().toISOString(),
          plans: plans.map(publicPlan),
          profile: {
            legalName: profile?.legal_name ?? null,
            address: profile?.address ?? null,
            vatNumber: profile?.vat_number ?? null,
            billingEmail: profile?.billing_email ?? null,
          },
          vatRate: deps.vatRate,
        };
      });
    });

    app.post(
      '/api/billing/checkout',
      { config: { rateLimit: manageLimit } },
      async (request): Promise<CheckoutStarted> => {
        const auth = await requireAuth(request);
        requireVerifiedEmail(auth);
        const { planKey } = parseInput(checkoutSchema, request.body);
        const organisationId = await manager(auth);
        return startCheckout(
          deps,
          app.db,
          {
            organisationId,
            userId: auth.user.id,
            email: auth.user.email,
            ipAddress: clientMeta(request).ipAddress,
          },
          planKey,
        );
      },
    );

    /** The customer is back from the payment page. */
    app.post(
      '/api/billing/checkout/:reference/complete',
      {
        config: { rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: userRateLimitKey } },
      },
      async (request): Promise<CheckoutOutcome> => {
        const auth = await requireAuth(request);
        const { reference } = parseInput(referenceParams, request.params);
        const organisationId = await manager(auth);
        try {
          return await completeCheckout(deps, app.db, reference, organisationId);
        } catch (err) {
          // The webhook finishes it later; the page keeps checking.
          request.log.warn({ err }, 'billing checkout could not be completed yet');
          return { status: 'pending' };
        }
      },
    );

    app.post(
      '/api/billing/change-plan',
      { config: { rateLimit: manageLimit } },
      async (request, reply) => {
        const auth = await requireAuth(request);
        const { planKey } = parseInput(changePlanSchema, request.body);
        const organisationId = await manager(auth);
        const actor = {
          organisationId,
          userId: auth.user.id,
          ipAddress: clientMeta(request).ipAddress,
        };
        if (planKey === 'free') await cancelSubscription(deps, app.db, actor);
        else await scheduleDowngrade(deps, app.db, actor, planKey);
        reply.code(204);
      },
    );

    app.post(
      '/api/billing/cancel',
      { config: { rateLimit: manageLimit } },
      async (request, reply) => {
        const auth = await requireAuth(request);
        const organisationId = await manager(auth);
        await cancelSubscription(deps, app.db, {
          organisationId,
          userId: auth.user.id,
          ipAddress: clientMeta(request).ipAddress,
        });
        reply.code(204);
      },
    );

    app.post(
      '/api/billing/resume',
      { config: { rateLimit: manageLimit } },
      async (request, reply) => {
        const auth = await requireAuth(request);
        const organisationId = await manager(auth);
        await resumeSubscription(deps, app.db, {
          organisationId,
          userId: auth.user.id,
          ipAddress: clientMeta(request).ipAddress,
        });
        reply.code(204);
      },
    );

    app.post(
      '/api/billing/card-link',
      { config: { rateLimit: manageLimit } },
      async (request): Promise<{ url: string }> => {
        const auth = await requireAuth(request);
        const organisationId = await manager(auth);
        return { url: await cardUpdateLink(deps, app.db, organisationId, auth.user.id) };
      },
    );

    app.put('/api/billing/profile', async (request): Promise<BillingProfile> => {
      const auth = await requireAuth(request);
      const input = parseInput(billingProfileSchema, request.body);
      return inActiveOrganisation(
        app.db,
        auth,
        'billing:manage',
        async ({ tx, organisationId }) => {
          await tx.execute(sql`
          insert into organisation_billing_profiles
            (organisation_id, legal_name, address, vat_number, billing_email)
          values (${organisationId}, ${input.legalName}, ${input.address}, ${input.vatNumber},
                  ${input.billingEmail})
          on conflict (organisation_id) do update set
            legal_name = excluded.legal_name, address = excluded.address,
            vat_number = excluded.vat_number, billing_email = excluded.billing_email,
            updated_at = now()`);
          await recordAudit(tx, {
            organisationId,
            actorUserId: auth.user.id,
            action: 'billing.profile_updated',
            targetType: 'organisation',
            targetId: organisationId,
            ipAddress: clientMeta(request).ipAddress,
          });
          return input;
        },
      );
    });

    app.get('/api/billing/invoices', async (request): Promise<InvoiceSummary[]> => {
      const auth = await requireAuth(request);
      return inActiveOrganisation(app.db, auth, 'billing:read', async ({ tx, organisationId }) => {
        const rows = (
          await tx.execute<InvoiceRow>(sql`
            select * from billing_invoices where organisation_id = ${organisationId}
            order by created_at desc, number desc limit 200`)
        ).rows;
        return rows.map(toInvoiceSummary);
      });
    });

    app.get('/api/billing/invoices/:id', async (request): Promise<InvoiceDetail> => {
      const auth = await requireAuth(request);
      const { id } = parseInput(idParams, request.params);
      return inActiveOrganisation(app.db, auth, 'billing:read', async ({ tx, organisationId }) => {
        const [row] = (
          await tx.execute<InvoiceRow>(sql`
            select * from billing_invoices where organisation_id = ${organisationId} and id = ${id}`)
        ).rows;
        if (!row) throw notFound('Invoice not found.');
        return {
          ...toInvoiceSummary(row),
          netMinor: row.total_minor - row.vat_minor,
          vatRate: Number(row.vat_rate),
          reference: row.provider_reference,
          seller: row.seller,
          buyer: row.buyer,
        };
      });
    });

    // ---- The fake provider's payment page (development and tests only) ----
    const fake = deps.provider instanceof FakeBillingProvider ? deps.provider : null;
    if (fake && app.config.NODE_ENV !== 'production') {
      app.get('/api/billing/fake/:reference', async (request) => {
        const auth = await requireAuth(request);
        const { reference } = parseInput(referenceParams, request.params);
        const organisationId = await manager(auth);
        const t = fake.transactions.get(reference);
        if (!t || t.metadata.organisationId !== organisationId) {
          throw notFound('Payment not found.');
        }
        return { reference, amountMinor: t.amountMinor, status: t.status, planCode: t.planCode };
      });
      app.post('/api/billing/fake/:reference', async (request, reply) => {
        const auth = await requireAuth(request);
        const { reference } = parseInput(referenceParams, request.params);
        const { outcome } = parseInput(fakeOutcomeSchema, request.body);
        const organisationId = await manager(auth);
        const t = fake.transactions.get(reference);
        if (
          !t ||
          t.metadata.organisationId !== organisationId ||
          !fake.settle(reference, outcome)
        ) {
          throw notFound('Payment not found.');
        }
        reply.code(204);
      });
    }
  };
}

/**
 * The provider's webhook. The raw body is kept for the signature check; the
 * event is stored once and queued in the same transaction, and the answer is
 * immediate. Processing re-reads the provider's API (ADR-0016).
 */
export function billingWebhookRoutes(deps: BillingDeps) {
  return async (app: FastifyInstance): Promise<void> => {
    app.removeAllContentTypeParsers();
    app.addContentTypeParser(
      'application/json',
      { parseAs: 'buffer', bodyLimit: 64 * 1024 },
      (_request, body, done) => done(null, body),
    );

    app.post(
      '/api/webhooks/paystack',
      { config: { rateLimit: { max: 600, timeWindow: '1 minute' } } },
      async (request, reply) => {
        if (deps.provider.name !== 'paystack' && app.config.NODE_ENV === 'production') {
          throw notFound();
        }
        const raw = request.body;
        if (!Buffer.isBuffer(raw)) throw new AppError(400, 'BAD_REQUEST', 'Send JSON.');
        const signature = request.headers['x-paystack-signature'];
        if (
          !deps.provider.verifyWebhookSignature(
            raw,
            typeof signature === 'string' ? signature : undefined,
          )
        ) {
          request.log.warn('billing webhook with a bad signature refused');
          throw new AppError(401, 'SIGNATURE_INVALID', 'The signature does not match.');
        }
        let payload: unknown;
        try {
          // PostgreSQL's jsonb cannot hold NUL characters: drop them from values.
          payload = JSON.parse(raw.toString('utf8'), (_key, value: unknown) =>
            typeof value === 'string' ? value.replaceAll('\u0000', '') : value,
          );
        } catch {
          throw new AppError(400, 'BAD_REQUEST', 'The request body is not valid JSON.');
        }
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
          throw new AppError(400, 'BAD_REQUEST', 'This is not a provider event.');
        }
        if (JSON.stringify(payload).includes('\\u0000')) {
          throw new AppError(400, 'BAD_REQUEST', 'This is not a provider event.');
        }
        const type = (payload as { event?: unknown }).event;
        if (typeof type !== 'string' || type.length > 100) {
          throw new AppError(400, 'BAD_REQUEST', 'This is not a provider event.');
        }
        await app.db.transaction(async (tx) => {
          const [row] = (
            await tx.execute<{ id: string | number | null }>(sql`
              select app_record_billing_event(${deps.provider.name}, ${billingEventKey(raw)},
                                              ${type}, ${JSON.stringify(payload)}::jsonb) as id`)
          ).rows;
          if (row?.id === null || row?.id === undefined) return; // a redelivery
          const job: BillingEventJob = { eventId: Number(row.id) };
          await app.jobs.send(QUEUES.billingEvent.name, job, { db: transactionExecutor(tx) });
        });
        reply.code(200).send({ received: true });
      },
    );
  };
}
