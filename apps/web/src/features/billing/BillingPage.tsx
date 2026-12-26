import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  LIMIT_LABELS,
  PLAN_SUBSCRIPTION_STATUS_LABELS,
  billingProfileSchema,
  formatRand,
  type BillingOverview,
  type PlanKey,
  type PlanSummary,
  type UsageMeter,
} from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { ConfirmButton } from '../../components/ui/ConfirmButton';
import { PageHeader } from '../../components/ui/PageHeader';
import { Spinner } from '../../components/ui/Spinner';
import { TextAreaField } from '../../components/ui/TextAreaField';
import { TextField } from '../../components/ui/TextField';
import { apiErrorState, zodFieldErrors, type FieldErrors } from '../../lib/forms';
import { cn } from '../../lib/cn';
import { useCan } from '../auth/session';
import {
  useBilling,
  useCancelPlan,
  useCardLink,
  useChangePlan,
  useCheckout,
  useCompleteCheckout,
  useInvoices,
  useResumePlan,
  useSaveProfile,
  type CheckoutOutcome,
} from './api';

const dateFormat = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'long' });
const number = (n: number) => n.toLocaleString('en-ZA');
export const formatDate = (iso: string | null) => (iso ? dateFormat.format(new Date(iso)) : '—');

function limitText(limit: number | null) {
  if (limit === null) return 'Unlimited';
  if (limit === 0) return 'Not included';
  return number(limit);
}

// ---- Returning from the payment page ----------------------------------------

function useCheckoutReturn() {
  const [params, setParams] = useSearchParams();
  const reference = params.get('reference');
  const complete = useCompleteCheckout();
  const [outcome, setOutcome] = useState<CheckoutOutcome | null>(null);
  const tries = useRef(0);

  useEffect(() => {
    if (!reference) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    tries.current = 0;
    const check = () => {
      complete.mutate(reference, {
        onSuccess: (result) => {
          if (cancelled) return;
          // The payment may take a moment to be confirmed: keep checking.
          if (result.status === 'pending' && tries.current < 10) {
            tries.current += 1;
            timer = setTimeout(check, 2000);
            return;
          }
          setOutcome(result);
          setParams(
            (p) => {
              p.delete('reference');
              return p;
            },
            { replace: true },
          );
        },
        onError: () => !cancelled && setOutcome({ status: 'pending' }),
      });
    };
    check();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // Run once per reference.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reference]);

  // Back with a reference and no answer yet: still checking.
  return reference && outcome === null ? 'checking' : outcome;
}

function CheckoutResult({ outcome }: { outcome: CheckoutOutcome | 'checking' | null }) {
  if (!outcome) return null;
  if (outcome === 'checking') {
    return (
      <Alert tone="info">
        <span className="inline-flex items-center gap-2">
          <Spinner className="h-4 w-4" /> Confirming your payment…
        </span>
      </Alert>
    );
  }
  switch (outcome.status) {
    case 'completed':
      return (
        <Alert tone="success">
          Payment received. Your new plan applies now; a receipt is on its way.
        </Alert>
      );
    case 'failed':
      return (
        <Alert tone="danger">
          The payment did not go through. Nothing changed; you can try again.
        </Alert>
      );
    case 'pending':
      return (
        <Alert tone="warning">
          The payment is still being confirmed. This page updates when it is; you do not need to pay
          again.
        </Alert>
      );
    default:
      return <Alert tone="danger">That payment could not be found.</Alert>;
  }
}

// ---- Status banners -----------------------------------------------------------

function StatusBanner({ billing, canManage }: { billing: BillingOverview; canManage: boolean }) {
  const resume = useResumePlan();
  const cardLink = useCardLink();
  const planName = (key: PlanKey | null) => billing.plans.find((p) => p.key === key)?.name ?? '';
  const error = resume.error ?? cardLink.error;

  if (billing.status === 'past_due') {
    return (
      <Alert tone="danger">
        <p>
          The last payment for the {planName(billing.subscribedPlanKey)} plan failed. The plan stays
          in place until {formatDate(billing.graceUntil)}; then the Free plan’s limits apply.
        </p>
        {canManage && (
          <Button
            size="sm"
            className="mt-2"
            loading={cardLink.isPending}
            onClick={() =>
              cardLink.mutate(undefined, { onSuccess: ({ url }) => window.location.assign(url) })
            }
          >
            Update card
          </Button>
        )}
        {error && <p className="mt-2">{apiErrorState(error).message}</p>}
      </Alert>
    );
  }
  // A scheduled downgrade first: its plan stops renewing on purpose.
  if (billing.pendingPlanKey) {
    return (
      <Alert tone="info">
        The {planName(billing.pendingPlanKey)} plan starts on {formatDate(billing.currentPeriodEnd)}
        , when the {billing.plan.name} plan’s paid month ends.
      </Alert>
    );
  }
  if (billing.status === 'non_renewing' && billing.plan.key !== 'free') {
    return (
      <Alert tone="warning">
        <p>
          The {billing.plan.name} plan is cancelled and ends on{' '}
          {formatDate(billing.currentPeriodEnd)}. After that the Free plan’s limits apply; nothing
          is deleted.
        </p>
        {canManage && (
          <Button
            size="sm"
            className="mt-2"
            loading={resume.isPending}
            onClick={() => resume.mutate()}
          >
            Keep my plan
          </Button>
        )}
        {error && <p className="mt-2">{apiErrorState(error).message}</p>}
      </Alert>
    );
  }
  const over = billing.meters.filter((m) => m.over);
  if (over.length > 0) {
    return (
      <Alert tone="warning">
        Your organisation is over the {billing.plan.name} plan’s limit for{' '}
        {over.map((m) => LIMIT_LABELS[m.key].toLowerCase()).join(', ')}. Nothing is deleted, but
        adding more is paused until you upgrade.
      </Alert>
    );
  }
  return null;
}

// ---- Current plan and usage ---------------------------------------------------

function CurrentPlanCard({ billing, canManage }: { billing: BillingOverview; canManage: boolean }) {
  const cardLink = useCardLink();
  const { plan } = billing;
  const paid = billing.status !== null && billing.status !== 'cancelled' && billing.provider;
  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-sm font-medium text-ink-500">Current plan</h2>
          <p className="mt-1 flex items-center gap-2 text-xl font-semibold text-ink-900">
            {plan.name}
            {billing.status && billing.status !== 'cancelled' && (
              <Badge
                tone={
                  billing.status === 'active'
                    ? 'success'
                    : billing.status === 'past_due'
                      ? 'danger'
                      : 'warning'
                }
              >
                {PLAN_SUBSCRIPTION_STATUS_LABELS[billing.status]}
              </Badge>
            )}
          </p>
          <p className="mt-1 text-sm text-ink-500">
            {plan.priceMinor > 0 ? `${formatRand(plan.priceMinor)} a month` : 'No charge'}
            {paid && billing.currentPeriodEnd && billing.status === 'active'
              ? ` · renews on ${formatDate(billing.currentPeriodEnd)}`
              : ''}
          </p>
        </div>
        {canManage && paid && (
          <Button
            variant="secondary"
            size="sm"
            loading={cardLink.isPending}
            onClick={() =>
              cardLink.mutate(undefined, {
                onSuccess: ({ url }) => window.open(url, '_blank', 'noopener'),
              })
            }
          >
            Update card
          </Button>
        )}
      </div>
      {cardLink.error && (
        <Alert tone="danger" className="mt-3">
          {apiErrorState(cardLink.error).message}
        </Alert>
      )}
    </Card>
  );
}

function Meter({ meter }: { meter: UsageMeter }) {
  const percent = meter.share === null ? 0 : Math.round(meter.share * 100);
  const label = LIMIT_LABELS[meter.key];
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <span className="font-medium text-ink-800">{label}</span>
        <span className={cn('tabular-nums', meter.over ? 'text-danger-700' : 'text-ink-600')}>
          {meter.limit === 0 && meter.used === 0
            ? 'Not included'
            : `${number(meter.used)} of ${limitText(meter.limit).toLowerCase()}`}
        </span>
      </div>
      {meter.limit !== null && meter.limit > 0 && (
        <div
          role="progressbar"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          className="mt-1.5 h-2 overflow-hidden rounded-full bg-ink-100"
        >
          <div
            className={cn(
              'h-full rounded-full',
              // Full is a warning; only going over is an error.
              meter.over ? 'bg-danger-600' : percent >= 80 ? 'bg-warning-600' : 'bg-brand-600',
            )}
            style={{ width: `${percent}%` }}
          />
        </div>
      )}
    </div>
  );
}

function UsageCard({ billing }: { billing: BillingOverview }) {
  return (
    <Card className="p-5">
      <h2 className="text-base font-semibold text-ink-900">Usage</h2>
      <p className="mt-1 text-sm text-ink-500">
        Monthly counts start again on {formatDate(billing.usageResetsAt)}.
      </p>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        {billing.meters.map((m) => (
          <Meter key={m.key} meter={m} />
        ))}
      </div>
    </Card>
  );
}

// ---- Plans ----------------------------------------------------------------------

function PlanAction({
  plan,
  billing,
  onError,
}: {
  plan: PlanSummary;
  billing: BillingOverview;
  onError: (message: string | null) => void;
}) {
  const checkout = useCheckout();
  const change = useChangePlan();
  const current = billing.plan;
  const subscribed =
    billing.status !== null && billing.status !== 'cancelled' && billing.provider !== null;

  if (plan.key === current.key) {
    return <p className="text-sm font-medium text-ink-500">Your current plan</p>;
  }
  if (!plan.selfServe) {
    return <p className="text-sm text-ink-500">Arranged with us. Contact us to discuss.</p>;
  }
  if (plan.key === 'free') {
    if (!subscribed || billing.status === 'non_renewing') return null;
    return (
      <ConfirmButton
        variant="secondary"
        size="sm"
        confirmLabel="Cancel at period end"
        loading={change.isPending}
        onConfirm={() =>
          change.mutate('free', { onError: (e) => onError(apiErrorState(e).message) })
        }
      >
        Move to Free
      </ConfirmButton>
    );
  }
  if (subscribed && plan.priceMinor < current.priceMinor) {
    if (billing.pendingPlanKey === plan.key) {
      return <p className="text-sm text-ink-500">Starts {formatDate(billing.currentPeriodEnd)}</p>;
    }
    return (
      <ConfirmButton
        variant="secondary"
        size="sm"
        confirmLabel={`Switch on ${formatDate(billing.currentPeriodEnd)}`}
        loading={change.isPending}
        onConfirm={() =>
          change.mutate(plan.key, { onError: (e) => onError(apiErrorState(e).message) })
        }
      >
        Switch at period end
      </ConfirmButton>
    );
  }
  return (
    <Button
      size="sm"
      loading={checkout.isPending}
      onClick={() => {
        onError(null);
        checkout.mutate(plan.key, {
          onSuccess: ({ authorizationUrl }) => window.location.assign(authorizationUrl),
          onError: (e) => onError(apiErrorState(e).message),
        });
      }}
    >
      {current.key === 'free' ? `Choose ${plan.name}` : `Upgrade to ${plan.name}`}
    </Button>
  );
}

function PlansCard({ billing, canManage }: { billing: BillingOverview; canManage: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const shown = ['contacts', 'monthlyEmails', 'users', 'automations'] as const satisfies Array<
    keyof PlanSummary['limits']
  >;
  return (
    <Card className="p-5">
      <h2 className="text-base font-semibold text-ink-900">Plans</h2>
      <p className="mt-1 text-sm text-ink-500">
        Prices are per month in rand{billing.vatRate > 0 ? ', VAT included' : ''}. Upgrades are paid
        in full from today and the old plan stops renewing; moving to a cheaper plan happens when
        the paid month ends.
      </p>
      {error && (
        <Alert tone="danger" className="mt-3">
          {error}
        </Alert>
      )}
      <ul className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {billing.plans
          .filter((p) => p.selfServe || p.key === billing.plan.key || p.key === 'enterprise')
          .map((p) => (
            <li
              key={p.key}
              className={cn(
                'flex flex-col gap-3 rounded-lg border p-4',
                p.key === billing.plan.key ? 'border-brand-300 bg-brand-50/40' : 'border-ink-200',
              )}
            >
              <div>
                <h3 className="font-semibold text-ink-900">{p.name}</h3>
                <p className="text-sm text-ink-600">
                  {p.selfServe
                    ? p.priceMinor > 0
                      ? `${formatRand(p.priceMinor)} / month`
                      : 'Free'
                    : 'Custom'}
                </p>
              </div>
              <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-sm">
                {shown.map((k) => (
                  <div key={k} className="contents">
                    <dt className="text-ink-500">
                      {LIMIT_LABELS[k].replace(' this month', ' a month')}
                    </dt>
                    <dd className="text-right tabular-nums text-ink-800">
                      {limitText(p.limits[k])}
                    </dd>
                  </div>
                ))}
              </dl>
              {canManage && (
                <div className="mt-auto">
                  <PlanAction plan={p} billing={billing} onError={setError} />
                </div>
              )}
            </li>
          ))}
      </ul>
    </Card>
  );
}

function CancelCard({ billing }: { billing: BillingOverview }) {
  const cancel = useCancelPlan();
  if (billing.status !== 'active' && billing.status !== 'past_due') return null;
  if (!billing.provider) return null;
  return (
    <Card className="p-5">
      <h2 className="text-base font-semibold text-ink-900">Cancel plan</h2>
      <p className="mt-1 text-sm text-ink-500">
        The {billing.plan.name} plan stays until {formatDate(billing.currentPeriodEnd)}, then the
        Free plan’s limits apply. Nothing is deleted, and you can undo it before then.
      </p>
      <div className="mt-3">
        <ConfirmButton
          variant="secondary"
          size="sm"
          confirmLabel="Yes, cancel at period end"
          loading={cancel.isPending}
          onConfirm={() => cancel.mutate()}
        >
          Cancel plan
        </ConfirmButton>
      </div>
      {cancel.error && (
        <Alert tone="danger" className="mt-3">
          {apiErrorState(cancel.error).message}
        </Alert>
      )}
    </Card>
  );
}

// ---- Billing details and invoices ---------------------------------------------

function ProfileCard({ billing }: { billing: BillingOverview }) {
  const save = useSaveProfile();
  const [form, setForm] = useState({
    legalName: billing.profile.legalName ?? '',
    address: billing.profile.address ?? '',
    vatNumber: billing.profile.vatNumber ?? '',
    billingEmail: billing.profile.billingEmail ?? '',
  });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [saved, setSaved] = useState(false);

  function submit(e: FormEvent) {
    e.preventDefault();
    setSaved(false);
    const parsed = billingProfileSchema.safeParse(form);
    if (!parsed.success) {
      setErrors(zodFieldErrors(parsed.error));
      return;
    }
    setErrors({});
    save.mutate(form, {
      onSuccess: () => setSaved(true),
      onError: (err) => setErrors(apiErrorState(err).fields),
    });
  }

  return (
    <Card className="p-5">
      <h2 className="text-base font-semibold text-ink-900">Billing details</h2>
      <p className="mt-1 text-sm text-ink-500">
        Shown on invoices issued from now on. Billing emails go to the owners and, if set, the
        billing email.
      </p>
      <form className="mt-4 grid gap-4 sm:grid-cols-2" onSubmit={submit} noValidate>
        <TextField
          label="Registered name"
          value={form.legalName}
          error={errors.legalName}
          onChange={(e) => setForm({ ...form, legalName: e.target.value })}
        />
        <TextField
          label="VAT number"
          value={form.vatNumber}
          error={errors.vatNumber}
          onChange={(e) => setForm({ ...form, vatNumber: e.target.value })}
        />
        <div className="sm:col-span-2">
          <TextAreaField
            label="Address"
            rows={3}
            value={form.address}
            error={errors.address}
            onChange={(e) => setForm({ ...form, address: e.target.value })}
          />
        </div>
        <TextField
          label="Billing email"
          type="email"
          value={form.billingEmail}
          error={errors.billingEmail}
          onChange={(e) => setForm({ ...form, billingEmail: e.target.value })}
        />
        <div className="flex items-end gap-3 sm:col-span-2">
          <Button type="submit" loading={save.isPending}>
            Save details
          </Button>
          {saved && (
            <span role="status" className="text-sm text-success-700">
              Saved
            </span>
          )}
        </div>
      </form>
    </Card>
  );
}

function InvoicesCard() {
  const invoices = useInvoices();
  return (
    <Card className="p-5">
      <h2 className="text-base font-semibold text-ink-900">Billing history</h2>
      {invoices.isPending ? (
        <Spinner className="mt-4 h-5 w-5" label="Loading invoices" />
      ) : invoices.isError ? (
        <Alert tone="danger" className="mt-3">
          The invoices could not be loaded.
        </Alert>
      ) : invoices.data.length === 0 ? (
        <p className="mt-2 text-sm text-ink-500">No invoices yet.</p>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-ink-500">
              <tr>
                <th className="py-2 pr-4 font-medium">Invoice</th>
                <th className="py-2 pr-4 font-medium">Date</th>
                <th className="py-2 pr-4 font-medium">Plan</th>
                <th className="py-2 pr-4 text-right font-medium">Amount</th>
                <th className="py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ink-100">
              {invoices.data.map((i) => (
                <tr key={i.id}>
                  <td className="py-2 pr-4">
                    <Link
                      to={`/app/settings/billing/invoices/${i.id}`}
                      className="font-medium text-brand-700 hover:underline"
                    >
                      {i.number}
                    </Link>
                  </td>
                  <td className="py-2 pr-4 text-ink-700">{formatDate(i.paidAt ?? i.createdAt)}</td>
                  <td className="py-2 pr-4 text-ink-700">{i.planName}</td>
                  <td className="py-2 pr-4 text-right tabular-nums text-ink-800">
                    {formatRand(i.totalMinor)}
                  </td>
                  <td className="py-2">
                    <Badge tone={i.status === 'paid' ? 'success' : 'danger'}>
                      {i.status === 'paid' ? 'Paid' : 'Failed'}
                    </Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

export default function BillingPage() {
  const canRead = useCan('billing:read');
  const canManage = useCan('billing:manage');
  const billing = useBilling(canRead);
  const outcome = useCheckoutReturn();

  if (!canRead) {
    return (
      <PageHeader title="Billing" description="Ask an owner of this organisation about its plan." />
    );
  }
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Billing" description="Your plan, usage, invoices and billing details." />
      <CheckoutResult outcome={outcome} />
      {billing.isPending ? (
        <Spinner className="h-6 w-6" label="Loading billing" />
      ) : billing.isError ? (
        <Alert tone="danger">Billing could not be loaded. Try again in a moment.</Alert>
      ) : (
        <>
          <StatusBanner billing={billing.data} canManage={canManage} />
          <CurrentPlanCard billing={billing.data} canManage={canManage} />
          <UsageCard billing={billing.data} />
          <PlansCard billing={billing.data} canManage={canManage} />
          {canManage && <CancelCard billing={billing.data} />}
          {canManage && <ProfileCard billing={billing.data} />}
          <InvoicesCard />
        </>
      )}
    </div>
  );
}
