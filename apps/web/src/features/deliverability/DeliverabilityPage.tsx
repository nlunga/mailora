import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import {
  DELIVERABILITY_THRESHOLDS,
  RECIPIENT_FAILURE_LABELS,
  SOFT_BOUNCE_LIMITS,
  type DeliverabilityOverview,
  type DomainIssue,
} from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { PageHeader } from '../../components/ui/PageHeader';
import { Spinner } from '../../components/ui/Spinner';
import { SelectField } from '../../components/ui/SelectField';
import { TextField } from '../../components/ui/TextField';
import { ApiError } from '../../lib/api';
import { timeAgo } from '../../lib/time';
import { useCan } from '../auth/session';
import {
  useAddDomain,
  useDeliverability,
  useSendingDomains,
  useUpdateDeliverabilitySettings,
} from './api';
import { SendsChart } from './SendsChart';
import { domainState, dmarcLabel, percent, spfLabel } from './status';

const numberFormat = new Intl.NumberFormat();
const REASONS: Record<string, string> = {
  unsubscribed: 'Unsubscribed',
  suppressed: 'Suppressed by your team',
  bounced: 'Bounced',
};

export default function DeliverabilityPage() {
  const overview = useDeliverability();
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Deliverability"
        description="Your sending domains and how your recent campaigns were received. Mailora cannot see or promise inbox placement: these are the signals mailbox providers send back."
      />
      {overview.isPending && (
        <div className="flex justify-center py-12 text-ink-500">
          <Spinner className="size-5" label="Loading deliverability" />
        </div>
      )}
      {overview.isError && <Alert tone="danger">{overview.error.message}</Alert>}
      {overview.data && <Warnings warnings={overview.data.warnings} />}
      <DomainsCard />
      {overview.data && <Overview data={overview.data} />}
      {overview.data && (
        <SoftBounceCard
          key={String(overview.data.softBounceLimit)}
          limit={overview.data.softBounceLimit}
        />
      )}
    </div>
  );
}

/** When repeated soft bounces mark an address bounced (ADR-0030). */
function SoftBounceCard({ limit }: { limit: number | null }) {
  const canManage = useCan('deliverability:manage');
  const update = useUpdateDeliverabilitySettings();
  const [value, setValue] = useState(limit === null ? 'off' : String(limit));
  const chosen = value === 'off' ? null : Number(value);
  const options = [
    { value: 'off', label: 'Never' },
    ...Array.from({ length: SOFT_BOUNCE_LIMITS.max - SOFT_BOUNCE_LIMITS.min + 1 }, (_, i) => {
      const n = SOFT_BOUNCE_LIMITS.min + i;
      return { value: String(n), label: `After ${n} in a row` };
    }),
  ];
  return (
    <Card className="p-5">
      <h2 className="text-base font-semibold text-ink-900">Soft bounces</h2>
      <p className="mt-0.5 text-sm text-ink-500">
        A soft bounce is a temporary refusal, such as a full mailbox. An address that keeps refusing
        is treated as bounced, so it is no longer emailed. An email delivered to it starts the count
        again.
      </p>
      <form
        className="mt-4 flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          update.mutate({ softBounceLimit: chosen });
        }}
      >
        <SelectField
          label="Treat an address as bounced"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          options={options}
          disabled={!canManage}
          className="min-w-56"
        />
        {canManage && (
          <Button type="submit" disabled={chosen === limit} loading={update.isPending}>
            Save
          </Button>
        )}
      </form>
      {update.isError && (
        <Alert tone="danger" className="mt-3">
          {update.error.message}
        </Alert>
      )}
    </Card>
  );
}

function Warnings({ warnings }: { warnings: DomainIssue[] }) {
  if (warnings.length === 0) return null;
  return (
    <section aria-label="Warnings" className="flex flex-col gap-2">
      {warnings.map((w) => (
        <Alert key={w.code + w.message} tone={w.severity === 'error' ? 'danger' : 'warning'}>
          {w.message}
        </Alert>
      ))}
    </section>
  );
}

function DomainsCard() {
  const canManage = useCan('deliverability:manage');
  const domains = useSendingDomains();
  return (
    <Card className="overflow-hidden">
      <div className="border-b border-ink-100 px-5 py-4">
        <h2 className="text-base font-semibold text-ink-900">Sending domains</h2>
        <p className="mt-0.5 text-sm text-ink-500">
          Campaigns send from a verified domain (or one of its subdomains), signed with DKIM so
          receivers can tell the mail is really yours.
        </p>
      </div>
      {domains.isPending && (
        <div className="flex justify-center py-8 text-ink-500">
          <Spinner className="size-5" label="Loading domains" />
        </div>
      )}
      {domains.isError && (
        <div className="p-5">
          <Alert tone="danger">{domains.error.message}</Alert>
        </div>
      )}
      {domains.data && domains.data.length === 0 && (
        <p className="px-5 py-6 text-sm text-ink-500">
          {canManage
            ? 'No sending domains yet. Add the domain your campaigns send from.'
            : 'No sending domains yet. An owner or admin can add one.'}
        </p>
      )}
      {domains.data && domains.data.length > 0 && (
        <ul className="divide-y divide-ink-100">
          {domains.data.map((d) => {
            const state = domainState(d);
            return (
              <li
                key={d.id}
                className="flex flex-col gap-2 px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      to={`/app/deliverability/domains/${d.id}`}
                      className="font-medium text-ink-900 hover:text-brand-700"
                    >
                      {d.domain}
                    </Link>
                    <Badge tone={state.tone}>{state.label}</Badge>
                    {d.checking && (
                      <span className="inline-flex items-center gap-1 text-xs text-ink-500">
                        <Spinner className="size-3" label="" /> Checking…
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-ink-500">
                    SPF: {spfLabel(d.spf.status)} · DMARC: {dmarcLabel(d.dmarc.status)}
                    {d.lastCheckedAt && <> · checked {timeAgo(d.lastCheckedAt)}</>}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {canManage && <AddDomainForm />}
    </Card>
  );
}

function AddDomainForm() {
  const add = useAddDomain();
  const navigate = useNavigate();
  const [domain, setDomain] = useState('');
  const [error, setError] = useState<string | undefined>();

  function submit(e: FormEvent) {
    e.preventDefault();
    setError(undefined);
    add.mutate(domain.trim(), {
      onSuccess: (created) => navigate(`/app/deliverability/domains/${created.id}`),
      onError: (err) =>
        setError(
          err instanceof ApiError ? (err.fieldErrors.domain?.[0] ?? err.message) : err.message,
        ),
    });
  }

  return (
    <form
      onSubmit={submit}
      className="flex flex-col gap-3 border-t border-ink-100 bg-ink-50/50 px-5 py-4 sm:flex-row sm:items-start"
    >
      <div className="flex-1">
        <TextField
          label="Domain"
          placeholder="example.com"
          value={domain}
          onChange={(e) => setDomain(e.target.value)}
          error={error}
          autoComplete="off"
          spellCheck={false}
        />
      </div>
      <Button type="submit" loading={add.isPending} disabled={!domain.trim()} className="sm:mt-6">
        Add domain
      </Button>
    </form>
  );
}

function Stat({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: 'warning' | 'danger';
}) {
  return (
    <div className="rounded-md border border-ink-100 px-4 py-3">
      <dt className="text-xs font-medium text-ink-500">{label}</dt>
      <dd className="mt-1 flex items-center gap-2 text-xl font-semibold text-ink-900 tabular-nums">
        {value}
        {tone && <Badge tone={tone}>{tone === 'danger' ? 'Too high' : 'High'}</Badge>}
      </dd>
      {hint && <p className="mt-0.5 text-xs text-ink-500">{hint}</p>}
    </div>
  );
}

function rateTone(rate: number | null, warning: number, critical: number) {
  if (rate === null || rate < warning) return undefined;
  return rate >= critical ? ('danger' as const) : ('warning' as const);
}

function Overview({ data }: { data: DeliverabilityOverview }) {
  const T = DELIVERABILITY_THRESHOLDS;
  const tooFew = `Shown from ${numberFormat.format(T.minimumVolume)} emails`;
  return (
    <>
      <Card className="p-5">
        <h2 className="text-base font-semibold text-ink-900">Last {data.periodDays} days</h2>
        <dl className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Sent" value={numberFormat.format(data.totals.sent)} />
          <Stat
            label="Hard bounce rate"
            value={percent(data.bounceRate)}
            hint={
              data.bounceRate === null
                ? tooFew
                : `${numberFormat.format(data.totals.hardBounces)} addresses · keep under ${percent(T.bounceRateWarning)}`
            }
            tone={rateTone(data.bounceRate, T.bounceRateWarning, T.bounceRateCritical)}
          />
          <Stat
            label="Spam complaint rate"
            value={percent(data.complaintRate)}
            hint={
              data.complaintRate === null
                ? tooFew
                : `${numberFormat.format(data.totals.complaints)} complaints · keep under ${percent(T.complaintRateWarning)}`
            }
            tone={rateTone(data.complaintRate, T.complaintRateWarning, T.complaintRateCritical)}
          />
          <Stat label="Unsubscribes" value={numberFormat.format(data.totals.unsubscribes)} />
        </dl>
        <div className="mt-6">
          <h3 className="mb-2 text-sm font-medium text-ink-900">Emails sent per day</h3>
          <SendsChart days={data.days} />
        </div>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="text-base font-semibold text-ink-900">Not sent</h2>
          <p className="mt-0.5 text-sm text-ink-500">
            Recipients of campaigns started in the period who did not get the email.
          </p>
          {data.failures.length === 0 && data.totals.skipped === 0 ? (
            <p className="mt-4 text-sm text-ink-500">Nothing to report.</p>
          ) : (
            <dl className="mt-4 divide-y divide-ink-100 text-sm">
              {data.failures.map((f) => (
                <div key={f.failure} className="flex justify-between py-2">
                  <dt className="text-ink-700">{RECIPIENT_FAILURE_LABELS[f.failure]}</dt>
                  <dd className="font-medium text-ink-900 tabular-nums">
                    {numberFormat.format(f.count)}
                  </dd>
                </div>
              ))}
              {data.totals.skipped > 0 && (
                <div className="flex justify-between py-2">
                  <dt className="text-ink-700">
                    Skipped (unsubscribed or suppressed before their turn)
                  </dt>
                  <dd className="font-medium text-ink-900 tabular-nums">
                    {numberFormat.format(data.totals.skipped)}
                  </dd>
                </div>
              )}
            </dl>
          )}
        </Card>

        <Card className="p-5">
          <h2 className="text-base font-semibold text-ink-900">Suppression</h2>
          <p className="mt-0.5 text-sm text-ink-500">
            Addresses Mailora will never email again for your organisation.
          </p>
          <dl className="mt-4 divide-y divide-ink-100 text-sm">
            {data.suppression.byReason.map((r) => (
              <div key={r.reason} className="flex justify-between py-2">
                <dt className="text-ink-700">{REASONS[r.reason] ?? r.reason}</dt>
                <dd className="font-medium text-ink-900 tabular-nums">
                  {numberFormat.format(r.count)}
                </dd>
              </div>
            ))}
            <div className="flex justify-between py-2">
              <dt className="text-ink-700">Contacts marked bounced</dt>
              <dd className="font-medium text-ink-900 tabular-nums">
                {numberFormat.format(data.suppression.bouncedContacts)}
              </dd>
            </div>
            <div className="flex justify-between py-2">
              <dt className="text-ink-700">Contacts suppressed</dt>
              <dd className="font-medium text-ink-900 tabular-nums">
                {numberFormat.format(data.suppression.suppressedContacts)}
              </dd>
            </div>
          </dl>
        </Card>
      </div>

      <Card className="p-5">
        <h2 className="text-base font-semibold text-ink-900">Sending</h2>
        <dl className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Stat label="Last 24 hours" value={numberFormat.format(data.sending.sentLast24Hours)} />
          <Stat
            label="Daily average"
            value={numberFormat.format(data.sending.dailyAverage)}
            hint="Over the 29 days before that"
          />
          <Stat
            label="Sending speed"
            value={`${numberFormat.format(data.sending.ratePerSecond)}/s`}
            hint="Shared by every organisation on this server"
          />
        </dl>
        {data.automaticPauses.length > 0 && (
          <div className="mt-6">
            <h3 className="text-sm font-medium text-ink-900">Paused automatically</h3>
            <ul className="mt-2 divide-y divide-ink-100 text-sm">
              {data.automaticPauses.map((p) => (
                <li key={p.campaignId + p.pausedAt} className="py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      to={`/app/campaigns/${p.campaignId}`}
                      className="font-medium text-ink-900 hover:text-brand-700"
                    >
                      {p.name}
                    </Link>
                    {p.stillPaused && <Badge tone="warning">Still paused</Badge>}
                    <span className="text-xs text-ink-500">{timeAgo(p.pausedAt)}</span>
                  </div>
                  <p className="mt-0.5 text-ink-600">{p.reason}</p>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Card>
    </>
  );
}
