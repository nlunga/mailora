import { useState, type FormEvent } from 'react';
import type { AdminSettings } from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Checkbox } from '../../components/ui/Checkbox';
import { PageHeader } from '../../components/ui/PageHeader';
import { SelectField } from '../../components/ui/SelectField';
import { Spinner } from '../../components/ui/Spinner';
import { TextAreaField } from '../../components/ui/TextAreaField';
import { TextField } from '../../components/ui/TextField';
import { AdminError } from './AdminLayout';
import { useSettings, useUpdateSetting } from './api';

function Section<K extends keyof AdminSettings>({
  settingKey,
  initial,
  title,
  description,
  render,
}: {
  settingKey: K;
  initial: AdminSettings[K];
  title: string;
  description: string;
  render: (value: AdminSettings[K], set: (v: AdminSettings[K]) => void) => React.ReactNode;
}) {
  const update = useUpdateSetting(settingKey);
  const [value, setValue] = useState(initial);
  const [reason, setReason] = useState('');
  const [saved, setSaved] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setSaved(false);
    update.mutate(
      { value, reason },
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
      <div>
        <h2 className="text-base font-semibold text-ink-900">{title}</h2>
        <p className="text-sm text-ink-500">{description}</p>
      </div>
      {render(value, (v) => {
        setSaved(false);
        setValue(v);
      })}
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
        <Button type="submit" loading={update.isPending} disabled={reason.trim().length < 3}>
          Save
        </Button>
        {saved && (
          <span role="status" className="text-sm text-success-700">
            Saved.
          </span>
        )}
      </div>
    </form>
  );
}

export default function SettingsPage() {
  const settings = useSettings();
  if (settings.isPending) return <Spinner label="Loading" />;
  if (settings.isError) return <AdminError error={settings.error} />;
  const s = settings.data;
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Settings" description="Global settings. Each change is audited." />
      <Section
        settingKey="maintenance"
        initial={s.maintenance}
        title="Maintenance mode"
        description="Customers can still sign in and read, but changes wait (they get a 503 with your message). Provider webhooks, unsubscribes and public forms keep working, and so does sending."
        render={(v, set) => (
          <>
            <Checkbox
              label="Maintenance mode is on"
              checked={v.enabled}
              onChange={(e) => set({ ...v, enabled: e.target.checked })}
            />
            <TextAreaField
              label="Message"
              placeholder="Mailora is undergoing maintenance. Changes are paused for a few minutes."
              value={v.message}
              maxLength={300}
              onChange={(e) => set({ ...v, message: e.target.value })}
            />
          </>
        )}
      />
      <Section
        settingKey="announcement"
        initial={s.announcement}
        title="Announcement"
        description="A banner above every page of the app. Anyone can read it, signed in or not, so never put anything private here. Leave empty for none."
        render={(v, set) => (
          <>
            <TextAreaField
              label="Message"
              value={v.message}
              maxLength={300}
              onChange={(e) => set({ ...v, message: e.target.value })}
            />
            <SelectField
              label="Style"
              value={v.tone}
              onChange={(e) => set({ ...v, tone: e.target.value as 'info' | 'warning' })}
              options={[
                { value: 'info', label: 'Information' },
                { value: 'warning', label: 'Warning' },
              ]}
              className="sm:w-48"
            />
          </>
        )}
      />
      <Section
        settingKey="signups"
        initial={s.signups}
        title="Sign-ups"
        description="Whether new accounts can be registered. Invitations to an existing organisation still work."
        render={(v, set) => (
          <Checkbox
            label="New accounts can sign up"
            checked={v.enabled}
            onChange={(e) => set({ enabled: e.target.checked })}
          />
        )}
      />
    </div>
  );
}
