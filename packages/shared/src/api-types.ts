import type { OrganisationRole, Permission } from './permissions.js';
import type {
  ConsentSource,
  ContactEmailStatus,
  ContactEventKind,
  CustomFieldType,
  SubscriberState,
  SubscriptionStatus,
} from './contacts.js';
import type { ImportStatus, ImportTarget } from './imports.js';
import type { SegmentDefinition, SegmentProblem } from './segments.js';

/** Response contracts shared by the API and the web client. */

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    fieldErrors?: Record<string, string[]>;
  };
}

export interface OrganisationSummary {
  id: string;
  name: string;
  slug: string;
  role: OrganisationRole;
}

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
}

export interface MeResponse {
  user: SessionUser;
  organisations: OrganisationSummary[];
  activeOrganisation: (OrganisationSummary & { permissions: Permission[] }) | null;
}

export interface MemberSummary {
  userId: string;
  name: string;
  email: string;
  role: OrganisationRole;
  joinedAt: string;
}

export interface InvitationSummary {
  id: string;
  email: string;
  role: OrganisationRole;
  invitedByName: string | null;
  createdAt: string;
  expiresAt: string;
  lastSentAt: string | null;
  expired: boolean;
}

export interface InvitationPreview {
  organisationName: string;
  email: string;
  role: OrganisationRole;
  inviterName: string | null;
  expiresAt: string;
  /** Whether an account with the invited email already exists (shown only to token holders). */
  accountExists: boolean;
}

// ---- Contacts and audiences --------------------------------------------------

/** A keyset-paginated list: pass `nextCursor` back as `cursor` for the next page. */
export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface AudienceSummary {
  id: string;
  name: string;
  description: string | null;
  doubleOptIn: boolean;
  createdAt: string;
  /** Members by effective state (an address problem outranks the subscription). */
  counts: Record<SubscriberState, number>;
}

export interface TagSummary {
  id: string;
  name: string;
  contactCount: number;
}

export interface CustomFieldSummary {
  id: string;
  key: string;
  label: string;
  type: CustomFieldType;
}

export interface ContactSummary {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  emailStatus: ContactEmailStatus;
  createdAt: string;
  tags: Array<{ id: string; name: string }>;
  /** Present when the list is filtered by audience: the contact's state in it. */
  audienceState?: SubscriberState;
}

export interface ContactSubscription {
  audienceId: string;
  audienceName: string;
  status: SubscriptionStatus;
  state: SubscriberState;
  source: ConsentSource;
  statusChangedAt: string;
  subscribedAt: string | null;
  unsubscribedAt: string | null;
}

export interface ContactEventSummary {
  id: number;
  kind: ContactEventKind;
  audienceName: string | null;
  source: ConsentSource;
  actorName: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface ContactDetail extends ContactSummary {
  attributes: Record<string, unknown>;
  emailStatusChangedAt: string | null;
  updatedAt: string;
  subscriptions: ContactSubscription[];
  events: ContactEventSummary[];
}

export interface ImportCounts {
  created: number;
  updated: number;
  unchanged: number;
  skipped: number;
  failed: number;
}

export interface ImportSummary {
  id: string;
  status: ImportStatus;
  fileName: string;
  totalRows: number;
  processedRows: number;
  counts: ImportCounts;
  createdByName: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface ImportOptions {
  columns: Array<ImportTarget | null>;
  audienceId: string | null;
  status: 'subscribed' | 'pending';
  tagIds: string[];
  updateExisting: boolean;
}

export interface ImportDetail extends ImportSummary {
  headers: string[];
  /** The first rows of the file, while the import waits for its mapping. Empty afterwards. */
  preview: string[][];
  /** Set once the import has been started. */
  options: ImportOptions | null;
  startedAt: string | null;
  /** Why a failed import stopped. */
  errorMessage: string | null;
  /** Whether a report of failed and skipped rows can still be downloaded. */
  errorReportAvailable: boolean;
}

export interface ImportLimits {
  maxBytes: number;
  maxRows: number;
  maxColumns: number;
}

export interface SegmentSummary {
  id: string;
  name: string;
  description: string | null;
  conditionCount: number;
  /** Conditions naming deleted audiences, tags or fields; such a segment cannot be used. */
  problemCount: number;
  /** Size when last counted (counts are not live). */
  lastCount: number | null;
  lastCountedAt: string | null;
  updatedAt: string;
}

export interface SegmentDetail extends SegmentSummary {
  definition: SegmentDefinition;
  problems: SegmentProblem[];
  createdAt: string;
}

export interface SegmentPreview {
  count: number;
  /** The newest matching contacts, up to SEGMENT_LIMITS.sampleSize. */
  sample: ContactSummary[];
}
