/**
 * Transactional emails (ADR-0028): how an app sends one through the API,
 * and starting it once the checks pass.
 */
import { useState } from 'react';
import { Link } from 'react-router';
import { API_KEY_SCOPE_LABELS, type CampaignCheck, type CampaignDetail } from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { CopyButton } from '../../components/ui/CopyButton';
import { Dialog } from '../../components/ui/Dialog';
import { useCan } from '../auth/session';
import { useCampaignAction } from './api';

/** The request an app makes, with each data field in the example. */
export function transactionalRequest(origin: string, campaign: CampaignDetail): string {
  const body = {
    to: 'person@example.com',
    data: Object.fromEntries(campaign.dataFields.map((k) => [k, '…'])),
    idempotencyKey: 'a-unique-id-for-this-email',
  };
  return [
    `curl -X POST ${origin}/api/v1/transactional/${campaign.id}/send \\`,
    `  -H "Authorization: Bearer $MAILORA_API_KEY" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '${JSON.stringify(body)}'`,
  ].join('\n');
}

export function TransactionalApiCard({ campaign }: { campaign: CampaignDetail }) {
  const canManageKeys = useCan('integrations:manage');
  const request = transactionalRequest(window.location.origin, campaign);
  return (
    <Card className="flex flex-col gap-3 p-5">
      <h2 className="text-base font-semibold text-ink-900">Send it from your app</h2>
      <p className="text-sm text-ink-600">
        Each request sends this email to one address, with its data. An address that is not a
        contact yet becomes one, in no audience. Bounced, complained and suppressed addresses are
        skipped. Each email counts towards the month's emails.
      </p>
      <pre
        className="max-h-48 overflow-auto rounded-md bg-ink-900 p-3 text-xs text-ink-50"
        aria-label="Example request"
      >
        {request}
      </pre>
      <div className="flex flex-wrap items-center gap-3">
        <CopyButton value={request} label="Copy request" />
        <span className="text-xs text-ink-500">
          The key needs “{API_KEY_SCOPE_LABELS['transactional:send']}”.{' '}
          {canManageKeys && (
            <Link to="/app/settings/integrations" className="text-brand-700 hover:underline">
              API keys
            </Link>
          )}
        </span>
      </div>
      <p className="text-xs text-ink-500">
        Sending the same <code>idempotencyKey</code> again returns the first message and sends
        nothing, so a retried request never sends twice. Read a message's status at{' '}
        <code>GET /api/v1/transactional/messages/&lt;id&gt;</code>.
      </p>
    </Card>
  );
}

export function TransactionalStartCard({
  campaign,
  check,
}: {
  campaign: CampaignDetail;
  check: CampaignCheck | undefined;
}) {
  const [confirming, setConfirming] = useState(false);
  const action = useCampaignAction();
  const ready = check?.ready === true;
  return (
    <Card className="flex flex-col gap-3 p-5">
      <h2 className="text-base font-semibold text-ink-900">Start</h2>
      <p className="text-sm text-ink-600">
        Once started, the email is sent for each request your app makes, until you pause or stop it.
        Requests before then are refused.
      </p>
      <Button
        disabled={!ready}
        onClick={() => {
          action.reset();
          setConfirming(true);
        }}
      >
        Start sending…
      </Button>
      {!ready && <p className="text-xs text-ink-500">Fix everything marked “Must fix” first.</p>}
      {confirming && (
        <Dialog
          title="Start this transactional email?"
          onClose={() => setConfirming(false)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setConfirming(false)}>
                Cancel
              </Button>
              <Button
                loading={action.isPending}
                onClick={() =>
                  action.mutate(
                    { id: campaign.id, action: 'start' },
                    { onSuccess: () => setConfirming(false) },
                  )
                }
              >
                Start
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-3 text-sm text-ink-700">
            <p>
              <strong>{campaign.subject}</strong> will be sent to whoever your app names in each
              request. To change the email later, pause it first.
            </p>
            {action.isError && <Alert tone="danger">{action.error.message}</Alert>}
          </div>
        </Dialog>
      )}
    </Card>
  );
}
