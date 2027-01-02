/**
 * Platform administration (ADR-0017): inputs and responses shared by the API
 * and the admin portal.
 */
import { z } from 'zod';
import { PLAN_KEYS, planLimitsSchema, type PlanKey, type PlanLimits } from './billing.js';

export const adminCodeSchema = z.object({
  code: z
    .string()
    .trim()
    .transform((v) => v.replace(/\s/g, ''))
    .pipe(z.string().regex(/^\d{6}$/, 'Enter the 6-digit code from your authenticator app.')),
});

const reason = z.string().trim().min(3, 'Give a short reason (it goes in the audit log).').max(500);

export const organisationStatusSchema = z.object({
  status: z.enum(['active', 'suspended']),
  reason,
});

export const assignPlanSchema = z.object({ planKey: z.enum(PLAN_KEYS), reason });

export const userLockSchema = z.object({ locked: z.boolean(), reason });

export const reasonSchema = z.object({ reason });

export const updatePlanSchema = z.object({
  name: z.string().trim().min(1).max(60),
  priceMinor: z.number().int().min(0).max(100_000_000),
  selfServe: z.boolean(),
  limits: planLimitsSchema,
  reason,
});
export type UpdatePlanInput = z.infer<typeof updatePlanSchema>;

/** A setting's new value (checked against that setting's own schema) and why. */
export const updateSettingSchema = z.object({ value: z.unknown(), reason });

/**
 * Suspending stops a live Paystack subscription renewing (the plan lasts to
 * the end of its period); `failed` means Paystack could not be reached, and
 * the administrator should try again or stop it in Paystack.
 */
export interface OrganisationStatusResult {
  billing: 'none' | 'renewal_stopped' | 'failed';
}

export interface AdminSessionState {
  /** The signed-in user holds the platform administrator role. */
  isAdmin: boolean;
  /** An admin session is open for this browser session. */
  active: boolean;
  expiresAt: string | null;
}

export interface PlatformStatus {
  maintenance: { enabled: boolean; message: string };
  announcement: { message: string; tone: 'info' | 'warning' } | null;
  signupsEnabled: boolean;
}

export interface AdminOverview {
  organisations: { active: number; suspended: number };
  users: { total: number; locked: number; newLast7Days: number };
  contactsEstimate: number;
  plans: Record<string, number>;
  pastDue: number;
  errorsLast24h: number;
}

export interface AdminOrganisationRow {
  id: string;
  name: string;
  slug: string;
  status: 'active' | 'suspended';
  createdAt: string;
  planKey: string;
  subscriptionStatus: string | null;
  members: number;
  emailsThisMonth: number;
}

export interface AdminOrganisationDetail {
  organisation: {
    id: string;
    name: string;
    slug: string;
    status: 'active' | 'suspended';
    createdAt: string;
  };
  members: {
    userId: string;
    name: string;
    email: string;
    role: string;
    joinedAt: string;
    emailVerified: boolean;
    locked: boolean;
  }[];
  subscription: {
    planKey: PlanKey;
    status: string;
    provider: string;
    currentPeriodEnd: string | null;
    graceUntil: string | null;
    pendingPlanKey: string | null;
  } | null;
  usage: {
    contacts: number;
    audiences: number;
    automations: number;
    campaigns: number;
    emailsThisMonth: number;
    apiRequestsThisMonth: number;
  };
  sendingLast30Days: { sent: number; bounced: number; complained: number };
  domains: {
    id: string;
    domain: string;
    dkimStatus: string;
    providerStatus: string;
    providerDetail: string | null;
    createdAt: string;
  }[];
  invoices: {
    number: string;
    planName: string;
    totalMinor: number;
    status: string;
    createdAt: string;
  }[];
}

export interface AdminUserRow {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  locked: boolean;
  createdAt: string;
  organisations: number;
  lastSeenAt: string | null;
  isAdmin: boolean;
  /** Two-factor sign-in is on (AUD-400). */
  mfaEnabled: boolean;
}

export interface AdminPlan {
  key: PlanKey;
  name: string;
  priceMinor: number;
  currency: string;
  selfServe: boolean;
  limits: PlanLimits;
  /** False after a price change, until the plan sync script runs. */
  hasProviderPlan: boolean;
  subscribers: number;
}

export interface AdminAuditEntry {
  id: number;
  organisationId: string | null;
  organisationName: string | null;
  actorEmail: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  metadata: Record<string, unknown>;
  ipAddress: string | null;
  isPlatformAction: boolean;
  createdAt: string;
}

export interface AdminErrorEntry {
  id: number;
  source: string;
  code: string;
  message: string | null;
  route: string | null;
  organisationId: string | null;
  occurredAt: string;
}

export interface AdminSending {
  hourly: { hour: string; sent: number }[];
  last24h: { sent: number; bounced: number; complained: number };
  sendingNow: {
    organisationId: string;
    organisationName: string;
    campaignId: string;
    status: string;
    pauseCause: string | null;
  }[];
}

export interface AdminSettings {
  maintenance: { enabled: boolean; message: string };
  announcement: { message: string; tone: 'info' | 'warning' };
  signups: { enabled: boolean };
}

/** How long a staging server may send real email, in minutes (ADR-0038). */
export const LIVE_EMAIL_MINUTES = [15, 60, 240, 1440] as const;
/** Typed in full to turn real email on. */
export const LIVE_EMAIL_PHRASE = 'SEND REAL EMAIL';

export const liveEmailOnSchema = adminCodeSchema.extend({
  minutes: z
    .number()
    .refine((v) => (LIVE_EMAIL_MINUTES as readonly number[]).includes(v), 'Choose how long.'),
  confirm: z.string().refine((v) => v === LIVE_EMAIL_PHRASE, `Type ${LIVE_EMAIL_PHRASE}.`),
  reason,
});

export interface LiveEmailWindow {
  openedAt: string;
  expiresAt: string;
  /** Set when an administrator turned it off before it expired. */
  closedAt: string | null;
  openedBy: string | null;
  reason: string;
  sent: number;
  failed: number;
  lastFailure: string | null;
}

export interface LiveEmailStatus {
  /** This is a staging server (`STAGING_LIVE_EMAIL=true`). */
  available: boolean;
  /** The SMTP server for real copies, or null when none is set up. */
  relay: string | null;
  active: boolean;
  /** The window that is open, or else the last one. */
  window: LiveEmailWindow | null;
}

export interface AdminPage<T> {
  data: T[];
  nextCursor: string | null;
}

/** Labels for audit actions taken in the portal. */
export const ADMIN_ACTION_LABELS: Record<string, string> = {
  'admin.signed_in': 'Opened the admin portal',
  'admin.signed_out': 'Left the admin portal',
  'admin.granted': 'Administrator role granted (CLI)',
  'admin.revoked': 'Administrator role revoked (CLI)',
  'admin.totp_reset': 'Authenticator reset (CLI)',
  'admin.organisation_viewed': 'Viewed an organisation',
  'admin.organisation_suspended': 'Suspended an organisation',
  'admin.organisation_reactivated': 'Reactivated an organisation',
  'admin.plan_assigned': 'Assigned a plan',
  'admin.user_locked': 'Locked a user',
  'admin.user_unlocked': 'Unlocked a user',
  'admin.user_signed_out': 'Signed a user out',
  'admin.plan_updated': 'Changed a plan',
  'admin.setting_changed': 'Changed a setting',
  'admin.domain_released': 'Released a sending domain',
  'admin.live_email_on': 'Turned real email on (staging)',
  'admin.live_email_off': 'Turned real email off (staging)',
};
