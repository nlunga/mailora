import { z } from 'zod';
import { CONTACT_LIMITS, CUSTOM_FIELD_TYPES, SUBSCRIBER_STATES } from '../contacts.js';
import { NO_CONTROL_CHARACTERS, emailSchema } from './auth.js';

const plainText = (max: number, tooLong: string) =>
  z
    .string()
    .trim()
    .max(max, tooLong)
    .regex(NO_CONTROL_CHARACTERS, 'Use letters, numbers and punctuation only');

/** Optional name part: blank becomes null. */
const optionalName = plainText(100, 'Use at most 100 characters')
  .nullish()
  .transform((v) => (v ? v : null));

// ---- Audiences, tags, custom fields ------------------------------------------

export const audienceInputSchema = z.object({
  name: plainText(80, 'Use at most 80 characters').min(1, 'Enter a name'),
  description: plainText(500, 'Use at most 500 characters')
    .nullish()
    .transform((v) => (v ? v : null)),
  doubleOptIn: z.boolean().default(true),
});
export type AudienceInput = z.input<typeof audienceInputSchema>;

export const tagInputSchema = z.object({
  name: plainText(50, 'Use at most 50 characters').min(1, 'Enter a tag name'),
});

/** Keys of a contact's own details: a custom field with one would shadow them in emails. */
export const RESERVED_FIELD_KEYS: ReadonlySet<string> = new Set([
  'email',
  'first_name',
  'last_name',
]);

export const customFieldKeySchema = z
  .string()
  .trim()
  .regex(
    /^[a-z][a-z0-9_]{0,39}$/,
    'Start with a letter; use lower-case letters, digits and underscores (max 40)',
  )
  .refine((k) => !RESERVED_FIELD_KEYS.has(k), 'That key is used by every contact already');

export const customFieldCreateSchema = z.object({
  label: plainText(60, 'Use at most 60 characters').min(1, 'Enter a label'),
  key: customFieldKeySchema,
  type: z.enum(CUSTOM_FIELD_TYPES, 'Choose a field type'),
});
export type CustomFieldCreateInput = z.input<typeof customFieldCreateSchema>;

export const customFieldUpdateSchema = z.object({
  label: plainText(60, 'Use at most 60 characters').min(1, 'Enter a label'),
});

// ---- Contacts ----------------------------------------------------------------

/** Values keyed by custom field id; checked against each field's type by the API. */
const attributesSchema = z
  .record(z.uuid(), z.union([z.string().max(500), z.number(), z.boolean(), z.null()]))
  .refine((v) => Object.keys(v).length <= CONTACT_LIMITS.customFields, 'Too many fields');

const idList = (max: number) =>
  z
    .array(z.uuid())
    .max(max)
    .transform((ids) => [...new Set(ids)]);

/** A bulk selection: 1–500 contacts. */
const bulkIds = z
  .array(z.uuid())
  .min(1, 'Select at least one contact')
  .max(CONTACT_LIMITS.bulkContacts)
  .transform((ids) => [...new Set(ids)]);

export const contactSubscriptionInputSchema = z.object({
  audienceId: z.uuid(),
  status: z.enum(['subscribed', 'pending']),
});

export const contactCreateSchema = z.object({
  email: emailSchema,
  firstName: optionalName,
  lastName: optionalName,
  attributes: attributesSchema.default({}),
  tagIds: idList(50).default([]),
  subscriptions: z.array(contactSubscriptionInputSchema).max(20).default([]),
  /** The team member confirms they have this person's permission to email them. */
  consentAttested: z.boolean().default(false),
});
export type ContactCreateInput = z.input<typeof contactCreateSchema>;

export const contactUpdateSchema = z.object({
  email: emailSchema.optional(),
  firstName: optionalName.optional(),
  lastName: optionalName.optional(),
  attributes: attributesSchema.optional(),
});
export type ContactUpdateInput = z.input<typeof contactUpdateSchema>;

export const subscriptionUpdateSchema = z.object({
  status: z.enum(['subscribed', 'pending', 'unsubscribed']),
  consentAttested: z.boolean().default(false),
});

export const contactTagsSchema = z.object({ tagIds: idList(50) });

export const suppressSchema = z.object({
  reason: plainText(200, 'Use at most 200 characters')
    .nullish()
    .transform((v) => (v ? v : null)),
});

export const bulkContactActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('add_tag'),
    contactIds: bulkIds,
    tagId: z.uuid(),
  }),
  z.object({
    action: z.literal('remove_tag'),
    contactIds: bulkIds,
    tagId: z.uuid(),
  }),
  z.object({
    action: z.literal('subscribe'),
    contactIds: bulkIds,
    audienceId: z.uuid(),
    consentAttested: z.literal(true, 'Confirm you have permission to email these contacts'),
  }),
  z.object({
    action: z.literal('unsubscribe'),
    contactIds: bulkIds,
    audienceId: z.uuid(),
  }),
  z.object({
    action: z.literal('remove_from_audience'),
    contactIds: bulkIds,
    audienceId: z.uuid(),
  }),
  z.object({ action: z.literal('suppress'), contactIds: bulkIds }),
  z.object({ action: z.literal('delete'), contactIds: bulkIds }),
]);
export type BulkContactAction = z.input<typeof bulkContactActionSchema>;

export const contactListQuerySchema = z.object({
  search: z
    .string()
    .trim()
    .max(100)
    .regex(NO_CONTROL_CHARACTERS, 'Use letters, numbers and punctuation only')
    .optional(),
  audienceId: z.uuid().optional(),
  tagId: z.uuid().optional(),
  /** Contacts in a saved segment, combined with the other filters. */
  segmentId: z.uuid().optional(),
  state: z.enum(SUBSCRIBER_STATES).optional(),
  cursor: z.string().max(300).optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(CONTACT_LIMITS.maxPageSize)
    .default(CONTACT_LIMITS.pageSize),
});
export type ContactListQuery = z.input<typeof contactListQuerySchema>;
