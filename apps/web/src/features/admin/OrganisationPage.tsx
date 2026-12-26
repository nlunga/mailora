import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { PLAN_KEYS, formatRand, type PlanKey } from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { PageHeader } from '../../components/ui/PageHeader';
import { SelectField } from '../../components/ui/SelectField';
import { Spinner } from '../../components/ui/Spinner';
import { AdminError } from './AdminLayout';
import {
  useAssignPlan,
  useLockUser,
  useOrganisation,
  useReleaseDomain,
  useSetOrganisationStatus,
} from './api';
import { formatDate, number, ReasonDialog, Stat } from './shared';

type Dialog =
  | { kind: 'status' }
  | { kind: 'plan' }
  | { kind: 'release'; domainId: string; domain: string }
  | { kind: 'lock'; userId: string; email: string; locked: boolean };

export default function OrganisationPage() {
  const { id = '' } = useParams();
  const detail = useOrganisation(id);
  const setStatus = useSetOrganisationStatus(id);
  const assignPlan = useAssignPlan(id);
  const release = useReleaseDomain(id);
  const lock = useLockUser();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [planKey, setPlanKey] = useState<PlanKey>('enterprise');
  const [notice, setNotice] = useState<{ tone: 'success' | 'warning'; text: string } | null>(null);

  if (detail.isPending) return <Spinner label="Loading" />;
  if (detail.isError) return <AdminError error={detail.error} />;
  const d = detail.data;
  const suspended = d.organisation.status === 'suspended';
  const close = () => {
    setDialog(null);
    setStatus.reset();
    assignPlan.reset();
    release.reset();
    lock.reset();
  };

  return (
    <div className="flex flex-col gap-6">
      <Link to="/admin/organisations" className="text-sm text-brand-700 hover:underline">
        ← Organisations
      </Link>
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      <PageHeader
        title={d.organisation.name}
        description={
          <>
            {d.organisation.slug} · created {formatDate(d.organisation.createdAt)}{' '}
            {suspended && <Badge tone="danger">suspended</Badge>}
          </>
        }
        actions={
          <>
            <Button variant="secondary" onClick={() => setDialog({ kind: 'plan' })}>
              Assign plan
            </Button>
            <Button
              variant={suspended ? 'primary' : 'danger'}
              onClick={() => setDialog({ kind: 'status' })}
            >
              {suspended ? 'Reactivate' : 'Suspend'}
            </Button>
          </>
        }
      />

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Contacts" value={number(d.usage.contacts)} />
        <Stat label="Emails this month" value={number(d.usage.emailsThisMonth)} />
        <Stat
          label="Campaigns"
          value={number(d.usage.campaigns)}
          hint={`${number(d.usage.automations)} automations`}
        />
        <Stat
          label="Sent, 30 days"
          value={number(d.sendingLast30Days.sent)}
          hint={`${number(d.sendingLast30Days.bounced)} bounced · ${number(d.sendingLast30Days.complained)} complaints`}
        />
      </div>

      <section className="rounded-lg border border-ink-200 bg-white p-4">
        <h2 className="text-sm font-semibold text-ink-900">Subscription</h2>
        {d.subscription ? (
          <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
            <dt className="text-ink-500">Plan</dt>
            <dd>{d.subscription.planKey}</dd>
            <dt className="text-ink-500">Status</dt>
            <dd>{d.subscription.status.replace('_', ' ')}</dd>
            <dt className="text-ink-500">Paid through</dt>
            <dd>{d.subscription.provider}</dd>
            <dt className="text-ink-500">Period ends</dt>
            <dd>{formatDate(d.subscription.currentPeriodEnd)}</dd>
            {d.subscription.pendingPlanKey && (
              <>
                <dt className="text-ink-500">Changing to</dt>
                <dd>{d.subscription.pendingPlanKey}</dd>
              </>
            )}
          </dl>
        ) : (
          <p className="mt-2 text-sm text-ink-600">Free plan (no subscription).</p>
        )}
        <p className="mt-2 text-xs text-ink-500">
          API requests this month: {number(d.usage.apiRequestsThisMonth)} · audiences:{' '}
          {number(d.usage.audiences)}
        </p>
        {d.invoices.length > 0 && (
          <ul className="mt-3 divide-y divide-ink-100 text-sm">
            {d.invoices.map((i) => (
              <li key={i.number} className="flex justify-between gap-2 py-1.5">
                <span>
                  {i.number} · {i.planName}
                </span>
                <span className="text-ink-600">
                  {formatRand(i.totalMinor)} · {i.status} · {formatDate(i.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-lg border border-ink-200 bg-white p-4">
        <h2 className="text-sm font-semibold text-ink-900">Members</h2>
        <ul className="mt-2 divide-y divide-ink-100 text-sm">
          {d.members.map((m) => (
            <li key={m.userId} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>
                <span className="font-medium text-ink-900">{m.name}</span>{' '}
                <span className="text-ink-600">{m.email}</span> · {m.role.replace('_', ' ')}{' '}
                {!m.emailVerified && <Badge>unverified</Badge>}{' '}
                {m.locked && <Badge tone="danger">locked</Badge>}
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() =>
                  setDialog({ kind: 'lock', userId: m.userId, email: m.email, locked: !m.locked })
                }
              >
                {m.locked ? 'Unlock' : 'Lock'}
              </Button>
            </li>
          ))}
        </ul>
      </section>

      <section className="rounded-lg border border-ink-200 bg-white p-4">
        <h2 className="text-sm font-semibold text-ink-900">Sending domains</h2>
        {d.domains.length === 0 ? (
          <p className="mt-2 text-sm text-ink-500">None.</p>
        ) : (
          <ul className="mt-2 divide-y divide-ink-100 text-sm">
            {d.domains.map((dm) => {
              const verified = dm.dkimStatus === 'verified' && dm.providerStatus === 'verified';
              return (
                <li key={dm.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span>
                    <span className="font-medium">{dm.domain}</span>{' '}
                    <span className="text-ink-600">
                      DKIM {dm.dkimStatus.replace('_', ' ')} · provider {dm.providerStatus}
                      {dm.providerDetail ? ` (${dm.providerDetail.replaceAll('_', ' ')})` : ''}
                    </span>
                  </span>
                  {!verified && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        setDialog({ kind: 'release', domainId: dm.id, domain: dm.domain })
                      }
                    >
                      Release
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <Link
        to={`/admin/audit?organisationId=${id}`}
        className="text-sm text-brand-700 hover:underline"
      >
        This organisation’s audit log →
      </Link>

      {dialog?.kind === 'status' && (
        <ReasonDialog
          title={
            suspended ? `Reactivate ${d.organisation.name}?` : `Suspend ${d.organisation.name}?`
          }
          description={
            suspended
              ? 'Members can use Mailora again, forms come back, and campaigns paused by the suspension carry on. Webhook events that fell due meanwhile are not sent; the owner can keep a cancelled plan from Billing.'
              : 'Members lose access, sending and automations stop, public forms disappear and API keys stop working. Unsubscribes keep working. Nothing is deleted. A Paystack subscription stops renewing (the plan lasts to the end of its period).'
          }
          confirmLabel={suspended ? 'Reactivate' : 'Suspend'}
          danger={!suspended}
          pending={setStatus.isPending}
          error={setStatus.error?.message}
          onClose={close}
          onConfirm={(reason) =>
            setStatus.mutate(
              { status: suspended ? 'active' : 'suspended', reason },
              {
                onSuccess: (result) => {
                  close();
                  if (result.billing === 'renewal_stopped') {
                    setNotice({
                      tone: 'success',
                      text: 'Suspended. The Paystack subscription will not renew; the plan lasts to the end of its period.',
                    });
                  } else if (result.billing === 'failed') {
                    setNotice({
                      tone: 'warning',
                      text: 'Suspended, but Paystack could not be reached to stop the subscription renewing. Stop it in the Paystack dashboard.',
                    });
                  } else {
                    setNotice(null);
                  }
                },
              },
            )
          }
        />
      )}
      {dialog?.kind === 'plan' && (
        <ReasonDialog
          title="Assign a plan"
          description="A plan arranged outside the app (for example Enterprise), with no payment provider. Not possible while the organisation pays through Paystack: cancel that first."
          confirmLabel="Assign"
          pending={assignPlan.isPending}
          error={assignPlan.error?.message}
          onClose={close}
          onConfirm={(reason) => assignPlan.mutate({ planKey, reason }, { onSuccess: close })}
        >
          <SelectField
            label="Plan"
            value={planKey}
            onChange={(e) => setPlanKey(e.target.value as PlanKey)}
            options={PLAN_KEYS.map((k) => ({
              value: k,
              label: k === 'free' ? 'free (remove the plan)' : k,
            }))}
          />
        </ReasonDialog>
      )}
      {dialog?.kind === 'release' && (
        <ReasonDialog
          title={`Release ${dialog.domain}?`}
          description="Removes this organisation's unverified domain and its email provider identity, so another organisation that controls the domain can add it. Only for a domain that never finished verification or lost its DKIM record."
          confirmLabel="Release"
          danger
          pending={release.isPending}
          error={release.error?.message}
          onClose={close}
          onConfirm={(reason) =>
            release.mutate({ domainId: dialog.domainId, reason }, { onSuccess: close })
          }
        />
      )}
      {dialog?.kind === 'lock' && (
        <ReasonDialog
          title={dialog.locked ? `Lock ${dialog.email}?` : `Unlock ${dialog.email}?`}
          description={
            dialog.locked
              ? 'They are signed out everywhere and cannot sign in until unlocked, in every organisation they belong to.'
              : 'They can sign in again.'
          }
          confirmLabel={dialog.locked ? 'Lock' : 'Unlock'}
          danger={dialog.locked}
          pending={lock.isPending}
          error={lock.error?.message}
          onClose={close}
          onConfirm={(reason) =>
            lock.mutate(
              { userId: dialog.userId, locked: dialog.locked, reason },
              { onSuccess: () => void detail.refetch().then(close) },
            )
          }
        />
      )}
    </div>
  );
}
