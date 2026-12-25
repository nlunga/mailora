/**
 * Contact and audience vocabulary shared by the API, database enums and web app.
 *
 * Subscriber state is per audience (`SUBSCRIPTION_STATUSES`) plus an
 * address-level deliverability state (`CONTACT_EMAIL_STATUSES`) that overrides
 * every audience: a bounced or suppressed address is never sent marketing.
 */
export const SUBSCRIPTION_STATUSES = ['subscribed', 'pending', 'unsubscribed'] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export const CONTACT_EMAIL_STATUSES = ['active', 'bounced', 'suppressed'] as const;
export type ContactEmailStatus = (typeof CONTACT_EMAIL_STATUSES)[number];

/** The five subscriber states the product shows (brief §8). */
export const SUBSCRIBER_STATES = [
  'subscribed',
  'pending',
  'unsubscribed',
  'bounced',
  'suppressed',
] as const;
export type SubscriberState = (typeof SUBSCRIBER_STATES)[number];

export const SUBSCRIBER_STATE_LABELS: Record<SubscriberState, string> = {
  subscribed: 'Subscribed',
  pending: 'Pending confirmation',
  unsubscribed: 'Unsubscribed',
  bounced: 'Bounced',
  suppressed: 'Suppressed',
};

/** Effective state of a contact in an audience: address problems win. */
export function effectiveState(
  emailStatus: ContactEmailStatus,
  subscription: SubscriptionStatus,
): SubscriberState {
  return emailStatus === 'active' ? subscription : emailStatus;
}

/** Whether marketing email may be sent to this contact in this audience. */
export function isSendable(emailStatus: ContactEmailStatus, subscription: SubscriptionStatus) {
  return emailStatus === 'active' && subscription === 'subscribed';
}

export const CONSENT_SOURCES = [
  'manual',
  'import',
  'form',
  'api',
  'unsubscribe_link',
  'system',
  'automation',
] as const;
export type ConsentSource = (typeof CONSENT_SOURCES)[number];

export const CONSENT_SOURCE_LABELS: Record<ConsentSource, string> = {
  manual: 'Added by a team member',
  import: 'Import',
  form: 'Sign-up form',
  api: 'API',
  unsubscribe_link: 'Unsubscribe link',
  system: 'System',
  automation: 'Automation',
};

export const CUSTOM_FIELD_TYPES = ['text', 'number', 'date', 'boolean'] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];

export const CONTACT_EVENT_KINDS = [
  'created',
  'updated',
  'subscribed',
  'pending',
  'unsubscribed',
  'removed_from_audience',
  'suppressed',
  'unsuppressed',
  'bounced',
  'tags_changed',
] as const;
export type ContactEventKind = (typeof CONTACT_EVENT_KINDS)[number];

/** Per-organisation limits that keep forms, filters and indexes bounded. */
export const CONTACT_LIMITS = {
  audiences: 100,
  tags: 500,
  customFields: 100,
  bulkContacts: 500,
  pageSize: 50,
  maxPageSize: 100,
} as const;
