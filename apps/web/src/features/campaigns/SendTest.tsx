/**
 * Choosing members of the organisation and sending them a test email, on the
 * campaign page and in the email builder.
 */
import { useState } from 'react';
import { CAMPAIGN_LIMITS } from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Checkbox } from '../../components/ui/Checkbox';
import { Dialog } from '../../components/ui/Dialog';
import { useSession } from '../auth/session';
import { useMembers } from '../organisations/team-api';
import type { useSendTest } from './api';

export function SendTestForm({
  send,
}: {
  /** Held by the caller, so a send in progress still shows if this is closed and reopened. */
  send: ReturnType<typeof useSendTest>;
}) {
  const session = useSession();
  const members = useMembers(session.activeOrganisation?.id);
  const [selected, setSelected] = useState<string[]>([session.user.id]);
  const list = members.data?.members ?? [];
  const full = selected.length >= CAMPAIGN_LIMITS.testRecipients;
  return (
    <>
      <p className="text-xs text-ink-500">
        Tests go to members of your organisation, with their own name in merge tags, from Mailora's
        address.
      </p>
      <fieldset className="flex max-h-48 flex-col gap-2 overflow-auto">
        <legend className="sr-only">Send the test to</legend>
        {list.map((m) => (
          <Checkbox
            key={m.userId}
            label={`${m.name} (${m.email})`}
            checked={selected.includes(m.userId)}
            disabled={full && !selected.includes(m.userId)}
            onChange={() =>
              setSelected((s) =>
                s.includes(m.userId) ? s.filter((x) => x !== m.userId) : [...s, m.userId],
              )
            }
          />
        ))}
      </fieldset>
      <Button
        variant="secondary"
        disabled={selected.length === 0}
        loading={send.isPending}
        onClick={() => send.mutate(selected)}
      >
        Send test
      </Button>
      {send.isSuccess && (
        <Alert tone="success">
          Test on its way to {send.data.sent} {send.data.sent === 1 ? 'person' : 'people'}.{' '}
          {send.data.remaining} more tests can be sent this hour.
        </Alert>
      )}
      {send.isError && <Alert tone="danger">{send.error.message}</Alert>}
    </>
  );
}

export function SendTestDialog({
  send,
  onClose,
}: {
  send: ReturnType<typeof useSendTest>;
  onClose: () => void;
}) {
  return (
    <Dialog title="Send a test" onClose={onClose}>
      <div className="flex flex-col gap-3">
        <SendTestForm send={send} />
      </div>
    </Dialog>
  );
}
