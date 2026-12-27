/**
 * Public API v1, API keys, outbound webhooks and e-commerce events (ADR-0015).
 * Shared by the API (validation) and the web app (forms and labels).
 */
import { z } from 'zod';
import { httpsUrlSchema } from './forms.js';
import { NO_CONTROL_CHARACTERS, emailSchema } from './schemas/auth.js';
import { subscriptionUpdateSchema } from './schemas/contacts.js';

export const INTEGRATION_LIMITS = {
  apiKeys: 25,
  webhookEndpoints: 10,
  /** v1 requests a minute per key. */
  requestsPerMinute: 120,
  /** Requests a minute per IP address with a missing or wrong key. */
  badKeyRequestsPerMinute: 30,
  /** Request log and webhook delivery rows are kept this many days. */
  logRetentionDays: 30,
  /** Consecutive failed attempts that disable a webhook endpoint. */
  endpointFailuresToDisable: 50,
  /** Orders are attributed to a campaign clicked by a person within this many days. */
  attributionDays: 5,
  /** Only events this recent start automations: a history backfill emails nobody (AUD-242). */
  commerceTriggerHours: 24,
  commerceItems: 50,
  pageSize: 50,
  maxPageSize: 100,
} as const;

// ---- API keys -----------------------------------------------------------------

export const API_KEY_SCOPES = [
  'contacts:read',
  'contacts:write',
  'campaigns:read',
  'events:write',
  'transactional:send',
] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export const API_KEY_SCOPE_LABELS: Record<ApiKeyScope, string> = {
  'contacts:read': 'Read contacts, audiences, tags and fields',
  'contacts:write': 'Create, change and delete contacts',
  'campaigns:read': 'Read campaigns and their results',
  'events:write': 'Send orders and abandoned carts',
  'transactional:send': 'Send transactional emails',
};

/** `mlr_` + 8-character prefix + `_` + 32 characters, all base62. */
export const API_KEY_PATTERN = /^mlr_([A-Za-z0-9]{8})_[A-Za-z0-9]{32}$/;

const plainText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Use at most ${max} characters`)
    .regex(NO_CONTROL_CHARACTERS, 'Use letters, numbers and punctuation only');

export const apiKeyCreateSchema = z.object({
  name: plainText(60).min(1, 'Enter a name'),
  scopes: z
    .array(z.enum(API_KEY_SCOPES))
    .min(1, 'Choose at least one permission')
    .transform((s) => API_KEY_SCOPES.filter((x) => s.includes(x))),
  /** Optional expiry, 1 to 730 days from now. */
  expiresInDays: z.number().int().min(1).max(730).nullish().default(null),
});
export type ApiKeyCreateInput = z.input<typeof apiKeyCreateSchema>;

export interface ApiKeySummary {
  id: string;
  name: string;
  prefix: string;
  scopes: ApiKeyScope[];
  createdByName: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
}

/** Returned once, when a key is created. */
export interface ApiKeyCreated extends ApiKeySummary {
  key: string;
}

export interface ApiRequestLogEntry {
  id: number;
  keyName: string | null;
  keyPrefix: string | null;
  method: string;
  route: string;
  status: number;
  errorCode: string | null;
  durationMs: number;
  ipAddress: string | null;
  occurredAt: string;
}

// ---- Webhooks -------------------------------------------------------------------

export const WEBHOOK_EVENTS = [
  'contact.created',
  'contact.updated',
  'contact.deleted',
  'contact.subscribed',
  'contact.unsubscribed',
  'email.bounced',
  'email.complained',
  'form.submitted',
  'campaign.sent',
  'order.placed',
  'cart.abandoned',
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];
/** `ping` is sent only by "Send test". */
export type WebhookEventType = WebhookEvent | 'ping';

export const WEBHOOK_EVENT_LABELS: Record<WebhookEvent, string> = {
  'contact.created': 'A contact is created',
  'contact.updated': "A contact's details or tags change",
  'contact.deleted': 'A contact is deleted',
  'contact.subscribed': 'A contact subscribes to an audience',
  'contact.unsubscribed': 'A contact unsubscribes from an audience',
  'email.bounced': 'An email bounces',
  'email.complained': 'Someone marks an email as spam',
  'form.submitted': 'A form is submitted',
  'campaign.sent': 'A campaign finishes sending',
  'order.placed': 'An order is placed',
  'cart.abandoned': 'A cart is abandoned',
};

/** Retry delays in seconds after each failed attempt (7 attempts in all). */
export const WEBHOOK_RETRY_SECONDS = [60, 300, 1800, 7200, 21600, 86400] as const;

export const webhookEndpointInputSchema = z.object({
  url: httpsUrlSchema,
  description: plainText(200)
    .nullish()
    .transform((v) => (v ? v : null)),
  events: z
    .array(z.enum(WEBHOOK_EVENTS))
    .min(1, 'Choose at least one event')
    .transform((e) => WEBHOOK_EVENTS.filter((x) => e.includes(x))),
});
export type WebhookEndpointInput = z.input<typeof webhookEndpointInputSchema>;

export const WEBHOOK_ENDPOINT_STATUSES = ['active', 'disabled'] as const;
export type WebhookEndpointStatus = (typeof WEBHOOK_ENDPOINT_STATUSES)[number];

export const WEBHOOK_DELIVERY_STATUSES = ['pending', 'succeeded', 'failed'] as const;
export type WebhookDeliveryStatus = (typeof WEBHOOK_DELIVERY_STATUSES)[number];

export interface WebhookEndpointSummary {
  id: string;
  url: string;
  description: string | null;
  events: WebhookEvent[];
  status: WebhookEndpointStatus;
  disabledReason: string | null;
  consecutiveFailures: number;
  lastSuccessAt: string | null;
  createdAt: string;
  /** Deliveries in the last 24 hours. */
  /** At most 10,000 are counted; `capped` says there were more. */
  recent: { succeeded: number; failed: number; pending: number; capped: boolean };
}

/** Returned when an endpoint is created or its secret rotated: shown once. */
export interface WebhookEndpointSecret {
  endpoint: WebhookEndpointSummary;
  secret: string;
}

export interface WebhookDeliverySummary {
  id: number;
  eventId: string;
  eventType: WebhookEventType;
  status: WebhookDeliveryStatus;
  attempts: number;
  responseStatus: number | null;
  error: string | null;
  durationMs: number | null;
  createdAt: string;
  nextAttemptAt: string | null;
  deliveredAt: string | null;
}

export interface WebhookDeliveryDetail extends WebhookDeliverySummary {
  payload: unknown;
}

// ---- E-commerce events ------------------------------------------------------------

export const COMMERCE_EVENT_TYPES = ['order_placed', 'cart_abandoned'] as const;
export type CommerceEventType = (typeof COMMERCE_EVENT_TYPES)[number];

export const COMMERCE_EVENT_LABELS: Record<CommerceEventType, string> = {
  order_placed: 'Places an order',
  cart_abandoned: 'Abandons a cart',
};

/** Amounts are in the currency's minor units (cents), up to 1,000,000,000.00. */
const minorAmount = z.number().int().min(0).max(100_000_000_000);

export const commerceItemSchema = z.object({
  name: plainText(200).min(1, 'Enter a name'),
  sku: plainText(100)
    .nullish()
    .transform((v) => (v ? v : null)),
  quantity: z.number().int().min(1).max(100_000),
  unitPrice: minorAmount,
});

export const commerceEventSchema = z.object({
  type: z.enum(COMMERCE_EVENT_TYPES),
  email: emailSchema,
  /** The shop's own id for the order or cart: repeats are recognised. */
  externalId: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[\x21-\x7e]+$/, 'Use visible ASCII characters without spaces'),
  occurredAt: z.iso
    .datetime({ offset: true })
    .optional()
    .refine((v) => !v || Date.parse(v) <= Date.now() + 5 * 60_000, 'Cannot be in the future'),
  currency: z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .pipe(z.string().regex(/^[A-Z]{3}$/, 'Use a three-letter currency code (ISO 4217)')),
  total: minorAmount,
  items: z.array(commerceItemSchema).max(INTEGRATION_LIMITS.commerceItems).default([]),
  /** For carts: a link back to the cart in the shop. */
  url: httpsUrlSchema.nullish().default(null),
});
export type CommerceEventInput = z.input<typeof commerceEventSchema>;

export interface CommerceEventResult {
  matched: boolean;
  /** Present when matched: the event's id, the same for a repeat of the same externalId. */
  id?: string;
  duplicate?: boolean;
  /** Only for keys that may also read contacts: which campaign a person clicked is contact data (AUD-246). */
  attributedCampaignId?: string | null;
  /** Whether the event could start automations (it happened within the last 24 hours). */
  startsAutomations?: boolean;
}

/** Revenue per currency, in minor units. */
export type RevenueByCurrency = Record<string, number>;

export interface RevenueSummary {
  orders: number;
  revenue: RevenueByCurrency;
  attributedOrders: number;
  attributedRevenue: RevenueByCurrency;
}

/** Format minor units in a currency, e.g. 123456 ZAR → "ZAR 1,234.56". */
export function formatMinor(amount: number, currency: string, locale = 'en-GB'): string {
  let digits = 2;
  try {
    digits =
      new Intl.NumberFormat(locale, { style: 'currency', currency }).resolvedOptions()
        .maximumFractionDigits ?? 2;
  } catch {
    // Unknown currency code: two decimals.
  }
  const value = amount / 10 ** digits;
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(value);
  } catch {
    return `${currency} ${value.toFixed(digits)}`;
  }
}

/** Revenue per currency as one line, largest first: "R 1,234.00 · $56.00". */
export function formatRevenue(revenue: Record<string, number>, locale = 'en-GB'): string {
  const parts = Object.entries(revenue)
    .sort((a, b) => b[1] - a[1])
    .map(([currency, amount]) => formatMinor(amount, currency, locale));
  return parts.length > 0 ? parts.join(' · ') : '—';
}

// ---- The public contact shape (API v1 responses and webhook payloads) --------------

export interface ApiContact {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  /** Address state: active, bounced, suppressed. */
  emailStatus: string;
  /** Custom field values keyed by the field's key. */
  fields: Record<string, unknown>;
  tags: string[];
  subscriptions: Array<{ audienceId: string; audienceName: string; status: string }>;
  createdAt: string;
  updatedAt: string;
}

// ---- API v1 request schemas ---------------------------------------------------------

const optionalName = plainText(100)
  .nullish()
  .transform((v) => (v ? v : null));

/** Custom field values keyed by the field's key (as in merge tags). */
export const apiFieldsSchema = z
  .record(
    z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'Unknown field'),
    z.union([z.string().max(500), z.number(), z.boolean(), z.null()]),
  )
  .refine((v) => Object.keys(v).length <= 100, 'Too many fields');

const uuidSet = (max: number) =>
  z
    .array(z.uuid())
    .max(max)
    .transform((ids) => [...new Set(ids)]);

export const apiContactCreateSchema = z.object({
  email: emailSchema,
  firstName: optionalName.optional(),
  lastName: optionalName.optional(),
  fields: apiFieldsSchema.optional(),
  tagIds: uuidSet(50).default([]),
  subscriptions: z
    .array(z.object({ audienceId: z.uuid(), status: z.enum(['subscribed', 'pending']) }))
    .max(20)
    .default([]),
  /** The caller confirms it has this person's permission to email them. */
  consentAttested: z.boolean().default(false),
  /** Update the contact with this email if there is one, instead of answering 409. */
  upsert: z.boolean().default(false),
});
export type ApiContactCreateInput = z.input<typeof apiContactCreateSchema>;

export const apiContactUpdateSchema = z
  .object({
    email: emailSchema.optional(),
    firstName: optionalName.optional(),
    lastName: optionalName.optional(),
    fields: apiFieldsSchema.optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Nothing to change');

export const apiSubscriptionSchema = subscriptionUpdateSchema;

export const apiTagsChangeSchema = z
  .object({ add: uuidSet(50).default([]), remove: uuidSet(50).default([]) })
  .refine((v) => v.add.length + v.remove.length > 0, 'Name tags to add or remove')
  .refine((v) => !v.add.some((t) => v.remove.includes(t)), 'A tag cannot be added and removed');

export const apiListQuerySchema = z.object({
  cursor: z.string().max(300).optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(INTEGRATION_LIMITS.maxPageSize)
    .default(INTEGRATION_LIMITS.pageSize),
});

export const apiContactListQuerySchema = apiListQuerySchema.extend({
  email: emailSchema.optional(),
  /** Contacts changed at or after this time, oldest change first. */
  updatedSince: z.iso.datetime({ offset: true }).optional(),
});
