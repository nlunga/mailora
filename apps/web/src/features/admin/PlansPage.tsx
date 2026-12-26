import { useState, type FormEvent } from 'react';
import {
  LIMIT_KEYS,
  LIMIT_LABELS,
  formatRand,
  type AdminPlan,
  type PlanLimits,
} from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Checkbox } from '../../components/ui/Checkbox';
import { PageHeader } from '../../components/ui/PageHeader';
import { Spinner } from '../../components/ui/Spinner';
import { TextField } from '../../components/ui/TextField';
import { AdminError } from './AdminLayout';
import { usePlans, useUpdatePlan } from './api';
import { number } from './shared';

function PlanForm({ plan }: { plan: AdminPlan }) {
  const update = useUpdatePlan();
  const [name, setName] = useState(plan.name);
  const [price, setPrice] = useState((plan.priceMinor / 100).toFixed(2));
  const [selfServe, setSelfServe] = useState(plan.selfServe);
  const [limits, setLimits] = useState<Record<string, string>>(
    Object.fromEntries(
      LIMIT_KEYS.map((k) => [k, plan.limits[k] === null ? '' : String(plan.limits[k])]),
    ),
  );
  const [reason, setReason] = useState('');
  const [saved, setSaved] = useState(false);

  const priceMinor = Math.round(Number(price.replace(',', '.')) * 100);
  const priceChanged = priceMinor !== plan.priceMinor;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setSaved(false);
    const parsed = Object.fromEntries(
      LIMIT_KEYS.map((k) => [k, limits[k]!.trim() === '' ? null : Number(limits[k])]),
    ) as PlanLimits;
    update.mutate(
      { key: plan.key, name, priceMinor, selfServe, limits: parsed, reason },
      {
        onSuccess: () => {
          setSaved(true);
          setReason('');
        },
      },
    );
  };

  return (
    <form
      onSubmit={submit}
      className="flex flex-col gap-4 rounded-lg border border-ink-200 bg-white p-4"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold text-ink-900">
          {plan.name} <span className="text-sm font-normal text-ink-500">({plan.key})</span>
        </h2>
        <p className="text-sm text-ink-500">
          {formatRand(plan.priceMinor)} a month · {number(plan.subscribers)} subscribed
        </p>
      </div>
      {!plan.hasProviderPlan && (
        <Alert tone="warning">
          This plan has no Paystack plan at its current price. Run{' '}
          <code className="text-xs">npm run billing:sync-plans</code> before anyone can buy it.
        </Alert>
      )}
      <div className="grid gap-4 sm:grid-cols-3">
        <TextField
          label="Name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={60}
          required
        />
        <TextField
          label="Price a month (R, VAT included)"
          inputMode="decimal"
          value={price}
          onChange={(e) => setPrice(e.target.value)}
          disabled={plan.key === 'free'}
          hint={
            priceChanged && plan.key !== 'free'
              ? 'Existing subscribers keep their price.'
              : undefined
          }
        />
        <Checkbox
          label="Sold in the app"
          checked={selfServe}
          onChange={(e) => setSelfServe(e.target.checked)}
          className="sm:mt-7"
        />
      </div>
      <fieldset className="grid gap-4 sm:grid-cols-4">
        <legend className="mb-2 text-sm font-medium text-ink-800">
          Limits (blank means unlimited)
        </legend>
        {LIMIT_KEYS.map((k) => (
          <TextField
            key={k}
            label={LIMIT_LABELS[k]}
            inputMode="numeric"
            pattern="[0-9]*"
            value={limits[k]}
            onChange={(e) => setLimits({ ...limits, [k]: e.target.value })}
          />
        ))}
      </fieldset>
      <TextField
        label="Reason for the change"
        hint="Goes in the audit log."
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        minLength={3}
        maxLength={500}
        required
      />
      {update.isError && <Alert tone="danger">{update.error.message}</Alert>}
      <div className="flex items-center gap-3">
        <Button
          type="submit"
          loading={update.isPending}
          disabled={!Number.isFinite(priceMinor) || priceMinor < 0 || reason.trim().length < 3}
        >
          Save {plan.name}
        </Button>
        {saved && (
          <span role="status" className="text-sm text-success-700">
            Saved. New limits apply straight away.
          </span>
        )}
      </div>
    </form>
  );
}

export default function PlansPage() {
  const plans = usePlans();
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Plans"
        description="Prices, limits and which plans are sold in the app. A limit applies to everyone on the plan as soon as it is saved; nothing is deleted when a limit drops below usage."
      />
      {plans.isError && <AdminError error={plans.error} />}
      {plans.isPending && <Spinner label="Loading" />}
      {plans.data?.data.map((p) => (
        <PlanForm key={p.key} plan={p} />
      ))}
    </div>
  );
}
