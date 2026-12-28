import { z } from 'zod';
import type { CustomFieldType } from './contacts.js';
import { colourSchema, imageSrcSchema } from './email/document.js';
import { parseFieldValue } from './imports.js';
import { NO_CONTROL_CHARACTERS, emailSchema } from './schemas/auth.js';

// The shared package compiles without DOM or Node types (as in email/lint.ts).
declare const URL: new (input: string) => {
  protocol: string;
  hostname: string;
  username: string;
  password: string;
};

// ---- Kinds, statuses and limits (ADR-0014) -----------------------------------

export const FORM_KINDS = ['embedded', 'popup', 'landing'] as const;
export type FormKind = (typeof FORM_KINDS)[number];
export const FORM_KIND_LABELS: Record<FormKind, string> = {
  embedded: 'Embedded form',
  popup: 'Pop-up form',
  landing: 'Landing page',
};

export const FORM_STATUSES = ['draft', 'published'] as const;
export type FormStatus = (typeof FORM_STATUSES)[number];

export const FORM_AFTER_SUBMIT = ['message', 'page', 'redirect'] as const;
export type FormAfterSubmit = (typeof FORM_AFTER_SUBMIT)[number];

export const FORM_LIMITS = {
  /** Forms per organisation. */
  forms: 100,
  fields: 20,
  /** Choices in a drop-down, single or multiple choice field. */
  options: 50,
  tags: 20,
  allowedDomains: 10,
  /** A submission sooner than this after the form was shown is refused (bots). */
  minFillMs: 2_000,
  /** The signed issued-at token is valid this long. */
  tokenMaxAgeMs: 24 * 60 * 60 * 1000,
  /** Confirmation links expire after this many days. */
  confirmationDays: 7,
  /** At most one confirmation email per address and organisation in this many hours. */
  confirmationCooldownHours: 24,
  /** At most this many confirmation emails per address per UTC day, across all organisations. */
  confirmationsPerAddressPerDay: 3,
  /** Default ceiling on accepted submissions per form per hour. */
  submissionsPerHour: 500,
  popupDelayMaxSeconds: 600,
  popupFrequencyMaxDays: 365,
} as const;

/** The public id in embed codes and page URLs: 16 base62 characters. */
export const FORM_PUBLIC_ID = /^[A-Za-z0-9]{16}$/;

/** The hidden field that people never see and bots fill in. */
export const FORM_HONEYPOT_FIELD = 'mlr_website';
/** The signed issued-at token's field name. */
export const FORM_TOKEN_FIELD = 'mlr_token';

// ---- Building blocks ---------------------------------------------------------

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Use at most ${max} characters`)
    .regex(NO_CONTROL_CHARACTERS, 'Use letters, numbers and punctuation only');

/** Paragraph text: line breaks allowed (normalised to \n), other control characters not. */
const paragraphs = (max: number) =>
  z
    .string()
    .transform((v) => v.replace(/\r\n?/g, '\n').trim())
    .pipe(
      z
        .string()
        .max(max, `Use at most ${max} characters`)
        .regex(/^(?:[^\p{Cc}]|\n)*$/u, 'Use letters, numbers and punctuation only'),
    );

/** An https:// address. Pages only ever link to https. */
export const httpsUrlSchema = z
  .string()
  .trim()
  .max(2000, 'Use a shorter address')
  .refine((v) => {
    try {
      const u = new URL(v);
      return u.protocol === 'https:' && !u.username && !u.password && u.hostname.includes('.');
    } catch {
      return false;
    }
  }, 'Use a full address starting with https://');

const optionalHttpsUrl = z
  .union([httpsUrlSchema, z.literal(''), z.null()])
  .optional()
  .transform((v) => (v ? v : null));

/**
 * The landing page image: the same rule as email images (http or https), so
 * an image-library address works in local development too (ADR-0022).
 */
const optionalImageUrl = z
  .union([imageSrcSchema, z.null()])
  .optional()
  .transform((v) => (v ? v : null));

/** A website domain a form may be embedded on: example.com, or *.example.com for its subdomains. */
export const formDomainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(
    /^(\*\.)?(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/,
    'Use a domain such as example.com or *.example.com',
  );

/** Field keys: the standard fields, or a custom field's id. */
export const FORM_STANDARD_FIELDS = ['email', 'first_name', 'last_name'] as const;
export type FormStandardField = (typeof FORM_STANDARD_FIELDS)[number];
const fieldKey = z.union([z.enum(FORM_STANDARD_FIELDS), z.uuid()]);

/**
 * How a custom field is asked for. The answer is stored as the custom field's
 * own type, so segments, imports and merge tags work as for any other field.
 */
export const FORM_INPUTS_BY_TYPE = {
  text: ['text', 'textarea', 'phone', 'url', 'select', 'radio', 'checkboxes'],
  number: ['number', 'rating'],
  date: ['date'],
  boolean: ['checkbox', 'yes_no', 'agreement'],
} as const satisfies Record<CustomFieldType, readonly string[]>;
export const FORM_INPUTS = [
  ...FORM_INPUTS_BY_TYPE.text,
  ...FORM_INPUTS_BY_TYPE.number,
  ...FORM_INPUTS_BY_TYPE.date,
  ...FORM_INPUTS_BY_TYPE.boolean,
] as const;
export type FormFieldInput = (typeof FORM_INPUTS)[number];
export const FORM_INPUT_LABELS: Record<FormFieldInput, string> = {
  text: 'Short text',
  textarea: 'Long text',
  phone: 'Phone number',
  url: 'Website address',
  select: 'Drop-down list',
  radio: 'Single choice',
  checkboxes: 'Multiple choice',
  number: 'Number',
  rating: 'Rating (1 to 5)',
  date: 'Date',
  checkbox: 'Tick box',
  yes_no: 'Yes or no',
  agreement: 'Must agree',
};
/** The type of custom field that keeps an input's answers. */
export const formInputType = (input: FormFieldInput): CustomFieldType =>
  (Object.keys(FORM_INPUTS_BY_TYPE) as CustomFieldType[]).find((t) =>
    (FORM_INPUTS_BY_TYPE[t] as readonly string[]).includes(input),
  )!;
/** Inputs whose choices the form lists. */
export const hasFormOptions = (input: FormFieldInput | undefined): boolean =>
  input === 'select' || input === 'radio' || input === 'checkboxes';

/** Several choices are stored as one text value. */
const joinChoices = (choices: readonly string[]) => choices.join(', ');

export const formFieldSchema = z
  .object({
    key: fieldKey,
    label: text(100).min(1, 'Give the field a label'),
    placeholder: text(100).default(''),
    required: z.boolean().default(false),
    /** Custom fields only; absent: the plain input for the field's type. */
    input: z.enum(FORM_INPUTS).optional(),
    options: z
      .array(text(100).min(1, 'Remove the empty choice'))
      .max(FORM_LIMITS.options, `List at most ${FORM_LIMITS.options} choices`)
      .optional(),
  })
  .superRefine((f, ctx) => {
    if (!hasFormOptions(f.input)) return;
    const options = f.options ?? [];
    const fail = (message: string) => ctx.addIssue({ code: 'custom', path: ['options'], message });
    if (options.length < (f.input === 'checkboxes' ? 1 : 2)) {
      fail(f.input === 'checkboxes' ? 'List at least one choice' : 'List at least two choices');
    } else if (new Set(options).size !== options.length) {
      fail('Each choice can appear once');
    } else if (f.input === 'checkboxes' && joinChoices(options).length > 500) {
      fail('Use at most 500 characters for all the choices together');
    }
  });
export type FormField = z.infer<typeof formFieldSchema>;

export const formContentSchema = z.object({
  heading: text(150).default(''),
  intro: paragraphs(1000).default(''),
  buttonLabel: text(40).min(1, 'Give the button a label').default('Subscribe'),
  /** Shown above the button, and kept with each subscription as consent evidence. */
  consentText: paragraphs(1000).default(''),
  privacyUrl: optionalHttpsUrl,
  successMessage: paragraphs(500)
    .refine((v) => v.length > 0, 'Write a message for after sign-up')
    .default('Thank you for subscribing.'),
  afterSubmit: z.enum(FORM_AFTER_SUBMIT).default('message'),
  redirectUrl: optionalHttpsUrl,
  /** Landing pages: an image shown above the form. */
  imageUrl: optionalImageUrl,
});
export type FormContent = z.infer<typeof formContentSchema>;

export const formStyleSchema = z.object({
  accent: colourSchema.default('#4f46e5'),
  background: colourSchema.default('#ffffff'),
  text: colourSchema.default('#111827'),
  radius: z.number().int().min(0).max(24).default(8),
});
export type FormStyle = z.infer<typeof formStyleSchema>;

export const formPopupSchema = z.object({
  trigger: z.enum(['delay', 'exit']).default('delay'),
  delaySeconds: z.number().int().min(0).max(FORM_LIMITS.popupDelayMaxSeconds).default(5),
  /** Show the pop-up to a visitor at most once in this many days. */
  frequencyDays: z.number().int().min(1).max(FORM_LIMITS.popupFrequencyMaxDays).default(30),
});
export type FormPopup = z.infer<typeof formPopupSchema>;

const idList = (max: number) =>
  z
    .array(z.uuid())
    .max(max, `Choose at most ${max}`)
    .transform((ids) => [...new Set(ids)]);

export const formInputSchema = z
  .object({
    name: text(120).min(1, 'Give the form a name'),
    kind: z.enum(FORM_KINDS),
    audienceId: z.uuid().nullable().default(null),
    tagIds: idList(FORM_LIMITS.tags).default([]),
    fields: z
      .array(formFieldSchema)
      .min(1)
      .max(FORM_LIMITS.fields, `Use at most ${FORM_LIMITS.fields} fields`),
    content: formContentSchema,
    style: formStyleSchema.default(formStyleSchema.parse({})),
    popup: formPopupSchema.default(formPopupSchema.parse({})),
    allowedDomains: z
      .array(formDomainSchema)
      .max(FORM_LIMITS.allowedDomains, `List at most ${FORM_LIMITS.allowedDomains} domains`)
      .transform((d) => [...new Set(d)])
      .default([]),
  })
  .superRefine((form, ctx) => {
    const keys = form.fields.map((f) => f.key);
    if (keys.filter((k) => k === 'email').length !== 1) {
      ctx.addIssue({ code: 'custom', path: ['fields'], message: 'The form needs one email field' });
    }
    if (new Set(keys).size !== keys.length) {
      ctx.addIssue({ code: 'custom', path: ['fields'], message: 'Each field can appear once' });
    }
    if (form.content.afterSubmit === 'redirect' && !form.content.redirectUrl) {
      ctx.addIssue({
        code: 'custom',
        path: ['content', 'redirectUrl'],
        message: 'Enter the address to send people to',
      });
    }
  })
  .transform((form) => ({
    ...form,
    // The email field is always required, whatever the stored flag says.
    fields: form.fields.map((f) => (f.key === 'email' ? { ...f, required: true } : f)),
  }));
export type FormInput = z.input<typeof formInputSchema>;
export type FormDefinition = z.output<typeof formInputSchema>;

// ---- The public definition the embed script and hosted page use --------------

export interface PublicFormField {
  /** `email`, `first_name`, `last_name`, or `f_<custom field id>`. */
  name: string;
  label: string;
  placeholder: string;
  required: boolean;
  type:
    | 'email'
    | 'text'
    | 'textarea'
    | 'tel'
    | 'url'
    | 'number'
    | 'date'
    | 'checkbox'
    | 'select'
    | 'radio'
    | 'checkboxes';
  /** For `select`, `radio` and `checkboxes`: what can be chosen. */
  options?: string[];
}

export interface PublicForm {
  id: string;
  kind: FormKind;
  fields: PublicFormField[];
  heading: string;
  intro: string;
  buttonLabel: string;
  consentText: string;
  privacyUrl: string | null;
  successMessage: string;
  style: FormStyle;
  popup: FormPopup;
  organisationName: string;
  /** Signed issued-at token to send back with the submission. */
  token: string;
}

export interface PublicSubmitResult {
  ok: true;
  /** What the visitor sees: the success message, plus a line about the confirmation email when it applies. */
  message: string;
  confirmationRequired: boolean;
  /** Where to send the visitor, when the form redirects. */
  redirectUrl: string | null;
}

export const CONFIRMATION_REQUIRED_MESSAGE =
  'Please check your inbox and click the link in our email to confirm.';

/** A custom field's input name in public forms. */
export const customFieldInputName = (id: string) => `f_${id}`;

const YES_NO = ['Yes', 'No'];
const RATINGS = ['1', '2', '3', '4', '5'];

/**
 * The input a field uses: its own, if the custom field's type can hold the
 * answers, else the plain one for that type.
 */
export function formFieldInput(
  field: Pick<FormField, 'input'>,
  type: CustomFieldType,
): FormFieldInput {
  const allowed: readonly FormFieldInput[] = FORM_INPUTS_BY_TYPE[type];
  return field.input && allowed.includes(field.input) ? field.input : allowed[0]!;
}

function publicInput(
  input: FormFieldInput,
  options: string[],
): Pick<PublicFormField, 'type' | 'options'> {
  switch (input) {
    case 'phone':
      return { type: 'tel' };
    case 'agreement':
      return { type: 'checkbox' };
    case 'yes_no':
      return { type: 'radio', options: YES_NO };
    case 'rating':
      return { type: 'radio', options: RATINGS };
    case 'select':
    case 'radio':
    case 'checkboxes':
      return { type: input, options };
    default:
      return { type: input };
  }
}

export interface FormFieldDefinition {
  id: string;
  label: string;
  type: CustomFieldType;
}

/**
 * The fields a visitor sees. Custom fields that were deleted since the form
 * was saved are left out.
 */
export function publicFields(
  fields: readonly FormField[],
  customFields: readonly FormFieldDefinition[],
): PublicFormField[] {
  const byId = new Map(customFields.map((f) => [f.id, f]));
  const out: PublicFormField[] = [];
  for (const f of fields) {
    if (f.key === 'email' || f.key === 'first_name' || f.key === 'last_name') {
      out.push({
        name: f.key,
        label: f.label,
        placeholder: f.placeholder,
        required: f.key === 'email' ? true : f.required,
        type: f.key === 'email' ? 'email' : 'text',
      });
      continue;
    }
    const def = byId.get(f.key);
    if (!def) continue;
    const input = formFieldInput(f, def.type);
    out.push({
      name: customFieldInputName(def.id),
      label: f.label,
      placeholder: f.placeholder,
      // A required tick box would force everyone to tick it, which only an agreement means.
      required: input === 'agreement' ? true : input === 'checkbox' ? false : f.required,
      ...publicInput(input, f.options ?? []),
    });
  }
  return out;
}

// ---- Submissions -------------------------------------------------------------

export interface ValidSubmission {
  ok: true;
  email: string;
  firstName: string | null;
  lastName: string | null;
  /** Custom field values keyed by field id; blank values are left out. */
  attributes: Record<string, string | number | boolean>;
}
export type SubmissionResult =
  ValidSubmission | { ok: false; fieldErrors: Record<string, string[]> };

const NAME_MAX = 100;

/** Read one submitted value as a string: JSON values, or form-encoded strings. */
function asText(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'number' || typeof raw === 'boolean') return String(raw);
  if (Array.isArray(raw) && raw.length > 0) return asText(raw[raw.length - 1]);
  return null;
}

const PHONE = /^\+?[0-9 ()./-]{5,30}$/;

/** A website address, with https:// added when only a domain was typed; null if it is not one. */
function asWebAddress(raw: string): string | null {
  const v = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`;
  if (v.length > 500 || /\s/.test(v)) return null;
  try {
    const u = new URL(v);
    const web = u.protocol === 'https:' || u.protocol === 'http:';
    return web && !u.username && !u.password && u.hostname.includes('.') ? v : null;
  } catch {
    return null;
  }
}

/**
 * One answer as text for the custom field's type, or what is wrong with it.
 * A choice must be one the form offers: a visitor cannot store another.
 */
function answerText(
  field: FormField,
  input: FormFieldInput,
  raw: unknown,
): { value: string } | { error: string } {
  const options = field.options ?? [];
  if (input === 'checkboxes') {
    const list = (Array.isArray(raw) ? raw : [raw]).map((v) => asText(v)?.trim() ?? '');
    const chosen = new Set(list.filter(Boolean));
    if ([...chosen].some((c) => !options.includes(c))) return { error: 'Choose from the list' };
    return { value: joinChoices(options.filter((o) => chosen.has(o))) };
  }
  const value = (asText(raw) ?? '').trim();
  if (!value) return { value };
  switch (input) {
    case 'select':
    case 'radio':
      return options.includes(value) ? { value } : { error: 'Choose from the list' };
    case 'rating':
      return RATINGS.includes(value) ? { value } : { error: 'Choose from 1 to 5' };
    case 'yes_no':
      return /^(yes|no|true|false)$/i.test(value) ? { value } : { error: 'Choose yes or no' };
    case 'phone':
      return PHONE.test(value) && value.replace(/\D/g, '').length >= 5
        ? { value }
        : { error: 'Enter a phone number, for example +27 82 123 4567' };
    case 'url': {
      const url = asWebAddress(value);
      return url ? { value: url } : { error: 'Enter a website address such as example.com' };
    }
    case 'textarea':
      // Contact fields hold one line.
      return { value: value.replace(/\s*[\r\n]+\s*/g, ' ') };
    default:
      return { value };
  }
}

/**
 * Validate a submission against the form's fields, with the same rules as
 * contacts and imports. Unknown inputs are ignored. A checkbox that is not
 * ticked sends nothing, which means "no".
 */
export function validateSubmission(
  fields: readonly FormField[],
  customFields: readonly FormFieldDefinition[],
  body: Record<string, unknown>,
): SubmissionResult {
  const errors: Record<string, string[]> = {};
  const fail = (name: string, message: string) => {
    errors[name] = [message];
  };
  const byId = new Map(customFields.map((f) => [f.id, f]));
  let email = '';
  let firstName: string | null = null;
  let lastName: string | null = null;
  const attributes: Record<string, string | number | boolean> = {};

  for (const f of fields) {
    if (f.key === 'email') {
      const parsed = emailSchema.safeParse(asText(body.email) ?? '');
      if (!parsed.success) fail('email', 'Enter a valid email address');
      else email = parsed.data;
      continue;
    }
    if (f.key === 'first_name' || f.key === 'last_name') {
      const v = (asText(body[f.key]) ?? '').trim();
      if (!v) {
        if (f.required) fail(f.key, `Enter your ${f.label.toLowerCase()}`);
        continue;
      }
      if (v.length > NAME_MAX || !NO_CONTROL_CHARACTERS.test(v)) {
        fail(f.key, `Use at most ${NAME_MAX} letters, numbers and punctuation`);
        continue;
      }
      if (f.key === 'first_name') firstName = v;
      else lastName = v;
      continue;
    }
    const def = byId.get(f.key);
    if (!def) continue;
    const name = customFieldInputName(def.id);
    const input = formFieldInput(f, def.type);
    const answer = answerText(f, input, body[name]);
    if ('error' in answer) {
      fail(name, answer.error);
      continue;
    }
    const raw = answer.value;
    if (input === 'checkbox' || input === 'agreement') {
      // Checkboxes post "on" (or the script's true) when ticked, nothing when not.
      const ticked = raw !== '' && raw !== 'false' && raw !== '0';
      if (input === 'agreement' && !ticked) fail(name, 'Tick this box to continue');
      else attributes[def.id] = ticked;
      continue;
    }
    if (!raw) {
      if (f.required) {
        fail(name, publicInput(input, []).options ? 'Choose an answer' : `Fill in ${f.label}`);
      }
      continue;
    }
    const parsed = parseFieldValue(def.type, raw);
    if (!parsed.ok) {
      fail(
        name,
        def.type === 'date'
          ? 'Enter a date as YYYY-MM-DD'
          : def.type === 'number'
            ? 'Enter a number'
            : 'Use at most 500 letters, numbers and punctuation',
      );
      continue;
    }
    attributes[def.id] = parsed.value;
  }
  if (Object.keys(errors).length > 0) return { ok: false, fieldErrors: errors };
  return { ok: true, email, firstName, lastName, attributes };
}

/** Is this Origin allowed by the form's domain list? An empty list allows every site. */
export function originAllowed(origin: string, allowedDomains: readonly string[]): boolean {
  if (allowedDomains.length === 0) return true;
  let host: string;
  try {
    host = new URL(origin).hostname.toLowerCase();
  } catch {
    return false;
  }
  return allowedDomains.some((d) => (d.startsWith('*.') ? host.endsWith(d.slice(1)) : host === d));
}

// ---- Built-in form templates -------------------------------------------------

export interface FormTemplate {
  key: string;
  name: string;
  description: string;
  kind: FormKind;
  build(): Omit<FormInput, 'name' | 'audienceId' | 'tagIds'>;
}

const consent =
  'By subscribing you agree to receive our emails. You can unsubscribe at any time using the link in every email.';

export const FORM_TEMPLATES: readonly FormTemplate[] = [
  {
    key: 'newsletter',
    name: 'Newsletter sign-up',
    description: 'Email and first name, for a page or a sidebar.',
    kind: 'embedded',
    build: () => ({
      kind: 'embedded',
      fields: [
        { key: 'email', label: 'Email address', placeholder: 'you@example.com', required: true },
        { key: 'first_name', label: 'First name', placeholder: '', required: false },
      ],
      content: {
        heading: 'Join our newsletter',
        intro: 'News, ideas and offers, about once a month.',
        buttonLabel: 'Subscribe',
        consentText: consent,
        successMessage: 'Thank you for subscribing.',
      },
    }),
  },
  {
    key: 'popup-offer',
    name: 'Pop-up offer',
    description: 'A short offer that opens after a few seconds.',
    kind: 'popup',
    build: () => ({
      kind: 'popup',
      fields: [
        { key: 'email', label: 'Email address', placeholder: 'you@example.com', required: true },
      ],
      content: {
        heading: 'Get 10% off your first order',
        intro: 'Subscribe and we will email you a code.',
        buttonLabel: 'Send my code',
        consentText: consent,
        successMessage: 'Thank you. Your code is on its way.',
      },
      popup: { trigger: 'delay', delaySeconds: 8, frequencyDays: 30 },
    }),
  },
  {
    key: 'event',
    name: 'Event registration',
    description: 'A landing page with name and email for an event or webinar.',
    kind: 'landing',
    build: () => ({
      kind: 'landing',
      fields: [
        { key: 'first_name', label: 'First name', placeholder: '', required: true },
        { key: 'last_name', label: 'Last name', placeholder: '', required: false },
        { key: 'email', label: 'Email address', placeholder: 'you@example.com', required: true },
      ],
      content: {
        heading: 'Save your seat',
        intro: 'Register and we will email you the details and a reminder before it starts.',
        buttonLabel: 'Register',
        consentText:
          'We will email you about this event and similar ones. You can unsubscribe at any time.',
        successMessage: 'You are registered. See you there.',
        afterSubmit: 'page',
      },
    }),
  },
  {
    key: 'minimal',
    name: 'Minimal',
    description: 'Just an email address and a button.',
    kind: 'embedded',
    build: () => ({
      kind: 'embedded',
      fields: [
        { key: 'email', label: 'Email address', placeholder: 'you@example.com', required: true },
      ],
      content: { buttonLabel: 'Subscribe', consentText: consent },
    }),
  },
];

// ---- API shapes --------------------------------------------------------------

export interface FormSummary {
  id: string;
  name: string;
  kind: FormKind;
  status: FormStatus;
  publicId: string;
  audienceId: string | null;
  audienceName: string | null;
  views: number;
  submissions: number;
  updatedAt: string;
}

export interface FormDetail extends FormDefinition {
  id: string;
  status: FormStatus;
  publicId: string;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
  /** Bumped on each save; the editor sends it back so two people cannot overwrite each other. */
  revision: number;
}

export interface FormDayStats {
  day: string;
  views: number;
  submissions: number;
  newContacts: number;
  confirmations: number;
}

export interface FormStats {
  days: FormDayStats[];
  totals: Omit<FormDayStats, 'day'>;
}
