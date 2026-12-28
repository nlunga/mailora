import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import type { DnsRecordInstruction } from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { CopyButton } from '../../components/ui/CopyButton';
import { Card } from '../../components/ui/Card';
import { ConfirmButton } from '../../components/ui/ConfirmButton';
import { PageHeader } from '../../components/ui/PageHeader';
import { Spinner } from '../../components/ui/Spinner';
import { timeAgo } from '../../lib/time';
import { useCan } from '../auth/session';
import {
  useCancelDkimRotation,
  useCheckDomain,
  useDeleteDomain,
  useSendingDomain,
  useStartDkimRotation,
} from './api';
import { TrackingDomainCard } from './TrackingDomainCard';
import { domainState, dmarcLabel, spfLabel } from './status';

const PURPOSE: Record<DnsRecordInstruction['purpose'], { title: string; why: string }> = {
  dkim: {
    title: 'DKIM',
    why: 'Proves you control the domain and lets receivers check every email really came from you. Required.',
  },
  dkim_next: {
    title: 'New DKIM key',
    why: 'The key Mailora switches to once this record is found. Add it beside the current DKIM record; do not replace that one.',
  },
  spf: {
    title: 'SPF',
    why: 'Lists the servers allowed to send for your domain. If you already have an SPF record, add the include to it: a domain must have only one.',
  },
  mail_from_mx: {
    title: 'MAIL FROM (MX)',
    why: 'Lets your emails carry your own domain as their return address, so SPF matches your domain as well as DKIM. Recommended. If your DNS host has no Priority field, put the priority and a space before the value.',
  },
  mail_from_spf: {
    title: 'MAIL FROM (SPF)',
    why: 'Allows the email provider to send with that return address. Publish it with the MX record above; Mailora checks it for you.',
  },
  tracking: {
    title: 'Tracking domain',
    why: 'Points your tracking domain at Mailora, so tracked links show your name. If your DNS host offers to proxy the record, turn that off.',
  },
  dmarc: {
    title: 'DMARC',
    why: 'Tells receivers what to do with mail that fails the checks. Gmail and Yahoo expect one from bulk senders. This starting policy only monitors.',
  },
};

function RecordRow({ record }: { record: DnsRecordInstruction }) {
  const purpose = PURPOSE[record.purpose];
  return (
    <li className="px-5 py-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium text-ink-900">{purpose.title}</h3>
        {record.done ? (
          <Badge tone="success">Published</Badge>
        ) : record.required ? (
          <Badge tone="warning">Needed</Badge>
        ) : (
          <Badge>Recommended</Badge>
        )}
      </div>
      <p className="mt-0.5 text-sm text-ink-500">{purpose.why}</p>
      {record.value.length > 255 && (
        <p className="mt-1 text-sm text-ink-500">
          This value is longer than 255 characters. Most DNS hosts split it for you; if yours asks
          for quoted strings (for example Amazon Route 53 or a zone file), split it into two parts
          in quotes, such as{' '}
          <span className="font-mono text-xs">"v=DKIM1; k=rsa; p=MIIB…" "…AQAB"</span>, with nothing
          removed.
        </p>
      )}
      <dl className="mt-3 grid gap-2 text-sm">
        {(
          [
            ['Type', record.type, false],
            ['Name', record.name, true],
            ...(record.priority === undefined
              ? []
              : ([['Priority', String(record.priority), false]] as const)),
            ['Value', record.value, true],
          ] as const
        ).map(([label, value, copy]) => (
          <div key={label} className="grid grid-cols-[4rem_1fr_auto] items-start gap-2">
            <dt className="pt-1 text-ink-500">{label}</dt>
            <dd className="min-w-0 rounded-sm bg-ink-50 px-2 py-1 font-mono text-xs break-all text-ink-900">
              {value}
            </dd>
            <div>
              {copy && (
                <CopyButton
                  value={value}
                  label={`${purpose.title} record ${label.toLowerCase()}`}
                />
              )}
            </div>
          </div>
        ))}
      </dl>
    </li>
  );
}

export default function DomainPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const canManage = useCan('deliverability:manage');
  const domain = useSendingDomain(id);
  const check = useCheckDomain();
  const remove = useDeleteDomain();
  const startRotation = useStartDkimRotation();
  const cancelRotation = useCancelDkimRotation();
  const [error, setError] = useState<string | null>(null);

  if (domain.isPending) {
    return (
      <div className="flex justify-center py-12 text-ink-500">
        <Spinner className="size-5" label="Loading domain" />
      </div>
    );
  }
  if (domain.isError) return <Alert tone="danger">{domain.error.message}</Alert>;
  const d = domain.data;
  const state = domainState(d);

  return (
    <div className="flex flex-col gap-6">
      <Link to="/app/deliverability" className="text-sm text-brand-700 hover:underline">
        ← Deliverability
      </Link>
      <PageHeader
        title={d.domain}
        description={
          d.ready
            ? 'Verified: campaigns can send from this domain and its subdomains.'
            : 'Publish the records below with your DNS host (where you manage the domain), then check again. Changes can take from a few minutes to a few hours to appear.'
        }
        actions={
          canManage && (
            <div className="flex gap-2">
              <Button
                variant="secondary"
                loading={check.isPending}
                disabled={d.checking}
                onClick={() => {
                  setError(null);
                  check.mutate(d.id, { onError: (err) => setError(err.message) });
                }}
              >
                {d.checking ? 'Checking…' : 'Check now'}
              </Button>
              <ConfirmButton
                confirmLabel="Remove domain?"
                loading={remove.isPending}
                onConfirm={() => {
                  setError(null);
                  remove.mutate(d.id, {
                    onSuccess: () => navigate('/app/deliverability'),
                    onError: (err) => setError(err.message),
                  });
                }}
              >
                Remove
              </ConfirmButton>
            </div>
          )
        }
      />
      {error && <Alert tone="danger">{error}</Alert>}

      <Card className="p-5">
        <div className="flex flex-wrap items-center gap-2" aria-live="polite">
          <Badge tone={state.tone}>{state.label}</Badge>
          {d.checking && (
            <span className="inline-flex items-center gap-1 text-sm text-ink-500">
              <Spinner className="size-3.5" /> Checking DNS…
            </span>
          )}
          <span className="text-sm text-ink-500">
            {d.lastCheckedAt ? `Last checked ${timeAgo(d.lastCheckedAt)}` : 'Not checked yet'}
          </span>
        </div>
        <dl className="mt-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-ink-500">DKIM</dt>
            <dd className="font-medium text-ink-900">
              {d.dkim.status === 'verified' ? 'Verified' : state.label}
            </dd>
          </div>
          <div>
            <dt className="text-ink-500">SPF</dt>
            <dd className="font-medium text-ink-900">{spfLabel(d.spf.status)}</dd>
          </div>
          <div>
            <dt className="text-ink-500">DMARC</dt>
            <dd className="font-medium text-ink-900">{dmarcLabel(d.dmarc.status)}</dd>
          </div>
        </dl>
        {d.issues.length > 0 && (
          <ul className="mt-4 flex flex-col gap-2">
            {d.issues.map((i) => (
              <li key={i.code}>
                <Alert
                  tone={
                    i.severity === 'error'
                      ? 'danger'
                      : i.severity === 'warning'
                        ? 'warning'
                        : 'info'
                  }
                >
                  {i.message}
                </Alert>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card className="overflow-hidden">
        <div className="border-b border-ink-100 px-5 py-4">
          <h2 className="text-base font-semibold text-ink-900">DNS records</h2>
          <p className="mt-0.5 text-sm text-ink-500">
            Add each record with the type shown. Some DNS hosts want only the part of the name
            before <span className="font-mono text-xs">.{d.domain}</span>.
          </p>
        </div>
        <ul className="divide-y divide-ink-100">
          {d.records.map((r) => (
            <RecordRow key={r.purpose} record={r} />
          ))}
        </ul>
      </Card>

      {canManage && (d.dkim.status === 'verified' || d.tracking) && (
        <TrackingDomainCard domain={d} />
      )}

      {canManage && (d.dkim.status === 'verified' || d.dkimRotation) && (
        <Card className="p-5">
          <h2 className="text-base font-semibold text-ink-900">DKIM key</h2>
          {d.dkimRotation ? (
            <>
              <p className="mt-1 text-sm text-ink-500">
                A new key is waiting for its record (shown above as New DKIM key). Mailora switches
                to it as soon as the record is found; until then your emails are signed with the
                current key. Until the record is found, cancelling discards the new key.
              </p>
              {d.dkimRotation.status !== 'verified' && (
                <div className="mt-3">
                  <ConfirmButton
                    confirmLabel="Cancel the new key?"
                    loading={cancelRotation.isPending}
                    onConfirm={() => {
                      setError(null);
                      cancelRotation.mutate(d.id, { onError: (err) => setError(err.message) });
                    }}
                  >
                    Cancel rotation
                  </ConfirmButton>
                </div>
              )}
            </>
          ) : (
            <>
              <p className="mt-1 text-sm text-ink-500">
                Replace the key that signs your emails, for example once a year or if you think it
                was exposed. You publish one new DNS record beside the current one; sending carries
                on throughout.
              </p>
              <div className="mt-3">
                <ConfirmButton
                  variant="secondary"
                  confirmLabel="Create a new key?"
                  loading={startRotation.isPending}
                  onConfirm={() => {
                    setError(null);
                    startRotation.mutate(d.id, { onError: (err) => setError(err.message) });
                  }}
                >
                  Rotate DKIM key
                </ConfirmButton>
              </div>
            </>
          )}
        </Card>
      )}
    </div>
  );
}
