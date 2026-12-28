import { useState, type FormEvent } from 'react';
import type { MfaSetupResponse } from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { TextField } from '../../components/ui/TextField';
import { apiErrorState, type FieldErrors } from '../../lib/forms';
import { useSession } from '../auth/session';
import {
  useDisableMfa,
  useEnableMfa,
  useMfaStatus,
  useNewRecoveryCodes,
  useStartMfaSetup,
} from './api';

/** Shown in groups of four, as authenticator apps print keys. */
function groupKey(secret: string): string {
  return secret.match(/.{1,4}/g)?.join(' ') ?? secret;
}

function useFormState() {
  const [fields, setFields] = useState<FieldErrors>({});
  const [message, setMessage] = useState<string | null>(null);
  return {
    fields,
    message,
    clear: () => {
      setFields({});
      setMessage(null);
    },
    fail: (err: unknown) => {
      const state = apiErrorState(err);
      setFields(state.fields);
      setMessage(state.message);
    },
  };
}

/** Two-factor sign-in (slice 22b): an authenticator app plus recovery codes. */
export function TwoFactorCard() {
  const me = useSession();
  const [codes, setCodes] = useState<string[] | null>(null);

  return (
    <Card className="p-5">
      <h2 className="text-base font-semibold text-ink-900">Two-factor sign-in</h2>
      <p className="mt-1 text-sm text-ink-500">
        Signing in also asks for a code from an authenticator app on your phone, so your password
        alone is not enough.
      </p>
      <div className="mt-4">
        {codes ? (
          <RecoveryCodes codes={codes} onDone={() => setCodes(null)} />
        ) : me.user.mfaEnabled ? (
          <Enabled onCodes={setCodes} />
        ) : (
          <Setup onCodes={setCodes} />
        )}
      </div>
    </Card>
  );
}

function Setup({ onCodes }: { onCodes: (codes: string[]) => void }) {
  const start = useStartMfaSetup();
  const enable = useEnableMfa();
  const [setup, setSetup] = useState<MfaSetupResponse | null>(null);
  const form = useFormState();

  async function onStart(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const currentPassword = String(new FormData(event.currentTarget).get('currentPassword') ?? '');
    form.clear();
    try {
      setSetup(await start.mutateAsync({ currentPassword }));
    } catch (err) {
      form.fail(err);
    }
  }

  async function onEnable(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = String(new FormData(event.currentTarget).get('code') ?? '').trim();
    form.clear();
    try {
      const result = await enable.mutateAsync({ code });
      onCodes(result.recoveryCodes);
    } catch (err) {
      form.fail(err);
    }
  }

  // Keys keep the two steps' inputs apart: without them React reuses one input,
  // and the password typed in the first shows in the second as plain text.
  if (!setup) {
    return (
      <form
        key="password"
        noValidate
        onSubmit={onStart}
        className="flex flex-col gap-3 sm:max-w-md"
      >
        <p className="text-sm text-ink-700">Two-factor sign-in is off.</p>
        {form.message && <Alert tone="danger">{form.message}</Alert>}
        <TextField
          label="Current password"
          name="currentPassword"
          type="password"
          autoComplete="current-password"
          error={form.fields.currentPassword}
        />
        <div>
          <Button type="submit" loading={start.isPending}>
            Set up two-factor sign-in
          </Button>
        </div>
      </form>
    );
  }

  return (
    <form key="code" noValidate onSubmit={onEnable} className="flex flex-col gap-3 sm:max-w-md">
      {form.message && <Alert tone="danger">{form.message}</Alert>}
      <ol className="flex list-decimal flex-col gap-3 pl-5 text-sm text-ink-700">
        <li>
          In an authenticator app (such as Google Authenticator, Microsoft Authenticator or
          1Password), add an account and scan this code:
          {/* Drawn by the server; shown as an image, never as markup (AUD-399). */}
          <img
            src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(setup.qrSvg)}`}
            alt="QR code for your authenticator app"
            width={176}
            height={176}
            className="mt-2 block rounded-md border border-ink-200 bg-white p-1"
          />
          <span className="mt-2 block">Or enter this key:</span>
          <code
            data-testid="mfa-secret"
            className="mt-2 block rounded-md bg-ink-50 px-3 py-2 font-mono text-base tracking-wider text-ink-900 select-all"
          >
            {groupKey(setup.secret)}
          </code>
          <a
            href={setup.uri}
            className="mt-1 inline-block font-medium text-brand-700 hover:underline"
          >
            On this phone? Open it in your authenticator app
          </a>
        </li>
        <li>Enter the 6-digit code the app shows.</li>
      </ol>
      <TextField
        label="Code from the app"
        name="code"
        inputMode="numeric"
        autoComplete="one-time-code"
        error={form.fields.code}
      />
      <div className="flex gap-2">
        <Button type="submit" loading={enable.isPending}>
          Turn on
        </Button>
        <Button type="button" variant="secondary" onClick={() => setSetup(null)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function Enabled({ onCodes }: { onCodes: (codes: string[]) => void }) {
  const status = useMfaStatus();
  const regenerate = useNewRecoveryCodes();
  const disable = useDisableMfa();
  const codesForm = useFormState();
  const offForm = useFormState();
  const left = status.data?.recoveryCodesLeft;

  async function onRegenerate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = String(new FormData(event.currentTarget).get('code') ?? '').trim();
    codesForm.clear();
    try {
      onCodes((await regenerate.mutateAsync({ code })).recoveryCodes);
    } catch (err) {
      codesForm.fail(err);
    }
  }

  async function onDisable(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    offForm.clear();
    try {
      await disable.mutateAsync({
        currentPassword: String(form.get('currentPassword') ?? ''),
        code: String(form.get('code') ?? '').trim(),
      });
    } catch (err) {
      offForm.fail(err);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <Alert tone="success">
        Two-factor sign-in is on.
        {left !== undefined && ` You have ${left} unused recovery code${left === 1 ? '' : 's'}.`}
      </Alert>
      {left !== undefined && left <= 3 && (
        <Alert tone="warning">
          You are running out of recovery codes. Make new ones so you can still sign in without your
          phone.
        </Alert>
      )}
      <form noValidate onSubmit={onRegenerate} className="flex flex-col gap-3 sm:max-w-md">
        <h3 className="text-sm font-semibold text-ink-900">New recovery codes</h3>
        <p className="text-sm text-ink-500">
          Replaces all your recovery codes; the old ones stop working.
        </p>
        {codesForm.message && <Alert tone="danger">{codesForm.message}</Alert>}
        <TextField
          label="Code from the app"
          name="code"
          autoComplete="one-time-code"
          error={codesForm.fields.code}
        />
        <div>
          <Button type="submit" variant="secondary" loading={regenerate.isPending}>
            Make new recovery codes
          </Button>
        </div>
      </form>
      <form noValidate onSubmit={onDisable} className="flex flex-col gap-3 sm:max-w-md">
        <h3 className="text-sm font-semibold text-ink-900">Turn off</h3>
        {offForm.message && <Alert tone="danger">{offForm.message}</Alert>}
        <TextField
          label="Current password"
          name="currentPassword"
          type="password"
          autoComplete="current-password"
          error={offForm.fields.currentPassword}
        />
        <TextField
          label="Code from the app or a recovery code"
          name="code"
          autoComplete="one-time-code"
          error={offForm.fields.code}
        />
        <div>
          <Button type="submit" variant="danger" loading={disable.isPending}>
            Turn off two-factor sign-in
          </Button>
        </div>
      </form>
    </div>
  );
}

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col gap-3 sm:max-w-md">
      <Alert tone="warning">
        Save these recovery codes somewhere safe, such as a password manager. Each one signs you in
        once if you lose your phone. They will not be shown again.
      </Alert>
      <ul
        aria-label="Recovery codes"
        className="grid grid-cols-2 gap-2 rounded-md bg-ink-50 p-3 font-mono text-sm text-ink-900"
      >
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <div className="flex gap-2">
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            void navigator.clipboard?.writeText(codes.join('\n')).then(() => setCopied(true));
          }}
        >
          {copied ? 'Copied' : 'Copy codes'}
        </Button>
        <Button type="button" onClick={onDone}>
          I have saved them
        </Button>
      </div>
    </div>
  );
}
