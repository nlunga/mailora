import {
  AUTOMATION_LIMITS,
  TRIGGER_LABELS,
  TRIGGER_TYPES,
  type AutomationTrigger,
  type TriggerType,
} from '@mailora/shared';
import { Checkbox } from '../../components/ui/Checkbox';
import { SelectField } from '../../components/ui/SelectField';
import { TextField } from '../../components/ui/TextField';
import type { Lookups } from './labels';

/** A trigger of the type with its first sensible choice filled in (or blank ids). */
export function defaultTrigger(type: TriggerType, l: Lookups): AutomationTrigger {
  switch (type) {
    case 'subscribed':
      return { type, includeImports: false };
    case 'tag_added':
      return { type, tagId: l.tags[0]?.id ?? '' };
    case 'field_updated':
      return { type, field: 'first_name' };
    case 'date':
      return {
        type,
        fieldId: l.fields.find((f) => f.type === 'date')?.id ?? '',
        offsetDays: 0,
        yearly: true,
      };
    case 'campaign_activity':
      return { type, campaignId: l.campaigns[0]?.id ?? '', action: 'opened' };
    case 'form_submitted':
      return { type, formId: l.forms[0]?.id ?? '' };
    case 'order_placed':
    case 'cart_abandoned':
      return { type };
  }
}

export function TriggerFields({
  trigger,
  onChange,
  lookups,
  disabled,
}: {
  trigger: AutomationTrigger;
  onChange: (t: AutomationTrigger) => void;
  lookups: Lookups;
  disabled?: boolean;
}) {
  const dateFields = lookups.fields.filter((f) => f.type === 'date');
  return (
    <div className="flex flex-col gap-4">
      <SelectField
        label="Starts when a contact"
        value={trigger.type}
        disabled={disabled}
        onChange={(e) => onChange(defaultTrigger(e.target.value as TriggerType, lookups))}
        options={TRIGGER_TYPES.map((t) => ({ value: t, label: TRIGGER_LABELS[t] }))}
      />
      {trigger.type === 'subscribed' && (
        <Checkbox
          label="Include contacts added by imports (usually off: a welcome series to a whole imported list surprises people)"
          checked={trigger.includeImports}
          disabled={disabled}
          onChange={(e) => onChange({ ...trigger, includeImports: e.target.checked })}
        />
      )}
      {trigger.type === 'tag_added' && (
        <SelectField
          label="Tag"
          value={trigger.tagId}
          disabled={disabled}
          onChange={(e) => onChange({ ...trigger, tagId: e.target.value })}
          options={[
            ...(trigger.tagId ? [] : [{ value: '', label: 'Choose a tag' }]),
            ...lookups.tags.map((t) => ({ value: t.id, label: t.name })),
          ]}
          error={lookups.tags.length === 0 ? 'Create a tag under Contacts first.' : undefined}
        />
      )}
      {trigger.type === 'field_updated' && (
        <SelectField
          label="Field"
          value={trigger.field}
          disabled={disabled}
          onChange={(e) => onChange({ ...trigger, field: e.target.value })}
          options={[
            { value: 'first_name', label: 'First name' },
            { value: 'last_name', label: 'Last name' },
            ...lookups.fields.map((f) => ({ value: f.id, label: f.label })),
          ]}
        />
      )}
      {trigger.type === 'date' && (
        <>
          <SelectField
            label="Date field"
            value={trigger.fieldId}
            disabled={disabled}
            onChange={(e) => onChange({ ...trigger, fieldId: e.target.value })}
            options={[
              ...(trigger.fieldId ? [] : [{ value: '', label: 'Choose a date field' }]),
              ...dateFields.map((f) => ({ value: f.id, label: f.label })),
            ]}
            error={
              dateFields.length === 0
                ? 'Add a custom field of type date under Contacts settings first.'
                : undefined
            }
          />
          <TextField
            label="Days before (−) or after (+) the date"
            type="number"
            min={-AUTOMATION_LIMITS.dateOffsetDays}
            max={AUTOMATION_LIMITS.dateOffsetDays}
            value={trigger.offsetDays}
            disabled={disabled}
            hint="Checked once a day, in UTC."
            onChange={(e) =>
              onChange({
                ...trigger,
                offsetDays: Math.max(
                  -AUTOMATION_LIMITS.dateOffsetDays,
                  Math.min(
                    AUTOMATION_LIMITS.dateOffsetDays,
                    Math.trunc(Number(e.target.value) || 0),
                  ),
                ),
              })
            }
          />
          <Checkbox
            label="Every year (birthdays, anniversaries)"
            checked={trigger.yearly}
            disabled={disabled}
            onChange={(e) => onChange({ ...trigger, yearly: e.target.checked })}
          />
        </>
      )}
      {trigger.type === 'campaign_activity' && (
        <>
          <SelectField
            label="Campaign"
            value={trigger.campaignId}
            disabled={disabled}
            onChange={(e) => onChange({ ...trigger, campaignId: e.target.value })}
            options={[
              ...(trigger.campaignId ? [] : [{ value: '', label: 'Choose a campaign' }]),
              ...lookups.campaigns.map((c) => ({ value: c.id, label: c.name })),
            ]}
          />
          <SelectField
            label="When they"
            value={trigger.action}
            disabled={disabled}
            onChange={(e) =>
              onChange({ ...trigger, action: e.target.value as 'opened' | 'clicked' })
            }
            options={[
              { value: 'opened', label: 'open it' },
              { value: 'clicked', label: 'click a link in it' },
            ]}
          />
          <p className="text-xs text-ink-500">
            Only activity after publishing counts, and only people (not privacy proxies or link
            scanners). Checked every minute.
          </p>
        </>
      )}
      {trigger.type === 'form_submitted' && (
        <>
          <SelectField
            label="Form"
            value={trigger.formId}
            disabled={disabled}
            onChange={(e) => onChange({ ...trigger, formId: e.target.value })}
            options={[
              ...(trigger.formId ? [] : [{ value: '', label: 'Choose a form' }]),
              ...lookups.forms.map((f) => ({ value: f.id, label: f.name })),
            ]}
            error={lookups.forms.length === 0 ? 'Create a form under Forms first.' : undefined}
          />
          <p className="text-xs text-ink-500">
            Starts when the person becomes subscribed through the form (not when someone already
            subscribed sends it again): at once, or when they confirm by email if the audience uses
            double opt-in.
          </p>
        </>
      )}
      {(trigger.type === 'order_placed' || trigger.type === 'cart_abandoned') && (
        <p className="text-xs text-ink-500">
          Starts when your shop sends{' '}
          {trigger.type === 'order_placed' ? 'an order' : 'an abandoned cart'} for a contact through
          the API (Settings → Integrations). Only contacts subscribed to the automation’s audience
          enter.
        </p>
      )}
    </div>
  );
}
