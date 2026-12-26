/**
 * Compact inspector controls. Inputs that need a valid value (colours,
 * numbers, links) keep a local draft while typing and only write to the
 * document once the value is valid, so a half-typed value never reaches it.
 */
import { useId, useState, type ReactNode } from 'react';
import { isSafeHref, type Box, type EmailAlign } from '@mailora/shared';
import { cn } from '../../../lib/cn';

const inputClass =
  'h-8 w-full min-w-0 rounded-md border border-ink-200 bg-white px-2 text-sm text-ink-900 shadow-xs focus:border-brand-500 focus:ring-2 focus:ring-brand-100 focus:outline-none aria-invalid:border-danger-600';

export function Field({
  label,
  htmlFor,
  hint,
  error,
  children,
}: {
  label: string;
  htmlFor?: string;
  hint?: ReactNode;
  error?: string | null;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={htmlFor} className="text-xs font-medium text-ink-700">
        {label}
      </label>
      {children}
      {error ? (
        <p className="text-xs text-danger-700">{error}</p>
      ) : (
        hint && <p className="text-xs text-ink-500">{hint}</p>
      )}
    </div>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 border-b border-ink-100 px-4 py-4 last:border-0">
      <h3 className="text-xs font-semibold tracking-wide text-ink-500 uppercase">{title}</h3>
      {children}
    </section>
  );
}

/** Keeps a draft in step with `value` whenever the value changes from outside (e.g. undo). */
function useDraft<T>(value: T): [T, (v: T) => void] {
  const [draft, setDraft] = useState(value);
  const [seen, setSeen] = useState(value);
  if (!Object.is(seen, value)) {
    setSeen(value);
    setDraft(value);
  }
  return [draft, setDraft];
}

export function TextInput({
  label,
  value,
  onChange,
  maxLength,
  placeholder,
  hint,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  maxLength: number;
  placeholder?: string;
  hint?: ReactNode;
}) {
  const id = useId();
  return (
    <Field label={label} htmlFor={id} hint={hint}>
      <input
        id={id}
        className={inputClass}
        value={value}
        maxLength={maxLength}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value.replace(/[\p{Cc}]/gu, ''))}
      />
    </Field>
  );
}

export function TextArea({
  label,
  value,
  onChange,
  maxLength,
  rows = 8,
  hint,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  maxLength: number;
  rows?: number;
  hint?: ReactNode;
}) {
  const id = useId();
  return (
    <Field
      label={label}
      htmlFor={id}
      hint={hint ?? `${value.length.toLocaleString()} / ${maxLength.toLocaleString()} characters`}
    >
      <textarea
        id={id}
        className={cn(inputClass, 'h-auto py-1.5 font-mono text-xs')}
        rows={rows}
        value={value}
        maxLength={maxLength}
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  );
}

export function NumberInput({
  label,
  value,
  onChange,
  min,
  max,
  step = 1,
  integer = true,
  unit,
  optional,
  placeholder,
}: {
  label: string;
  value: number | undefined;
  onChange: (v: number | undefined) => void;
  min: number;
  max: number;
  step?: number;
  integer?: boolean;
  unit?: string;
  /** Empty is allowed and means "use the default". */
  optional?: boolean;
  placeholder?: string;
}) {
  const id = useId();
  const [draft, setDraft] = useDraft(value === undefined ? '' : String(value));
  const parse = (text: string): number | undefined | null => {
    if (text.trim() === '') return optional ? undefined : null;
    const n = Number(text);
    if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) return null;
    return n;
  };
  const invalid = parse(draft) === null;
  return (
    <Field
      label={unit ? `${label} (${unit})` : label}
      htmlFor={id}
      error={invalid ? `${min}–${max}` : null}
    >
      <input
        id={id}
        type="number"
        inputMode={integer ? 'numeric' : 'decimal'}
        className={inputClass}
        value={draft}
        min={min}
        max={max}
        step={step}
        placeholder={placeholder}
        aria-invalid={invalid || undefined}
        onChange={(e) => {
          setDraft(e.target.value);
          const n = parse(e.target.value);
          if (n !== null) onChange(n);
        }}
        onBlur={() => setDraft(value === undefined ? '' : String(value))}
      />
    </Field>
  );
}

const HEX = /^#[0-9a-fA-F]{6}$/;

export function ColourInput({
  label,
  value,
  onChange,
  optional,
  placeholder,
}: {
  label: string;
  value: string | undefined;
  onChange: (v: string | undefined) => void;
  optional?: boolean;
  placeholder?: string;
}) {
  const id = useId();
  const [draft, setDraft] = useDraft(value ?? '');
  const valid = HEX.test(draft) || (optional && draft === '');
  return (
    <Field label={label} htmlFor={id} error={valid ? null : 'Use a hex colour such as #1a2b3c'}>
      <div className="flex items-center gap-1.5">
        <span className="relative h-8 w-9 shrink-0">
          <input
            type="color"
            aria-label={`${label} picker`}
            className="h-8 w-9 cursor-pointer rounded border border-ink-200 bg-white p-0.5"
            value={HEX.test(draft) ? draft : '#ffffff'}
            onChange={(e) => {
              setDraft(e.target.value);
              onChange(e.target.value.toLowerCase());
            }}
          />
          {/* No colour chosen: a struck-through swatch, not the picker's black. */}
          {!HEX.test(draft) && (
            <span
              aria-hidden="true"
              data-testid="colour-unset"
              className="pointer-events-none absolute inset-1 rounded-sm bg-white bg-[linear-gradient(to_top_right,transparent_calc(50%-1px),var(--color-ink-400)_calc(50%-1px),var(--color-ink-400)_calc(50%+1px),transparent_calc(50%+1px))]"
            />
          )}
        </span>
        <input
          id={id}
          className={cn(inputClass, 'font-mono placeholder:font-sans')}
          value={draft}
          maxLength={7}
          placeholder={optional ? (placeholder ?? 'Default') : undefined}
          aria-invalid={!valid || undefined}
          onChange={(e) => {
            const v = e.target.value.trim();
            setDraft(v);
            if (HEX.test(v)) onChange(v.toLowerCase());
            else if (optional && v === '') onChange(undefined);
          }}
          onBlur={() => setDraft(value ?? '')}
        />
      </div>
    </Field>
  );
}

export function LinkInput({
  label,
  value,
  onChange,
  required,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  required?: boolean;
}) {
  const id = useId();
  const listId = useId();
  const [draft, setDraft] = useDraft(value);
  const trimmed = draft.trim();
  const valid = trimmed.length <= 2000 && isSafeHref(trimmed);
  return (
    <Field
      label={label}
      htmlFor={id}
      error={valid ? null : 'Use a web address (https://…), mailto:, tel: or a merge tag'}
      hint={required && trimmed === '' ? 'Needed before sending' : undefined}
    >
      <input
        id={id}
        className={inputClass}
        value={draft}
        list={listId}
        inputMode="url"
        placeholder="https://"
        aria-invalid={!valid || undefined}
        onChange={(e) => {
          setDraft(e.target.value);
          const v = e.target.value.trim();
          if (v.length <= 2000 && isSafeHref(v)) onChange(v);
        }}
        onBlur={() => setDraft(value)}
      />
      <datalist id={listId}>
        <option value="{{unsubscribe_url}}" />
        <option value="https://" />
        <option value="mailto:" />
      </datalist>
    </Field>
  );
}

export function SelectInput<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (v: T) => void;
}) {
  const id = useId();
  return (
    <Field label={label} htmlFor={id}>
      <select
        id={id}
        className={inputClass}
        value={value}
        onChange={(e) => onChange(e.target.value as T)}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

export function Toggle({
  label,
  checked,
  onChange,
  hint,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  hint?: string;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-2">
      <input
        id={id}
        type="checkbox"
        className="mt-0.5 size-4 rounded border-ink-300 accent-brand-600"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <label htmlFor={id} className="text-sm text-ink-800">
        {label}
        {hint && <span className="block text-xs text-ink-500">{hint}</span>}
      </label>
    </div>
  );
}

export function Segmented<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (v: T) => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs font-medium text-ink-700" id={`seg-${label}`}>
        {label}
      </span>
      <div
        role="radiogroup"
        aria-label={label}
        className="flex rounded-md border border-ink-200 bg-ink-50 p-0.5"
      >
        {options.map((o) => (
          <button
            key={String(o.value)}
            type="button"
            role="radio"
            aria-checked={o.value === value}
            className={cn(
              'h-7 flex-1 rounded px-2 text-xs font-medium',
              o.value === value
                ? 'bg-white text-ink-900 shadow-xs'
                : 'text-ink-600 hover:text-ink-900',
            )}
            onClick={() => onChange(o.value)}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export const ALIGN_OPTIONS: ReadonlyArray<{ value: EmailAlign; label: string }> = [
  { value: 'left', label: 'Left' },
  { value: 'center', label: 'Centre' },
  { value: 'right', label: 'Right' },
];

export function BoxInput({
  label,
  value,
  onChange,
  max = 120,
}: {
  label: string;
  value: Box;
  onChange: (v: Box) => void;
  max?: number;
}) {
  const sides = ['top', 'right', 'bottom', 'left'] as const;
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="mb-1 text-xs font-medium text-ink-700">{label} (px)</legend>
      <div className="grid grid-cols-4 gap-1.5">
        {sides.map((side) => (
          <BoxSide
            key={side}
            side={side}
            value={value[side]}
            max={max}
            onChange={(n) => onChange({ ...value, [side]: n })}
          />
        ))}
      </div>
    </fieldset>
  );
}

function BoxSide({
  side,
  value,
  max,
  onChange,
}: {
  side: string;
  value: number;
  max: number;
  onChange: (n: number) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useDraft(String(value));
  return (
    <div className="flex flex-col items-center gap-0.5">
      <input
        id={id}
        type="number"
        min={0}
        max={max}
        className={cn(inputClass, 'px-1 text-center')}
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          const n = Number(e.target.value);
          if (e.target.value !== '' && Number.isInteger(n) && n >= 0 && n <= max) onChange(n);
        }}
        onBlur={() => setDraft(String(value))}
      />
      <label htmlFor={id} className="text-[10px] text-ink-500 capitalize">
        {side}
      </label>
    </div>
  );
}
