import { useState, type FormEvent } from 'react';
import { LIVE_EMAIL_PHRASE, type LiveEmailWindow } from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { PageHeader } from '../../components/ui/PageHeader';
import { SelectField } from '../../components/ui/SelectField';
import { Spinner } from '../../components/ui/Spinner';
import { TextField } from '../../components/ui/TextField';
import { AdminError } from './AdminLayout';
import { useLiveEmail, useLiveEmailOn } from './api';
import { untilText } from './LiveEmailBanner';

/** No choice is made in advance: how long is always a decision. */
const DURATIONS = [
  { value: '', label: 'Choose how long' },
  { value: '15', label: '15 minutes' },
  { value: '60', label: '1 hour' },
  { value: '240', label: '4 hours' },
  { value: '1440', label: '24 hours (the longest)' },
];

function TurnOnForm() {
  const on = useLiveEmailOn();
  const [minutes, setMinutes] = useState('');
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState('');
  const [code, setCode] = useState('');
  const ready =
    minutes !== '' &&
    reason.trim().length >= 3 &&
    confirm === LIVE_EMAIL_PHRASE &&
    code.replace(/\s/g, '').length === 6;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    on.mutate(
      { minutes: Number(minutes), reason, confirm, code },
      // A code works once, right or wrong.
      { onError: () => setCode('') },
    );
  };
  return (
    <form
      onSubmit={submit}
      className="flex flex-col gap-4 rounded-lg border border-danger-200 bg-white p-4"
    >
      <div>
        <h2 className="text-base font-semibold text-ink-900">Turn real email on</h2>
        <p className="text-sm text-ink-500">
          Campaigns, automations, and sign-up and password emails will reach the people they are
          addressed to, for every organisation on this server. Check the contact lists first.
        </p>
      </div>
      <SelectField
        label="Turn off automatically after"
        value={minutes}
        onChange={(e) => setMinutes(e.target.value)}
        options={DURATIONS}
        className="sm:w-64"
      />
      <TextField
        label="Reason for the change"
        hint="Goes in the audit log."
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        minLength={3}
        maxLength={500}
        required
      />
      <TextField
        label={`Type ${LIVE_EMAIL_PHRASE} to confirm`}
        value={confirm}
        onChange={(e) => setConfirm(e.target.value)}
        autoComplete="off"
        spellCheck={false}
        required
      />
      <TextField
        label="Authenticator code"
        hint="A new one: the code you opened the portal with does not work again."
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={7}
        value={code}
        onChange={(e) => setCode(e.target.value)}
        required
      />
      {on.isError && <Alert tone="danger">{on.error.message}</Alert>}
      <div>
        <Button type="submit" variant="danger" loading={on.isPending} disabled={!ready}>
          Turn real email on
        </Button>
      </div>
    </form>
  );
}

function WindowDetails({ window: w, active }: { window: LiveEmailWindow; active: boolean }) {
  const rows = [
    ['Turned on', `${untilText(w.openedAt)}${w.openedBy ? ` by ${w.openedBy}` : ''}`],
    [
      active ? 'Turns off' : 'Turned off',
      w.closedAt ? untilText(w.closedAt) : `${untilText(w.expiresAt)}, automatically`,
    ],
    ['Reason', w.reason],
    ['Accepted by the email provider', String(w.sent)],
    ['Not sent, or not confirmed', w.failed ? `${w.failed} (last problem: ${w.lastFailure})` : '0'],
  ];
  return (
    <section className="rounded-lg border border-ink-200 bg-white p-4">
      <h2 className="text-base font-semibold text-ink-900">
        {active ? 'On now' : 'The last time it was on'}
      </h2>
      <dl className="mt-3 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
        {rows.map(([term, value]) => (
          <div key={term} className="contents">
            <dt className="text-ink-500">{term}</dt>
            <dd className="break-words text-ink-900">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** Real email from a staging server, for a limited time (ADR-0038). */
export default function LiveEmailPage() {
  const status = useLiveEmail();
  if (status.isPending) return <Spinner label="Loading" />;
  if (status.isError) return <AdminError error={status.error} />;
  const s = status.data;
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Real email"
        description="This staging server keeps every email in its test inbox. For a limited time, it can also send each one to its real recipient."
      />
      {!s.available ? (
        <Alert>This is not a staging server: its email always goes to the real recipients.</Alert>
      ) : (
        <>
          {!s.relay && (
            <Alert tone="warning">
              No email provider is set up for real email, so it cannot be turned on. Fill in the
              STAGING_LIVE_ settings on the server first.
            </Alert>
          )}
          {s.relay && !s.active && (
            <>
              <p className="text-sm text-ink-700">
                Real email is <strong>off</strong>. When on, it goes through {s.relay}.
              </p>
              <TurnOnForm />
            </>
          )}
          {s.window && <WindowDetails window={s.window} active={s.active} />}
        </>
      )}
    </div>
  );
}
