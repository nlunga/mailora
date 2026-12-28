import type { RssSettings } from './rss.js';
import type { RevenueSummary } from './integrations.js';
import type { OrganisationRole, Permission } from './permissions.js';
import type { EmailDocument, EmailRow } from './email/document.js';
import type { BrandKit } from './email/brand.js';
import type { StoredDesignKind, TemplateCategory } from './email/designs.js';
import type { AbTestSettings, CampaignKind, CampaignStatus } from './campaigns.js';
import type { RecipientFailure, RecipientStatus } from './delivery.js';
import type { CampaignLinkStat, CampaignTimelinePoint } from './analytics.js';
import type {
  AutomationGraph,
  AutomationIssue,
  AutomationReentry,
  AutomationRunStatus,
  AutomationStatus,
  AutomationTrigger,
  NodeType,
} from './automations.js';
import type {
  DkimStatus,
  DmarcStatus,
  DomainCheckDetail,
  MailFromStatus,
  ProviderDomainStatus,
  SpfStatus,
  TrackingHostStatus,
} from './domains.js';
import type { SectionCategory } from './email/sections.js';
import type { EmailIssue } from './email/lint.js';
import type { MergeFields } from './email/merge-tags.js';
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
    /** Machine-readable facts about the error, e.g. a plan limit (PlanLimitDetails). */
    details?: Record<string, unknown>;
  };
}

export interface OrganisationSummary {
  id: string;
  name: string;
  slug: string;
  role: OrganisationRole;
  /** Members must use two-factor sign-in to open it (AUD-400). */
  requireMfa: boolean;
}

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  /** A new address waiting for its emailed link to be confirmed (slice 22a). */
  pendingEmail: string | null;
  /** Two-factor sign-in is on (slice 22b). */
  mfaEnabled: boolean;
}

/** Sign-in answer when the password was right and a code is still needed. */
export interface MfaRequiredResponse {
  status: 'mfa_required';
}

export interface MfaStatusResponse {
  enabled: boolean;
  recoveryCodesLeft: number;
}

export interface MfaSetupResponse {
  /** Base32, shown once for typing into the authenticator app. */
  secret: string;
  /** The otpauth:// address the QR code carries. */
  uri: string;
  /** That address as a QR code: an SVG document to show as an image (AUD-399). */
  qrSvg: string;
}

export interface RecoveryCodesResponse {
  recoveryCodes: string[];
}

export interface MeResponse {
  user: SessionUser;
  organisations: OrganisationSummary[];
  activeOrganisation: (OrganisationSummary & { permissions: Permission[] }) | null;
  /** Organisations the user belongs to that a platform administrator suspended (ADR-0017). */
  suspendedOrganisations?: { id: string; name: string }[];
}

export interface MemberSummary {
  userId: string;
  name: string;
  email: string;
  role: OrganisationRole;
  joinedAt: string;
  /**
   * Uses two-factor sign-in (AUD-400); null for callers who cannot update
   * the organisation.
   */
  mfaEnabled: boolean | null;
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
  /** Soft bounces since the last delivered email (ADR-0030). */
  softBounces: number;
  updatedAt: string;
  subscriptions: ContactSubscription[];
  /** The newest CONTACT_HISTORY_PAGE events. */
  events: ContactEventSummary[];
  /** Pass as `before` to GET /api/contacts/:id/events for older ones; null when none (AUD-055). */
  eventsNext: number | null;
}

/** GET /api/contacts/:id/events?before= : the next older page of a contact's history. */
export interface ContactEventPage {
  events: ContactEventSummary[];
  next: number | null;
}

export const CONTACT_HISTORY_PAGE = 100;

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

export interface EmailPreview {
  /** Responsive HTML; merge tags are tokens, filled with `fillMergeFields(html, merge, …)`. */
  html: string;
  text: string;
  issues: EmailIssue[];
  /** Gmail clips emails over EMAIL_LIMITS.clipBytes. */
  sizeBytes: number;
  merge: MergeFields;
}

export interface DesignSummary {
  id: string;
  kind: StoredDesignKind;
  name: string;
  /** Templates only. */
  category: TemplateCategory | null;
  description: string;
  /** Increases with every save; a save must name the revision it was made from. */
  revision: number;
  rowCount: number;
  updatedAt: string;
  /** Who saved last; null once that account is deleted. */
  updatedBy: { id: string; name: string } | null;
}

export interface DesignDetail extends DesignSummary {
  document: EmailDocument;
  createdAt: string;
  /** For a campaign's own email: the campaign, and whether it can still be edited. */
  campaign: {
    id: string;
    name: string;
    status: CampaignStatus;
    editable: boolean;
    /** Set when the email belongs to an automation's "Send email" step (ADR-0013). */
    automationId: string | null;
    kind: CampaignKind;
    /** A transactional email's data fields: merge tags {{data.<key>}} (ADR-0028). */
    dataFields: string[];
  } | null;
}

export interface DesignSaved {
  revision: number;
  updatedAt: string;
}

/** A snapshot in a design's history (content fetched separately). */
export interface DesignVersionSummary {
  id: string;
  /** `auto`: taken while editing; `named`: saved by someone; `restore`: taken before a restore. */
  kind: 'auto' | 'named' | 'restore';
  label: string | null;
  /** The design revision this snapshot holds. */
  revision: number;
  createdAt: string;
  createdBy: { id: string; name: string } | null;
}

export interface DesignVersionDetail extends DesignVersionSummary {
  document: EmailDocument;
}

/** A built-in template that ships with Mailora. */
export interface LibraryTemplate {
  key: string;
  name: string;
  category: TemplateCategory;
  description: string;
  document: EmailDocument;
}

export interface SavedSectionSummary {
  id: string;
  name: string;
  category: SectionCategory;
  /** The latest version; copies in designs name the version they came from. */
  version: number;
  updatedAt: string;
  updatedBy: { id: string; name: string } | null;
}

/** A section with its latest version's row (fetched when inserted, AUD-126). */
export interface SavedSection extends SavedSectionSummary {
  row: EmailRow;
}

export interface BrandKitSummary {
  id: string;
  name: string;
  isDefault: boolean;
  kit: BrandKit;
  updatedAt: string;
}

/** GET /api/brand-kits: kits stored in a shape this release cannot read are listed apart (AUD-131). */
export interface BrandKitList {
  brandKits: BrandKitSummary[];
  unreadable: Array<{ id: string; name: string }>;
}

export interface SegmentPreview {
  count: number;
  /** The newest matching contacts, up to SEGMENT_LIMITS.sampleSize. */
  sample: ContactSummary[];
}

export interface CampaignSummary {
  id: string;
  name: string;
  /** `transactional`: sent one at a time through the API (ADR-0028). */
  kind: CampaignKind;
  status: CampaignStatus;
  subject: string;
  audience: { id: string; name: string } | null;
  /** Frozen when the campaign is queued; null before. */
  recipientCount: number | null;
  scheduledAt: string | null;
  queuedAt: string | null;
  /** When delivery finished (status `completed`). */
  completedAt: string | null;
  archivedAt: string | null;
  updatedAt: string;
  updatedBy: { id: string; name: string } | null;
}

export interface CampaignDetail extends CampaignSummary {
  designId: string;
  fromName: string;
  fromEmail: string;
  replyTo: string;
  /** The email's preview text (stored in its document). */
  preheader: string;
  segment: { id: string; name: string } | null;
  excludeAudienceIds: string[];
  excludeSegmentIds: string[];
  /** Why a campaign was not sent (status `failed`). */
  failureReason: string | null;
  cancelledAt: string | null;
  createdAt: string;
  /** Delivery progress, from the moment the campaign is queued. */
  delivery: CampaignDelivery | null;
  trackOpens: boolean;
  trackClicks: boolean;
  /** An A/B test of subject lines and sender names (ADR-0027); null when not testing. */
  abTest: CampaignAbTestDetail | null;
  /** Transactional emails (ADR-0028): the values each request may fill in, as {{data.<key>}}. */
  dataFields: string[];
  /** Why it is paused: null when by a person; `plan_limit` and `suspended` resume by themselves. */
  pauseCause: string | null;
  /** RSS campaigns (ADR-0029): the feed, its schedule and the issues sent. */
  rss: CampaignRss | null;
  /** An issue of an RSS campaign: the campaign that made it. */
  rssParent: { id: string; name: string } | null;
}

export interface CampaignRss {
  settings: RssSettings;
  nextCheckAt: string | null;
  lastCheckedAt: string | null;
  lastError: string | null;
  /** The latest issues, newest first. */
  issues: CampaignSummary[];
  issueCount: number;
}

/** A transactional email's message, as the API reports it (ADR-0028). */
export interface TransactionalMessage {
  id: string;
  status: RecipientStatus;
  failure: RecipientFailure | null;
  /** Whether this request repeated an earlier one with the same idempotency key. */
  duplicate?: boolean;
  createdAt: string;
  sentAt: string | null;
  deliveredAt: string | null;
  bouncedAt: string | null;
  complainedAt: string | null;
  openedAt: string | null;
  clickedAt: string | null;
}

/** The A/B settings, with progress and results once the test has started. */
export interface CampaignAbTestDetail extends AbTestSettings {
  /** When the winner is chosen automatically (set when the campaign is queued). */
  decideAt: string | null;
  decidedAt: string | null;
  /** Index into the versions (0 is A: the campaign's own subject and sender name). */
  winner: number | null;
  /** Chosen by a person, rather than by the results. */
  winnerChosenByPerson: boolean;
  /** For each version, of the test sample only. Null until the campaign is queued. */
  results: AbVersionResult[] | null;
}

export interface AbVersionResult {
  /** The test sample's recipients given this version. */
  recipients: number;
  sent: number;
  /** Opens and clicks that looked like a person (not a privacy proxy or scanner). */
  opened: number;
  clicked: number;
}

/** Delivery progress (ADR-0010). Counts are of the frozen recipients. */
export interface CampaignDelivery {
  total: number;
  pending: number;
  /** Waiting for an A/B test's winner (ADR-0027). */
  held: number;
  sending: number;
  sent: number;
  failed: number;
  skipped: number;
  /** Reported by the email provider after sending, where it supports it. */
  delivered: number;
  bounced: number;
  complained: number;
  unsubscribed: number;
  startedAt: string | null;
  completedAt: string | null;
  pausedAt: string | null;
  /** Why delivery paused itself (provider refusing or unavailable); null when a person paused it. */
  pauseReason: string | null;
}

export interface CampaignRecipientEntry {
  id: number;
  /** Null when the contact was deleted after sending. */
  contact: { id: string; email: string; name: string } | null;
  status: RecipientStatus;
  failure: RecipientFailure | null;
  attempts: number;
  sentAt: string | null;
  deliveredAt: string | null;
  bouncedAt: string | null;
  bounceType: 'hard' | 'soft' | null;
  complainedAt: string | null;
  unsubscribedAt: string | null;
}

export interface CampaignRecipientPage {
  recipients: CampaignRecipientEntry[];
  /** Pass as `after` for the next page; null on the last page. */
  next: number | null;
}

/** What the public unsubscribe page shows for a link. */
export interface UnsubscribeInfo {
  organisationName: string;
  /** The audience the link unsubscribes from; null when it no longer exists. */
  audienceName: string | null;
  /** Already unsubscribed (or the contact no longer exists): nothing more will be sent. */
  unsubscribed: boolean;
}

/** Where a campaign issue is: a setting, or a place in the email. */
export type CampaignIssueField =
  | 'abTest'
  | 'fromName'
  | 'fromEmail'
  | 'replyTo'
  | 'subject'
  | 'audienceId'
  | 'segmentId'
  | 'excludeAudienceIds'
  | 'excludeSegmentIds'
  | 'content'
  /** The organisation's plan limits (ADR-0016). */
  | 'plan'
  /** An RSS campaign's feed and schedule (ADR-0029). */
  | 'rss';

export interface CampaignIssue extends EmailIssue {
  field: CampaignIssueField;
}

export interface CampaignCheck {
  /** No errors: the campaign can be scheduled or sent. */
  ready: boolean;
  issues: CampaignIssue[];
  /** Contacts it would go to now; null when the recipients are not set up. */
  recipients: number | null;
  /** Audience members (after the segment) left out: unsubscribed, pending, bounced, suppressed or excluded. */
  leftOut: number | null;
}

export interface CampaignTestSent {
  sent: number;
  /** Test emails the organisation can still send this hour. */
  remaining: number;
}

// ---- Sending domains and deliverability (slice 14, ADR-0011) -------------------

export interface DnsRecordInstruction {
  /** What the record is for. */
  purpose: 'dkim' | 'dkim_next' | 'spf' | 'dmarc' | 'mail_from_mx' | 'mail_from_spf' | 'tracking';
  type: 'TXT' | 'MX' | 'CNAME';
  /** Full name (for DNS hosts that want the bare host part, strip the domain). */
  name: string;
  value: string;
  /** MX only: the priority, which many DNS hosts ask for in a field of its own. */
  priority?: number;
  /** Whether the domain cannot send without it. */
  required: boolean;
  /** Already published correctly. */
  done: boolean;
}

export interface DomainIssue {
  severity: 'error' | 'warning' | 'info';
  code: string;
  message: string;
}

export interface SendingDomain {
  id: string;
  domain: string;
  /** Campaigns can send from this domain (and its subdomains). */
  ready: boolean;
  dkim: { status: DkimStatus; selector: string };
  /** A DKIM key rotation waiting for its record (ADR-0035); null when none. */
  dkimRotation: { selector: string; status: DkimStatus; requestedAt: string } | null;
  /**
   * The selector before the last rotation, for 30 days after it: its record
   * should stay published until `removableAfter`, then be removed.
   */
  previousDkim: {
    selector: string;
    recordName: string;
    rotatedAt: string;
    removableAfter: string;
  } | null;
  spf: { status: SpfStatus; detail: DomainCheckDetail | null; lookups: number | null };
  dmarc: { status: DmarcStatus; detail: DomainCheckDetail | null };
  provider: { status: ProviderDomainStatus; detail: DomainCheckDetail | null };
  /**
   * The custom MAIL FROM domain (SES only, ADR-0032): `status` is SES's answer
   * about the MX record, `spfPublished` Mailora's own lookup of the TXT record.
   */
  mailFrom: { domain: string; status: MailFromStatus; spfPublished: boolean } | null;
  /** The custom tracking domain (ADR-0037); null when none is set. */
  tracking: { host: string; status: TrackingHostStatus } | null;
  /** A check is waiting to run (the page refreshes until it has). */
  checking: boolean;
  lastCheckedAt: string | null;
  verifiedAt: string | null;
  createdAt: string;
  records: DnsRecordInstruction[];
  issues: DomainIssue[];
}

export interface DeliverabilityDay {
  /** YYYY-MM-DD (UTC). */
  day: string;
  sent: number;
  delivered: number;
  hardBounces: number;
  softBounces: number;
  complaints: number;
}

export interface DeliverabilityOverview {
  periodDays: number;
  /** Soft bounces in a row that mark an address bounced; null: never (ADR-0030). */
  softBounceLimit: number | null;
  domains: Array<
    Pick<SendingDomain, 'id' | 'domain' | 'ready' | 'dkim' | 'spf' | 'dmarc' | 'provider'>
  >;
  totals: {
    sent: number;
    delivered: number;
    hardBounces: number;
    softBounces: number;
    complaints: number;
    unsubscribes: number;
    failed: number;
    skipped: number;
  };
  /** Null below the minimum volume (not enough mail to judge). */
  bounceRate: number | null;
  complaintRate: number | null;
  days: DeliverabilityDay[];
  /** Why recipients were not sent in the period, by failure code. */
  failures: Array<{ failure: RecipientFailure; count: number }>;
  suppression: {
    suppressedAddresses: number;
    byReason: Array<{ reason: string; count: number }>;
    bouncedContacts: number;
    suppressedContacts: number;
  };
  /** Campaigns delivery paused by itself in the period (provider trouble). */
  automaticPauses: Array<{
    campaignId: string;
    name: string;
    pausedAt: string;
    reason: string;
    /** The email provider's trouble, or the sending domain no longer verified. */
    cause: 'provider' | 'sending_domain';
    stillPaused: boolean;
  }>;
  sending: {
    /** The platform's rate, shared by all organisations. */
    ratePerSecond: number;
    sentLast24Hours: number;
    dailyAverage: number;
  };
  warnings: DomainIssue[];
}

/** Counts of a campaign (or a period) in the shape every report shares (ADR-0012). */
export interface EngagementTotals {
  sent: number;
  /** Confirmed delivered by the provider (SES only), or null when it does not report it. */
  delivered: number | null;
  hardBounces: number;
  softBounces: number;
  complaints: number;
  unsubscribes: number;
  /** People who opened, of any kind (measured: includes privacy proxies and scanners). */
  opensUnique: number;
  /** People who opened, automated opens excluded (estimated). */
  opensHumanUnique: number;
  clicksUnique: number;
  /** Clickers whose click did not look like a security scanner (estimated). */
  clicksHumanUnique: number;
}

export interface EngagementRates {
  /** Of emails sent less bounces. Null when nothing was sent. */
  openRate: number | null;
  clickRate: number | null;
  /** Clickers among people who opened. */
  clickToOpenRate: number | null;
  bounceRate: number | null;
  complaintRate: number | null;
  unsubscribeRate: number | null;
}

export interface CampaignReport {
  campaignId: string;
  name: string;
  status: CampaignStatus;
  startedAt: string | null;
  completedAt: string | null;
  trackOpens: boolean;
  trackClicks: boolean;
  /** When the figures were computed (they refresh every few minutes). */
  refreshedAt: string;
  recipients: number;
  failed: number;
  skipped: number;
  totals: EngagementTotals & { opensTotal: number; clicksTotal: number };
  rates: EngagementRates;
  links: CampaignLinkStat[];
  /** Opens by device class and email client (people only; estimated). */
  devices: Record<string, number>;
  clients: Record<string, number>;
  /**
   * People who opened or clicked, by ISO country (ADR-0033). Empty unless the
   * server has a country database; shown with DB-IP's attribution.
   */
  countries: Record<string, number>;
  timeline: CampaignTimelinePoint[];
  /** Orders attributed to the campaign (ADR-0015): a person clicked it within 5 days before. */
  orders: number;
  /** Their revenue per currency, in minor units. */
  revenue: Record<string, number>;
}

export interface CampaignPerformanceRow {
  id: string;
  name: string;
  status: CampaignStatus;
  startedAt: string | null;
  audienceName: string | null;
  totals: EngagementTotals;
  rates: EngagementRates;
}

export interface AnalyticsDay {
  day: string;
  sent: number;
  humanOpens: number;
  humanClicks: number;
  bounces: number;
  complaints: number;
  unsubscribes: number;
  newSubscriptions: number;
  unsubscribedContacts: number;
}

export interface AnalyticsPeriod {
  from: string;
  to: string;
  sent: number;
  delivered: number;
  hardBounces: number;
  softBounces: number;
  complaints: number;
  unsubscribes: number;
  humanOpens: number;
  humanClicks: number;
  campaignsSent: number;
  newContacts: number;
  newSubscriptions: number;
  unsubscribedContacts: number;
  /** Of campaigns that started in the period (their engagement so far), not of the daily counts. */
  rates: EngagementRates;
}

export interface AnalyticsActivity {
  action: string;
  label: string;
  targetType: string | null;
  targetId: string | null;
  name: string | null;
  at: string;
}

/** Runs of automations in a period: entered, and finished in each way (slice A). */
export interface AutomationActivityPeriod {
  entered: number;
  completed: number;
  exited: number;
  failed: number;
}

export interface AutomationActivityRow {
  id: string;
  name: string;
  status: string;
  /** Contacts who entered it in the period. */
  entered: number;
  completed: number;
  /** Since it was published, across its live emails (people, estimated). */
  emailsSent: number;
  humanOpens: number;
  humanClicks: number;
}

export interface AutomationActivity {
  current: AutomationActivityPeriod;
  previous: AutomationActivityPeriod;
  /** Contacts in a run now (active or waiting), across all automations. */
  inProgress: number;
  /** The automations most contacts entered in the period (at most 5). */
  top: AutomationActivityRow[];
}

export interface AnalyticsOverview {
  current: AnalyticsPeriod;
  previous: AnalyticsPeriod;
  contacts: { total: number; activeSubscribers: number };
  days: AnalyticsDay[];
  campaigns: CampaignPerformanceRow[];
  activity: AnalyticsActivity[];
  automations: AutomationActivity;
  /** Orders sent through the API in the period and the one before (ADR-0015). */
  revenue: {
    current: RevenueSummary;
    previous: RevenueSummary;
  };
  /** The oldest figure shown was computed at this time (they refresh every few minutes). */
  refreshedAt: string | null;
}

export interface AudienceReportRow {
  id: string;
  name: string;
  subscribed: number;
  pending: number;
  unsubscribed: number;
  newSubscriptions: number;
  unsubscribesInPeriod: number;
  campaignsSent: number;
  /** Across campaigns sent to the audience in the period (estimated, people only). */
  openRate: number | null;
  clickRate: number | null;
}

/** Counts of contacts in an automation (ADR-0013). */
export interface AutomationCounts {
  entered: number;
  inProgress: number;
  completed: number;
  exited: number;
  failed: number;
}

export interface AutomationSummary {
  id: string;
  name: string;
  status: AutomationStatus;
  audience: { id: string; name: string } | null;
  trigger: AutomationTrigger;
  counts: AutomationCounts;
  activatedAt: string | null;
  updatedAt: string;
}

/** A "Send email" step's email: a campaign of kind `automation`. */
export interface AutomationEmail {
  campaignId: string;
  designId: string;
  name: string;
  subject: string;
  preheader: string;
  fromName: string;
  fromEmail: string;
  replyTo: string;
  trackOpens: boolean;
  trackClicks: boolean;
  /** `draft` until published; `sending` while live; `completed` once replaced. */
  status: CampaignStatus;
  sent: number;
  opensHumanUnique: number;
  clicksHumanUnique: number;
}

export interface AutomationDetail extends AutomationSummary {
  revision: number;
  reentry: AutomationReentry;
  /** The workflow being edited. */
  graph: AutomationGraph;
  /** True when the edited workflow differs from the one contacts follow. */
  unpublishedChanges: boolean;
  emails: AutomationEmail[];
  /** Problems found now; errors stop publishing. */
  issues: AutomationIssue[];
  /** Per step: contacts there now, and how many have done it. */
  steps: Record<string, { current: number; done: number }>;
  createdAt: string;
}

export interface AutomationRunEntry {
  id: number;
  contact: { id: string; email: string; name: string } | null;
  status: AutomationRunStatus;
  nodeId: string | null;
  wakeAt: string | null;
  enteredAt: string;
  finishedAt: string | null;
  /** Why the run left early or failed, in words. */
  reason: string | null;
  attempts: number;
}

export interface AutomationRunPage {
  runs: AutomationRunEntry[];
  next: number | null;
}

export interface AutomationRunStep {
  nodeId: string;
  nodeType: NodeType;
  outcome: 'done' | 'skipped' | 'failed' | 'retrying' | 'waiting';
  detail: string | null;
  at: string;
}
