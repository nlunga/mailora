import { useState, type FormEvent } from 'react';
import {
  FORM_INPUTS,
  FORM_INPUT_LABELS,
  FORM_LIMITS,
  formFieldSchema,
  formInputType,
  hasFormOptions,
  type CustomFieldSummary,
  type FormField,
  type FormFieldInput,
} from '@mailora/shared';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Icon, type IconName } from '../../components/ui/Icon';
import { TextAreaField } from '../../components/ui/TextAreaField';
import { TextField } from '../../components/ui/TextField';
import { useCreateCustomField } from '../contacts/api';
import { freeKey } from '../contacts/suggest-key';

const ICONS: Record<FormFieldInput, IconName> = {
  text: 'text',
  textarea: 'edit',
  phone: 'phone',
  url: 'link',
  select: 'chevron',
  radio: 'radio',
  checkboxes: 'checks',
  number: 'hash',
  rating: 'star',
  date: 'calendar',
  checkbox: 'check',
  yes_no: 'branch',
  agreement: 'shield',
};

/** Choices typed one per line. */
const parseOptions = (text: string) => [
  ...new Set(
    text
      .split('\n')
      .map((o) => o.trim())
      .filter(Boolean),
  ),
];

/** The choices of a drop-down, single or multiple choice field. */
export function OptionsField({
  value,
  onChange,
  disabled,
  error,
}: {
  value: string[];
  onChange: (options: string[]) => void;
  disabled?: boolean;
  error?: string;
}) {
  // The text as typed: a new, still empty line is not a choice yet.
  const [text, setText] = useState(value.join('\n'));
  return (
    <TextAreaField
      label="Choices"
      rows={4}
      value={text}
      disabled={disabled}
      error={error}
      hint="One per line."
      onChange={(e) => {
        setText(e.target.value);
        onChange(parseOptions(e.target.value));
      }}
    />
  );
}

/**
 * A new question of any type. It makes a contact field to keep the answers,
 * so they can be used in segments, merge tags and exports.
 */
export function AddQuestion({
  customFields,
  onAdd,
}: {
  customFields: CustomFieldSummary[];
  onAdd: (field: FormField) => void;
}) {
  const create = useCreateCustomField();
  const [input, setInput] = useState<FormFieldInput | null>(null);
  const [label, setLabel] = useState('');
  const [options, setOptions] = useState<string[]>([]);

  const choose = (next: FormFieldInput) => {
    create.reset();
    setInput(next);
  };
  const close = () => {
    setInput(null);
    setLabel('');
    setOptions([]);
  };

  const draft = {
    label,
    placeholder: '',
    required: input === 'agreement',
    ...(input ? { input } : {}),
    ...(hasFormOptions(input ?? undefined) ? { options } : {}),
  };
  // Checked before the contact field is made; the key stands in for its id.
  const checked = formFieldSchema.safeParse({ ...draft, key: 'email' });
  const optionsError = checked.success
    ? undefined
    : checked.error.issues.find((i) => i.path[0] === 'options')?.message;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!input || !checked.success) return;
    create.mutate(
      {
        label: checked.data.label.slice(0, 60),
        key: freeKey(
          label,
          customFields.map((f) => f.key),
        ),
        type: formInputType(input),
      },
      {
        onSuccess: ({ id }) => {
          onAdd({ ...checked.data, key: id });
          close();
        },
      },
    );
  };

  return (
    <div className="flex flex-col gap-3">
      <div>
        <h3 className="text-sm font-medium text-ink-800">New question</h3>
        <p className="mt-0.5 text-sm text-ink-500">
          Answers are kept in a new contact field, ready for segments and merge tags.
        </p>
      </div>
      <div
        role="group"
        aria-label="Question types"
        className="grid grid-cols-2 gap-2 sm:grid-cols-3"
      >
        {FORM_INPUTS.map((t) => (
          <button
            key={t}
            type="button"
            aria-pressed={t === input}
            onClick={() => choose(t)}
            className="flex min-h-10 items-center gap-2 rounded-md border border-ink-200 bg-white px-3 py-2 text-left text-sm text-ink-800 transition-colors hover:border-ink-400 aria-pressed:border-brand-600 aria-pressed:bg-brand-50"
          >
            <Icon name={ICONS[t]} className="shrink-0 text-ink-500" />
            {FORM_INPUT_LABELS[t]}
          </button>
        ))}
      </div>
      {input && (
        <form
          onSubmit={submit}
          aria-label={`New ${FORM_INPUT_LABELS[input].toLowerCase()} question`}
          className="flex flex-col gap-3 rounded-md bg-ink-50 p-4"
        >
          {create.isError && <Alert tone="danger">{create.error.message}</Alert>}
          <TextField
            label="Question"
            autoFocus
            maxLength={100}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder={
              input === 'agreement' ? 'I agree to the terms and conditions' : 'What visitors see'
            }
          />
          {hasFormOptions(input) && (
            <OptionsField
              key={input}
              value={options}
              onChange={setOptions}
              error={options.length > FORM_LIMITS.options ? optionsError : undefined}
            />
          )}
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={!checked.success} loading={create.isPending}>
              Add question
            </Button>
            <Button size="sm" variant="ghost" onClick={close}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
