import { useMemo, useState, type CSSProperties } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
  CONFIRMATION_REQUIRED_MESSAGE,
  FORM_INPUTS_BY_TYPE,
  FORM_INPUT_LABELS,
  FORM_KIND_LABELS,
  FORM_KINDS,
  FORM_LIMITS,
  formFieldInput,
  formInputSchema,
  hasFormOptions,
  publicFields,
  type CustomFieldSummary,
  type FormDetail,
  type FormField,
  type FormFieldInput,
  type FormInput,
  type FormKind,
  type PublicFormField,
} from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Checkbox } from '../../components/ui/Checkbox';
import { ConfirmButton } from '../../components/ui/ConfirmButton';
import { PageHeader } from '../../components/ui/PageHeader';
import { SelectField } from '../../components/ui/SelectField';
import { Spinner } from '../../components/ui/Spinner';
import { TextAreaField } from '../../components/ui/TextAreaField';
import { TextField } from '../../components/ui/TextField';
import { ApiError } from '../../lib/api';
import { useCan, useSession } from '../auth/session';
import { useAudiences, useCustomFields, useTags } from '../contacts/api';
import { useDeleteForm, useForm, useFormAction, useFormStats, useSaveForm } from './api';
import { AddQuestion, OptionsField } from './AddQuestion';
import { conversion } from './FormsPage';
import { ChooseImageButton } from '../images/ImagePickerDialog';

const number = new Intl.NumberFormat();

export default function FormPage() {
  const { id } = useParams();
  const form = useForm(id);
  if (form.isPending) {
    return (
      <div className="flex justify-center py-12 text-ink-500">
        <Spinner className="size-5" label="Loading form" />
      </div>
    );
  }
  if (form.isError) return <Alert tone="danger">{form.error.message}</Alert>;
  // A fresh editor after each save: the server's copy is the normalised one.
  return <FormEditor key={`${form.data.id}:${form.data.revision}`} detail={form.data} />;
}

function toInput(d: FormDetail): FormInput {
  return {
    name: d.name,
    kind: d.kind,
    audienceId: d.audienceId,
    tagIds: d.tagIds,
    fields: d.fields,
    content: d.content,
    style: d.style,
    popup: d.popup,
    allowedDomains: d.allowedDomains,
  };
}

function FormEditor({ detail }: { detail: FormDetail }) {
  const canWrite = useCan('contacts:write');
  const audiences = useAudiences();
  const tags = useTags();
  const customFields = useCustomFields();
  const organisationName = useSession().activeOrganisation?.name ?? '';
  const save = useSaveForm(detail.id);
  const action = useFormAction(detail.id);
  const remove = useDeleteForm();
  const navigate = useNavigate();

  const [draft, setDraft] = useState<FormInput>(() => toInput(detail));
  const [domainsText, setDomainsText] = useState(detail.allowedDomains.join('\n'));
  const dirty = JSON.stringify(draft) !== JSON.stringify(toInput(detail));
  const parsed = formInputSchema.safeParse(draft);
  const serverErrors = save.error instanceof ApiError ? save.error.fieldErrors : {};
  const errorAt = (path: string) =>
    (!parsed.success
      ? parsed.error.issues.find((i) => i.path.join('.') === path)?.message
      : undefined) ?? serverErrors[path]?.[0];

  const set = (patch: Partial<FormInput>) => setDraft((d) => ({ ...d, ...patch }));
  const setContent = (patch: Partial<NonNullable<FormInput['content']>>) =>
    setDraft((d) => ({ ...d, content: { ...d.content, ...patch } }));
  const setStyle = (patch: Partial<NonNullable<FormInput['style']>>) =>
    setDraft((d) => ({ ...d, style: { ...d.style, ...patch } }));
  const setPopup = (patch: Partial<NonNullable<FormInput['popup']>>) =>
    setDraft((d) => ({ ...d, popup: { ...d.popup, ...patch } }));

  const published = detail.status === 'published';
  const disabled = !canWrite;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={detail.name}
        description={
          <span className="flex items-center gap-2">
            <Link to="/app/forms" className="hover:underline">
              Forms
            </Link>
            <span aria-hidden="true">/</span>
            {FORM_KIND_LABELS[detail.kind]}
            <Badge tone={published ? 'success' : 'neutral'}>
              {published ? 'Published' : 'Draft'}
            </Badge>
          </span>
        }
        actions={
          canWrite && (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                disabled={!dirty || !parsed.success}
                loading={save.isPending}
                onClick={() => save.mutate({ form: draft, revision: detail.revision })}
              >
                {dirty ? 'Save changes' : 'Saved'}
              </Button>
              {published ? (
                <Button
                  variant="secondary"
                  loading={action.isPending}
                  onClick={() => action.mutate('unpublish')}
                >
                  Unpublish
                </Button>
              ) : (
                <Button
                  disabled={dirty}
                  loading={action.isPending}
                  onClick={() => action.mutate('publish')}
                  title={dirty ? 'Save your changes first' : undefined}
                >
                  Publish
                </Button>
              )}
            </div>
          )
        }
      />
      {save.isError && <Alert tone="danger">{save.error.message}</Alert>}
      {action.isError && <Alert tone="danger">{action.error.message}</Alert>}
      {published && dirty && (
        <Alert tone="info">This form is live: saved changes appear on your website at once.</Alert>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
        <div className="flex flex-col gap-6">
          <Section title="Details">
            <TextField
              label="Name"
              value={draft.name}
              disabled={disabled}
              onChange={(e) => set({ name: e.target.value })}
              error={errorAt('name')}
              hint="For your team; visitors don't see it."
            />
            <SelectField
              label="Shown as"
              value={draft.kind}
              disabled={disabled}
              onChange={(e) => set({ kind: e.target.value as FormKind })}
              options={FORM_KINDS.map((k) => ({ value: k, label: FORM_KIND_LABELS[k] }))}
            />
            <SelectField
              label="Audience people subscribe to"
              value={draft.audienceId ?? ''}
              disabled={disabled}
              onChange={(e) => set({ audienceId: e.target.value || null })}
              error={errorAt('audienceId')}
              options={[
                { value: '', label: 'Choose an audience' },
                ...(audiences.data ?? []).map((a) => ({
                  value: a.id,
                  label: `${a.name}${a.doubleOptIn ? ' (double opt-in)' : ''}`,
                })),
              ]}
            />
            <TagPicker
              value={draft.tagIds ?? []}
              tags={tags.data ?? []}
              disabled={disabled}
              error={errorAt('tagIds')}
              onChange={(tagIds) => set({ tagIds })}
            />
          </Section>

          <Section title="Fields">
            <FieldList
              fields={draft.fields as FormField[]}
              customFields={customFields.data ?? []}
              disabled={disabled}
              error={errorAt('fields')}
              errorAt={(i, part) => errorAt(`fields.${i}.${part}`)}
              onChange={(fields) => set({ fields })}
            />
          </Section>

          <Section title="Text">
            <TextField
              label="Heading"
              value={draft.content.heading ?? ''}
              disabled={disabled}
              onChange={(e) => setContent({ heading: e.target.value })}
              error={errorAt('content.heading')}
            />
            <TextAreaField
              label="Introduction"
              value={draft.content.intro ?? ''}
              disabled={disabled}
              onChange={(e) => setContent({ intro: e.target.value })}
              error={errorAt('content.intro')}
            />
            <TextField
              label="Button"
              value={draft.content.buttonLabel ?? ''}
              disabled={disabled}
              onChange={(e) => setContent({ buttonLabel: e.target.value })}
              error={errorAt('content.buttonLabel')}
            />
            <TextAreaField
              label="Consent notice"
              value={draft.content.consentText ?? ''}
              disabled={disabled}
              onChange={(e) => setContent({ consentText: e.target.value })}
              error={errorAt('content.consentText')}
              hint="Shown above the button and kept with each subscription as a record of consent."
            />
            <TextField
              label="Privacy policy address (optional)"
              value={draft.content.privacyUrl ?? ''}
              disabled={disabled}
              placeholder="https://"
              onChange={(e) => setContent({ privacyUrl: e.target.value })}
              error={errorAt('content.privacyUrl')}
            />
            {draft.kind === 'landing' && (
              <TextField
                label="Image address (optional)"
                value={draft.content.imageUrl ?? ''}
                disabled={disabled}
                placeholder="https://"
                onChange={(e) => setContent({ imageUrl: e.target.value })}
                error={errorAt('content.imageUrl')}
                hint="Shown above the heading on the landing page. Use an https:// address (http images do not show on the live page), or choose one from the library."
              />
            )}
            {draft.kind === 'landing' && (
              <ChooseImageButton
                disabled={disabled}
                onPick={(image) => setContent({ imageUrl: image.url })}
              />
            )}
          </Section>

          <Section title="After sign-up">
            <TextAreaField
              label="Thank-you message"
              value={draft.content.successMessage ?? ''}
              disabled={disabled}
              onChange={(e) => setContent({ successMessage: e.target.value })}
              error={errorAt('content.successMessage')}
              hint={`With double opt-in, “${CONFIRMATION_REQUIRED_MESSAGE}” is added.`}
            />
            <SelectField
              label="Then"
              value={draft.content.afterSubmit ?? 'message'}
              disabled={disabled}
              onChange={(e) =>
                setContent({ afterSubmit: e.target.value as 'message' | 'page' | 'redirect' })
              }
              options={[
                { value: 'message', label: 'Show the message in place of the form' },
                { value: 'page', label: 'Show the message on a thank-you page' },
                { value: 'redirect', label: 'Send people to your own page' },
              ]}
            />
            {draft.content.afterSubmit === 'redirect' && (
              <TextField
                label="Your page's address"
                value={draft.content.redirectUrl ?? ''}
                disabled={disabled}
                placeholder="https://"
                onChange={(e) => setContent({ redirectUrl: e.target.value })}
                error={errorAt('content.redirectUrl')}
              />
            )}
          </Section>

          <Section title="Look">
            <div className="grid gap-4 sm:grid-cols-3">
              <ColourField
                label="Button colour"
                value={draft.style?.accent ?? '#4f46e5'}
                disabled={disabled}
                onChange={(accent) => setStyle({ accent })}
                error={errorAt('style.accent')}
              />
              <ColourField
                label="Background"
                value={draft.style?.background ?? '#ffffff'}
                disabled={disabled}
                onChange={(background) => setStyle({ background })}
                error={errorAt('style.background')}
              />
              <ColourField
                label="Text"
                value={draft.style?.text ?? '#111827'}
                disabled={disabled}
                onChange={(text) => setStyle({ text })}
                error={errorAt('style.text')}
              />
            </div>
            <TextField
              label="Corner rounding (pixels)"
              type="number"
              min={0}
              max={24}
              value={draft.style?.radius ?? 8}
              disabled={disabled}
              onChange={(e) =>
                setStyle({
                  radius: Math.max(0, Math.min(24, Math.trunc(Number(e.target.value) || 0))),
                })
              }
            />
          </Section>

          {draft.kind === 'popup' && (
            <Section title="Pop-up">
              <SelectField
                label="Opens"
                value={draft.popup?.trigger ?? 'delay'}
                disabled={disabled}
                onChange={(e) => setPopup({ trigger: e.target.value as 'delay' | 'exit' })}
                options={[
                  { value: 'delay', label: 'After a delay' },
                  { value: 'exit', label: 'When the visitor is about to leave (desktop)' },
                ]}
              />
              {draft.popup?.trigger !== 'exit' && (
                <TextField
                  label="Delay (seconds)"
                  type="number"
                  min={0}
                  max={FORM_LIMITS.popupDelayMaxSeconds}
                  value={draft.popup?.delaySeconds ?? 5}
                  disabled={disabled}
                  onChange={(e) =>
                    setPopup({
                      delaySeconds: clamp(e.target.value, 0, FORM_LIMITS.popupDelayMaxSeconds),
                    })
                  }
                />
              )}
              <TextField
                label="Show to each visitor at most once every (days)"
                type="number"
                min={1}
                max={FORM_LIMITS.popupFrequencyMaxDays}
                value={draft.popup?.frequencyDays ?? 30}
                disabled={disabled}
                onChange={(e) =>
                  setPopup({
                    frequencyDays: clamp(e.target.value, 1, FORM_LIMITS.popupFrequencyMaxDays),
                  })
                }
                hint="On touch screens the pop-up opens after the delay."
              />
            </Section>
          )}

          <Section title="Websites">
            <TextAreaField
              label="Allowed websites (optional)"
              value={domainsText}
              disabled={disabled}
              rows={3}
              placeholder={'example.com\n*.example.com'}
              onChange={(e) => {
                setDomainsText(e.target.value);
                set({
                  allowedDomains: e.target.value
                    .split(/[\s,]+/)
                    .map((d) => d.trim())
                    .filter(Boolean),
                });
              }}
              error={
                errorAt('allowedDomains') ??
                (!parsed.success
                  ? parsed.error.issues.find((i) => i.path[0] === 'allowedDomains')?.message
                  : undefined)
              }
              hint="One domain per line. Leave empty to allow any website. With a list, other websites cannot show or submit this form."
            />
          </Section>

          {canWrite && (
            <div>
              <ConfirmButton
                confirmLabel="Delete this form?"
                loading={remove.isPending}
                onConfirm={() =>
                  remove.mutate(detail.id, { onSuccess: () => navigate('/app/forms') })
                }
              >
                Delete form
              </ConfirmButton>
            </div>
          )}
        </div>

        <div className="flex flex-col gap-6">
          <Section title="Preview">
            <FormPreview
              draft={draft}
              customFields={customFields.data ?? []}
              organisationName={organisationName}
            />
          </Section>
          <ShareCard detail={detail} />
          <StatsCard id={detail.id} />
        </div>
      </div>
    </div>
  );
}

const clamp = (raw: string, min: number, max: number) =>
  Math.max(min, Math.min(max, Math.trunc(Number(raw) || 0)));

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card className="flex flex-col gap-4 p-5">
      <h2 className="text-base font-semibold text-ink-900">{title}</h2>
      {children}
    </Card>
  );
}

function ColourField({
  label,
  value,
  onChange,
  disabled,
  error,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  error?: string;
}) {
  return (
    <div className="flex items-end gap-2">
      <input
        type="color"
        aria-label={`${label} picker`}
        value={/^#[0-9a-fA-F]{6}$/.test(value) ? value : '#000000'}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className="mb-0.5 h-9 w-10 shrink-0 cursor-pointer rounded border border-ink-200"
      />
      <TextField
        label={label}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        error={error}
        className="min-w-0 flex-1"
      />
    </div>
  );
}

function TagPicker({
  value,
  tags,
  onChange,
  disabled,
  error,
}: {
  value: string[];
  tags: Array<{ id: string; name: string }>;
  onChange: (ids: string[]) => void;
  disabled?: boolean;
  error?: string;
}) {
  const available = tags.filter((t) => !value.includes(t.id));
  return (
    <div className="flex flex-col gap-2">
      <SelectField
        label="Tags to add (optional)"
        value=""
        disabled={disabled || value.length >= FORM_LIMITS.tags || available.length === 0}
        error={error}
        onChange={(e) => e.target.value && onChange([...value, e.target.value])}
        options={[
          {
            value: '',
            label:
              tags.length === 0
                ? 'No tags yet (add them in Contacts → Fields & tags)'
                : available.length === 0
                  ? 'No more tags'
                  : 'Add a tag',
          },
          ...available.map((t) => ({ value: t.id, label: t.name })),
        ]}
      />
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label="Tags added to people who sign up">
          {value.map((id) => (
            <li
              key={id}
              className="flex items-center gap-1 rounded-full bg-ink-100 py-0.5 pr-1 pl-3 text-sm"
            >
              {tags.find((t) => t.id === id)?.name ?? 'Deleted tag'}
              <button
                type="button"
                disabled={disabled}
                className="rounded-full px-1.5 text-ink-500 hover:bg-ink-200 hover:text-ink-900"
                aria-label={`Remove tag ${tags.find((t) => t.id === id)?.name ?? ''}`}
                onClick={() => onChange(value.filter((x) => x !== id))}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function fieldName(key: string, customFields: CustomFieldSummary[]): string {
  if (key === 'email') return 'Email';
  if (key === 'first_name') return 'First name';
  if (key === 'last_name') return 'Last name';
  return customFields.find((f) => f.id === key)?.label ?? 'Deleted field';
}

function FieldList({
  fields,
  customFields,
  onChange,
  disabled,
  error,
  errorAt,
}: {
  fields: FormField[];
  customFields: CustomFieldSummary[];
  onChange: (fields: FormField[]) => void;
  disabled?: boolean;
  error?: string;
  errorAt: (index: number, part: 'label' | 'options') => string | undefined;
}) {
  const used = new Set(fields.map((f) => f.key));
  const addable = [
    { value: 'first_name', label: 'First name' },
    { value: 'last_name', label: 'Last name' },
    ...customFields.map((f) => ({ value: f.id, label: f.label })),
  ].filter((o) => !used.has(o.value));
  const update = (i: number, patch: Partial<FormField>) =>
    onChange(fields.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  const move = (i: number, by: number) => {
    const next = [...fields];
    const [item] = next.splice(i, 1);
    next.splice(i + by, 0, item!);
    onChange(next);
  };
  return (
    <div className="flex flex-col gap-3">
      {error && <Alert tone="danger">{error}</Alert>}
      <ol className="flex flex-col gap-3">
        {fields.map((f, i) => {
          const name = fieldName(f.key, customFields);
          const type = customFields.find((c) => c.id === f.key)?.type;
          const input = type && formFieldInput(f, type);
          const isTick = input === 'checkbox' || input === 'agreement';
          // A drop-down shows it as the first line; choices have no place for one.
          const hasPlaceholder =
            !input || !['radio', 'checkboxes', 'rating', 'yes_no', 'date'].includes(input);
          return (
            <li key={f.key} className="rounded-md border border-ink-200 p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-ink-900">{name}</span>
                <div className="flex gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={disabled || i === 0}
                    aria-label={`Move ${name} up`}
                    onClick={() => move(i, -1)}
                  >
                    ↑
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={disabled || i === fields.length - 1}
                    aria-label={`Move ${name} down`}
                    onClick={() => move(i, 1)}
                  >
                    ↓
                  </Button>
                  {f.key !== 'email' && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={disabled}
                      aria-label={`Remove ${name}`}
                      onClick={() => onChange(fields.filter((_, j) => j !== i))}
                    >
                      Remove
                    </Button>
                  )}
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <TextField
                  label="Label"
                  value={f.label}
                  disabled={disabled}
                  error={errorAt(i, 'label')}
                  onChange={(e) => update(i, { label: e.target.value })}
                />
                {type && FORM_INPUTS_BY_TYPE[type].length > 1 && (
                  <SelectField
                    label="Shown as"
                    aria-label={`Show ${name} as`}
                    value={input}
                    disabled={disabled}
                    onChange={(e) => update(i, { input: e.target.value as FormFieldInput })}
                    options={FORM_INPUTS_BY_TYPE[type].map((t) => ({
                      value: t,
                      label: FORM_INPUT_LABELS[t],
                    }))}
                  />
                )}
                {!isTick && hasPlaceholder && (
                  <TextField
                    label="Placeholder"
                    value={f.placeholder}
                    disabled={disabled}
                    onChange={(e) => update(i, { placeholder: e.target.value })}
                  />
                )}
              </div>
              {hasFormOptions(input) && (
                <div className="mt-3">
                  <OptionsField
                    value={f.options ?? []}
                    disabled={disabled}
                    error={errorAt(i, 'options')}
                    onChange={(options) => update(i, { options })}
                  />
                </div>
              )}
              {f.key !== 'email' && !isTick && (
                <Checkbox
                  className="mt-2"
                  label="Required"
                  checked={f.required}
                  disabled={disabled}
                  onChange={(e) => update(i, { required: e.target.checked })}
                />
              )}
            </li>
          );
        })}
      </ol>
      {!disabled && fields.length < FORM_LIMITS.fields && (
        <AddQuestion customFields={customFields} onAdd={(field) => onChange([...fields, field])} />
      )}
      {addable.length > 0 && fields.length < FORM_LIMITS.fields && (
        <SelectField
          label="Add a field"
          value=""
          disabled={disabled}
          onChange={(e) => {
            const key = e.target.value;
            if (!key) return;
            onChange([
              ...fields,
              { key, label: fieldName(key, customFields), placeholder: '', required: false },
            ]);
          }}
          options={[{ value: '', label: 'Choose a contact field you already have' }, ...addable]}
        />
      )}
    </div>
  );
}

function PreviewField({ field: f }: { field: PublicFormField }) {
  const options = f.options ?? [];
  if (f.type === 'checkbox') {
    return (
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" tabIndex={-1} /> {f.label}
      </label>
    );
  }
  const label = `${f.label}${f.required ? '' : ' (optional)'}`;
  if (f.type === 'radio' || f.type === 'checkboxes') {
    return (
      <fieldset className="text-sm">
        <legend className="mb-1 font-medium">{label}</legend>
        <div
          className={
            options.every((o) => o.length <= 3)
              ? 'flex flex-wrap gap-x-4 gap-y-1'
              : 'flex flex-col gap-1'
          }
        >
          {options.map((o) => (
            <label key={o} className="flex items-center gap-2">
              <input type={f.type === 'radio' ? 'radio' : 'checkbox'} tabIndex={-1} /> {o}
            </label>
          ))}
        </div>
      </fieldset>
    );
  }
  const box = 'rounded border border-ink-300 bg-white px-2 font-normal text-ink-900';
  return (
    <label className="flex flex-col gap-1 text-sm font-medium">
      {label}
      {f.type === 'select' ? (
        <select tabIndex={-1} className={`h-9 ${box}`}>
          <option>{f.placeholder || 'Choose'}</option>
        </select>
      ) : f.type === 'textarea' ? (
        <textarea
          tabIndex={-1}
          readOnly
          rows={3}
          placeholder={f.placeholder}
          className={`py-1.5 ${box}`}
        />
      ) : (
        <input
          tabIndex={-1}
          readOnly
          type={f.type === 'date' ? 'date' : 'text'}
          placeholder={f.placeholder}
          className={`h-9 ${box}`}
        />
      )}
    </label>
  );
}

/** What visitors see, drawn with the same fields the public endpoint sends. */
export function FormPreview({
  draft,
  customFields,
  organisationName,
}: {
  draft: FormInput;
  customFields: CustomFieldSummary[];
  organisationName: string;
}) {
  const fields = useMemo(
    () => publicFields((draft.fields as FormField[]) ?? [], customFields),
    [draft.fields, customFields],
  );
  const hex = (v: string | undefined, d: string) => (v && /^#[0-9a-fA-F]{6}$/.test(v) ? v : d);
  const s = draft.style ?? {};
  const radius = Math.max(0, Math.min(24, s.radius ?? 8));
  const box: CSSProperties = {
    background: hex(s.background, '#ffffff'),
    color: hex(s.text, '#111827'),
    borderRadius: radius,
  };
  const c = draft.content;
  return (
    <div className="rounded-md bg-ink-100 p-4" aria-label="Form preview">
      <div className="p-5 shadow-sm" style={box}>
        {draft.kind === 'landing' && c.imageUrl && (
          <div className="mb-3 rounded bg-ink-200 p-6 text-center text-xs text-ink-500">Image</div>
        )}
        <p className="text-lg font-semibold">
          {c.heading || (draft.kind === 'landing' ? `Subscribe to ${organisationName}` : '')}
        </p>
        {c.intro && <p className="mt-1 text-sm whitespace-pre-line">{c.intro}</p>}
        <div className="mt-3 flex flex-col gap-3" inert>
          {fields.map((f) => (
            <PreviewField key={f.name} field={f} />
          ))}
          {c.consentText && (
            <p className="text-xs whitespace-pre-line opacity-80">{c.consentText}</p>
          )}
          <span
            className="block py-2 text-center text-sm font-semibold text-white"
            style={{ background: hex(s.accent, '#4f46e5'), borderRadius: radius }}
          >
            {c.buttonLabel || 'Subscribe'}
          </span>
        </div>
      </div>
      {draft.kind === 'popup' && (
        <p className="mt-2 text-xs text-ink-500">Shown over the page with a close button.</p>
      )}
    </div>
  );
}

function ShareCard({ detail }: { detail: FormDetail }) {
  const origin = window.location.origin;
  const page = `${origin}/f/${detail.publicId}`;
  const script = `${origin}/api/f/embed.js`;
  const snippets =
    detail.kind === 'popup'
      ? [
          {
            label: 'Pop-up: paste before </body>',
            code: `<script src="${script}" data-mailora-popup="${detail.publicId}" async></script>`,
          },
        ]
      : [
          {
            label: 'Embed: paste where the form should appear',
            code: `<div data-mailora-form="${detail.publicId}"></div>\n<script src="${script}" async></script>`,
          },
        ];
  snippets.push({
    label: 'Without scripts: an iframe of the hosted page',
    code: `<iframe src="${page}" title="${detail.name.replace(/"/g, '&quot;')}" loading="lazy" style="width:100%;max-width:520px;height:640px;border:0"></iframe>`,
  });
  return (
    <Section title="Share and embed">
      {detail.status !== 'published' && (
        <Alert tone="info">Publish the form to make these work.</Alert>
      )}
      <div className="flex flex-col gap-1">
        <span className="text-sm font-medium text-ink-800">Hosted page</span>
        <a
          href={page}
          target="_blank"
          rel="noopener noreferrer"
          className="text-sm break-all text-brand-700 hover:underline"
        >
          {page}
        </a>
      </div>
      {snippets.map((s) => (
        <CodeSnippet key={s.label} label={s.label} code={s.code} />
      ))}
    </Section>
  );
}

function CodeSnippet({ label, code }: { label: string; code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium text-ink-800">{label}</span>
        <Button
          size="sm"
          variant="ghost"
          onClick={() =>
            void navigator.clipboard?.writeText(code).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            })
          }
        >
          <span aria-live="polite">{copied ? 'Copied' : 'Copy'}</span>
        </Button>
      </div>
      <pre className="overflow-x-auto rounded-md bg-ink-900 p-3 text-xs text-white">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function StatsCard({ id }: { id: string }) {
  const stats = useFormStats(id, 30);
  const t = stats.data?.totals;
  return (
    <Section title="Last 30 days">
      {stats.isPending && <Spinner className="size-4" label="Loading figures" />}
      {stats.isError && <Alert tone="danger">{stats.error.message}</Alert>}
      {t && (
        <>
          <dl className="grid grid-cols-2 gap-4 text-sm">
            <Stat label="Views" value={number.format(t.views)} />
            <Stat label="Sign-ups" value={number.format(t.submissions)} />
            <Stat label="Conversion" value={conversion(t.views, t.submissions)} />
            <Stat label="New contacts" value={number.format(t.newContacts)} />
            <Stat label="Confirmed (double opt-in)" value={number.format(t.confirmations)} />
          </dl>
          <p className="text-xs text-ink-500">
            Views count every time the form or its page loads, including by bots, so conversion is
            an estimate.
          </p>
        </>
      )}
    </Section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-ink-500">{label}</dt>
      <dd className="text-lg font-semibold text-ink-900">{value}</dd>
    </div>
  );
}
