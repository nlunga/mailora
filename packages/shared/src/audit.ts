import { z } from 'zod';

/**
 * The organisation's audit log (slice A): what its members, and Mailora's
 * staff, did in it. Read by those with `audit:read` (owners and admins).
 */

export const AUDIT_LIMITS = {
  pageSize: 50,
  maxPageSize: 100,
  /** The widest date range one query may ask for. */
  maxRangeDays: 366,
} as const;

/** Groups of actions, by the prefix of their name. */
export const AUDIT_CATEGORIES = {
  contacts: ['contact.', 'contacts.', 'custom_field.', 'audience.', 'segment.'],
  campaigns: ['campaign.'],
  content: ['design.', 'section.', 'brand_kit.', 'image.', 'form.'],
  automations: ['automation.'],
  team: ['member.', 'invitation.', 'organisation.'],
  integrations: ['api_key.', 'webhook.'],
  deliverability: ['sending_domain.', 'deliverability.'],
  billing: ['billing.'],
  exports: ['export.', 'audit.', 'contacts.export', 'campaign.activity_export'],
  staff: ['admin.'],
} as const satisfies Record<string, readonly string[]>;

export type AuditCategory = keyof typeof AUDIT_CATEGORIES;

export const AUDIT_CATEGORY_LABELS: Record<AuditCategory, string> = {
  contacts: 'Contacts and audiences',
  campaigns: 'Campaigns',
  content: 'Designs, forms and images',
  automations: 'Automations',
  team: 'Team and organisation',
  integrations: 'Integrations',
  deliverability: 'Deliverability',
  billing: 'Billing',
  exports: 'Exports',
  staff: 'Mailora staff',
};

export function auditCategoryOf(action: string): AuditCategory | null {
  for (const [category, prefixes] of Object.entries(AUDIT_CATEGORIES)) {
    if (prefixes.some((p) => action.startsWith(p))) return category as AuditCategory;
  }
  return null;
}

const LABELS: Record<string, string> = {
  'api_key.created': 'API key created',
  'api_key.revoked': 'API key revoked',
  'audience.created': 'Audience created',
  'audience.deleted': 'Audience deleted',
  'automation.created': 'Automation created',
  'automation.deleted': 'Automation deleted',
  'automation.paused': 'Automation paused',
  'automation.published': 'Automation published',
  'automation.resumed': 'Automation resumed',
  'automation.webhook_secret_rotated': 'Automation webhook secret changed',
  'audit.export_requested': 'Audit log export asked for',
  'export.downloaded': 'Export downloaded',
  'billing.cancelled': 'Subscription cancelled',
  'billing.charge_unapplied': 'Payment received but not applied',
  'billing.checkout_failed': 'Checkout failed',
  'billing.checkout_started': 'Checkout started',
  'billing.downgrade_scheduled': 'Plan change scheduled',
  'billing.payment_failed': 'Payment failed',
  'billing.plan_changed': 'Plan changed',
  'billing.profile_updated': 'Billing details updated',
  'billing.resumed': 'Subscription resumed',
  'brand_kit.created': 'Brand kit created',
  'brand_kit.deleted': 'Brand kit deleted',
  'brand_kit.updated': 'Brand kit updated',
  'campaign.activity_exported': 'Campaign activity exported',
  'campaign.activity_export_requested': 'Campaign activity export asked for',
  'campaign.archived': 'Campaign archived',
  'campaign.cancelled': 'Campaign cancelled',
  'campaign.completed': 'Campaign finished sending',
  'campaign.created': 'Campaign created',
  'campaign.deleted': 'Campaign deleted',
  'campaign.duplicated': 'Campaign duplicated',
  'campaign.failed': 'Campaign not sent',
  'campaign.paused': 'Campaign paused',
  'campaign.queued': 'Campaign queued',
  'campaign.resumed': 'Campaign resumed',
  'campaign.rss_issue': 'RSS issue created',
  'campaign.ab_winner_chosen': 'A/B test winner chosen',
  'campaign.scheduled': 'Campaign scheduled',
  'campaign.sending': 'Campaign started sending',
  'campaign.test_sent': 'Test email sent',
  'campaign.unarchived': 'Campaign restored from the archive',
  'campaign.unscheduled': 'Campaign unscheduled',
  'campaign.updated': 'Campaign updated',
  'contact.bulk_deleted': 'Contacts deleted',
  'contact.deleted': 'Contact deleted',
  'contacts.exported': 'Contacts exported',
  'contacts.export_requested': 'Contacts export asked for',
  'contacts.import_cancelled': 'Import cancelled',
  'contacts.import_discarded': 'Import discarded',
  'contacts.import_started': 'Import started',
  'contacts.import_uploaded': 'Import file uploaded',
  'contacts.imported': 'Contacts imported',
  'custom_field.deleted': 'Custom field deleted',
  'design.deleted': 'Design deleted',
  'design.duplicated': 'Design duplicated',
  'design.renamed': 'Design renamed',
  'design.restored': 'Design version restored',
  'design.test_sent': 'Design test email sent',
  'design.version_deleted': 'Design version deleted',
  'design.version_named': 'Design version named',
  'form.created': 'Form created',
  'form.deleted': 'Form deleted',
  'form.updated': 'Form updated',
  'image.deleted': 'Image deleted',
  'image.updated': 'Image updated',
  'invitation.accepted': 'Invitation accepted',
  'invitation.created': 'Invitation sent',
  'invitation.resent': 'Invitation sent again',
  'invitation.revoked': 'Invitation revoked',
  'member.left': 'Member left',
  'member.removed': 'Member removed',
  'member.role_changed': 'Role changed',
  'organisation.created': 'Organisation created',
  'organisation.mfa_not_required': 'Two-factor sign-in no longer required',
  'organisation.mfa_required': 'Two-factor sign-in required',
  'organisation.renamed': 'Organisation renamed',
  'organisation.switched': 'Switched to this organisation',
  'section.created': 'Saved section created',
  'section.deleted': 'Saved section deleted',
  'section.renamed': 'Saved section renamed',
  'section.version_published': 'Saved section updated',
  'segment.created': 'Segment created',
  'segment.deleted': 'Segment deleted',
  'segment.updated': 'Segment updated',
  'deliverability.settings_updated': 'Deliverability settings changed',
  'sending_domain.created': 'Sending domain added',
  'sending_domain.deleted': 'Sending domain removed',
  'sending_domain.dkim_rotated': 'DKIM key rotated',
  'sending_domain.dkim_rotation_cancelled': 'DKIM key rotation cancelled',
  'sending_domain.dkim_rotation_started': 'DKIM key rotation started',
  'sending_domain.tracking_removed': 'Tracking domain removed',
  'sending_domain.tracking_set': 'Tracking domain set',
  'sending_domain.verification_lost': 'Sending domain no longer verified',
  'sending_domain.verified': 'Sending domain verified',
  'webhook.auto_disabled': 'Webhook turned off after failures',
  'admin.audit_viewed': 'Audit log viewed by Mailora staff',
  'admin.domain_released': 'Sending domain released by Mailora staff',
  'admin.organisation_reactivated': 'Organisation reactivated by Mailora staff',
  'admin.organisation_suspended': 'Organisation suspended by Mailora staff',
  'admin.organisation_viewed': 'Organisation viewed by Mailora staff',
  'admin.plan_assigned': 'Plan assigned by Mailora staff',
};

/** Words for an action; one Mailora does not know yet reads from its name. */
export function auditActionLabel(action: string): string {
  const known = LABELS[action];
  if (known) return known;
  const words = action.replace(/[._]+/g, ' ').trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : action;
}

/** A real calendar day: 2026-02-31 and year 0000 are refused, not rolled over. */
export function isRealIsoDay(d: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d < '0001-01-01') return false;
  const t = new Date(`${d}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d;
}

const isoDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-31.')
  .refine(isRealIsoDay, 'Use a real date.');

const auditFilterShape = {
  category: z.enum(Object.keys(AUDIT_CATEGORIES) as [AuditCategory, ...AuditCategory[]]).optional(),
  actorUserId: z.string().uuid().optional(),
  from: isoDay.optional(),
  to: isoDay.optional(),
};

type DatedFilters = { from?: string | undefined; to?: string | undefined };
const datesInOrder = (q: DatedFilters) => !q.from || !q.to || q.from <= q.to;
const datesNotTooFar = (q: DatedFilters) =>
  !q.from ||
  !q.to ||
  (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 < AUDIT_LIMITS.maxRangeDays;
const ORDER = { message: 'The start date must not be after the end date.', path: ['from'] };
const RANGE = { message: `Choose at most ${AUDIT_LIMITS.maxRangeDays} days.`, path: ['from'] };

export const auditQuerySchema = z
  .object({
    ...auditFilterShape,
    cursor: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(AUDIT_LIMITS.maxPageSize).optional(),
  })
  .refine(datesInOrder, ORDER)
  .refine(datesNotTooFar, RANGE);

/** The audit log's filters without paging, for an export (slice B). */
export const auditFiltersSchema = z
  .object(auditFilterShape)
  .strict()
  .refine(datesInOrder, ORDER)
  .refine(datesNotTooFar, RANGE);
export type AuditFilters = z.infer<typeof auditFiltersSchema>;

export type AuditQuery = z.infer<typeof auditQuerySchema>;

/**
 * Who did it:
 * - `member`: a current member (name and email shown);
 * - `former_member`: someone no longer in the organisation (their details are not shown, so
 *   later changes to their account do not reach it);
 * - `staff`: Mailora's staff (who, why and from where are not shown);
 * - `api_key`: an integration using one of the organisation's API keys;
 * - `outside`: no member, but from an address: an API key, a public form or an unsubscribe link;
 * - `system`: Mailora by itself (a campaign finishing, a webhook turned off).
 */
export type AuditActorKind =
  'member' | 'former_member' | 'staff' | 'api_key' | 'outside' | 'system';

export interface AuditEntry {
  id: number;
  action: string;
  label: string;
  category: AuditCategory | null;
  actorKind: AuditActorKind;
  /** Set only for a current member. */
  actor: { userId: string; name: string; email: string } | null;
  /** The key's name, for `api_key`. */
  apiKeyName: string | null;
  /** Done by Mailora's staff: who, why and from where are not shown. */
  byStaff: boolean;
  targetType: string | null;
  targetId: string | null;
  /** Details recorded with the action; empty for staff actions. */
  metadata: Record<string, unknown>;
  ipAddress: string | null;
  createdAt: string;
}

export interface AuditPage {
  items: AuditEntry[];
  nextCursor: string | null;
}
