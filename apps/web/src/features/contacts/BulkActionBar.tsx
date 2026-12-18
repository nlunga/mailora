import { useState } from 'react';
import type { AudienceSummary, BulkContactAction, TagSummary } from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Checkbox } from '../../components/ui/Checkbox';
import { ConfirmButton } from '../../components/ui/ConfirmButton';
import { SelectField } from '../../components/ui/SelectField';
import { useBulkAction } from './api';

type Action = BulkContactAction['action'];

const ACTIONS: Array<{ value: Action; label: string }> = [
  { value: 'add_tag', label: 'Add tag' },
  { value: 'remove_tag', label: 'Remove tag' },
  { value: 'subscribe', label: 'Subscribe to audience' },
  { value: 'unsubscribe', label: 'Unsubscribe from audience' },
  { value: 'remove_from_audience', label: 'Remove from audience' },
  { value: 'suppress', label: 'Suppress' },
  { value: 'delete', label: 'Delete' },
];

/** Applies one action to the selected contacts (server caps a request at 500). */
export function BulkActionBar({
  contactIds,
  audiences,
  tags,
  onDone,
}: {
  contactIds: string[];
  audiences: AudienceSummary[];
  tags: TagSummary[];
  /** Called with a summary after the action succeeds; the parent shows it. */
  onDone: (summary: string) => void;
}) {
  const bulk = useBulkAction();
  const [action, setAction] = useState<Action>('add_tag');
  const [targetId, setTargetId] = useState('');
  const [consent, setConsent] = useState(false);
  const needsTag = action === 'add_tag' || action === 'remove_tag';
  const needsAudience =
    action === 'subscribe' || action === 'unsubscribe' || action === 'remove_from_audience';
  const destructive = action === 'delete' || action === 'suppress';
  const ready = (!needsTag && !needsAudience) || targetId !== '';

  function build(): BulkContactAction {
    switch (action) {
      case 'add_tag':
      case 'remove_tag':
        return { action, contactIds, tagId: targetId };
      case 'subscribe':
        return { action, contactIds, audienceId: targetId, consentAttested: true };
      case 'unsubscribe':
      case 'remove_from_audience':
        return { action, contactIds, audienceId: targetId };
      case 'suppress':
      case 'delete':
        return { action, contactIds };
    }
  }

  function run() {
    bulk.mutate(build(), {
      onSuccess: ({ affected, skipped }) =>
        onDone(
          `${affected} contact${affected === 1 ? '' : 's'} updated` +
            (skipped ? `, ${skipped} unchanged (already in that state, or unsubscribed).` : '.'),
        ),
    });
  }

  return (
    <section
      aria-label="Bulk actions"
      className="flex flex-col gap-3 rounded-lg border border-brand-200 bg-brand-50/60 p-4"
    >
      <p className="text-sm font-medium text-ink-900" aria-live="polite">
        {contactIds.length} selected
      </p>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <SelectField
          label="Action"
          value={action}
          onChange={(e) => {
            setAction(e.target.value as Action);
            setTargetId('');
            setConsent(false);
          }}
          options={ACTIONS}
          className="sm:w-60"
        />
        {needsTag && (
          <SelectField
            label="Tag"
            value={targetId}
            onChange={(e) => {
              setTargetId(e.target.value);
              // Consent is confirmed for one audience at a time (AUD-056).
              setConsent(false);
            }}
            options={[
              { value: '', label: 'Choose a tag' },
              ...tags.map((t) => ({ value: t.id, label: t.name })),
            ]}
            className="sm:w-56"
          />
        )}
        {needsAudience && (
          <SelectField
            label="Audience"
            value={targetId}
            onChange={(e) => {
              setTargetId(e.target.value);
              // Consent is confirmed for one audience at a time (AUD-056).
              setConsent(false);
            }}
            options={[
              { value: '', label: 'Choose an audience' },
              ...audiences.map((a) => ({ value: a.id, label: a.name })),
            ]}
            className="sm:w-56"
          />
        )}
        {destructive ? (
          <ConfirmButton
            variant="secondary"
            confirmLabel={
              action === 'delete' ? `Delete ${contactIds.length}` : `Suppress ${contactIds.length}`
            }
            loading={bulk.isPending}
            onConfirm={run}
          >
            Apply
          </ConfirmButton>
        ) : (
          <Button
            onClick={run}
            loading={bulk.isPending}
            disabled={!ready || (action === 'subscribe' && !consent)}
          >
            Apply
          </Button>
        )}
      </div>
      {action === 'subscribe' && (
        <Checkbox
          label="I confirm these people gave permission to receive email from us. Contacts who unsubscribed are skipped."
          checked={consent}
          onChange={(e) => setConsent(e.target.checked)}
        />
      )}
      {bulk.isError && <Alert tone="danger">{bulk.error.message}</Alert>}
    </section>
  );
}
