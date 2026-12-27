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

export const formFieldSchema = z.object({
  key: fieldKey,
  label: text(100).min(1, 'Give the field a label'),
  placeholder: text(100).default(''),
  required: z.boolean().default(false),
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
  type: 'email' | 'text' | 'number' | 'date' | 'checkbox';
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

const INPUT_TYPES: Record<CustomFieldType, PublicFormField['type']> = {
  text: 'text',
  number: 'number',
  date: 'date',
  boolean: 'checkbox',
};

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
    out.push({
      name: customFieldInputName(def.id),
      label: f.label,
      placeholder: f.placeholder,
      // A required checkbox would force everyone to tick it: yes/no fields are never required.
      required: def.type === 'boolean' ? false : f.required,
      type: INPUT_TYPES[def.type],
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
    const raw = (asText(body[name]) ?? '').trim();
    if (def.type === 'boolean') {
      // Checkboxes post "on" (or the script's true) when ticked, nothing when not.
      attributes[def.id] = raw !== '' && raw !== 'false' && raw !== '0';
      continue;
    }
    if (!raw) {
      if (f.required) fail(name, `Fill in ${f.label}`);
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
