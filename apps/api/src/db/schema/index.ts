import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  customType,
  date,
  doublePrecision,
  foreignKey,
  index,
  inet,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type {
  AutomationGraph,
  ImageSource,
  ImageStoredType,
  AutomationReentry,
  AutomationRunStatus,
  AutomationStatus,
  AutomationTrigger,
  ApiKeyScope,
  BrandKit,
  CommerceEventType,
  CampaignLinkStat,
  CampaignTimelinePoint,
  DkimStatus,
  DmarcStatus,
  DomainCheckDetail,
  MailFromStatus,
  ProviderDomainStatus,
  SpfStatus,
  TrackingHostStatus,
  MergeFields,
  RecipientFailure,
  RecipientStatus,
  StoredDesignKind,
  EmailDocument,
  EmailRow,
  FormContent,
  FormField,
  FormKind,
  FormPopup,
  FormStatus,
  FormStyle,
  ImportOptions,
  SectionCategory,
  SegmentDefinition,
  TemplateCategory,
  WebhookDeliveryStatus,
  WebhookEndpointStatus,
  WebhookEvent,
  WebhookEventType,
  ExportKind,
  ExportStatus,
  AbTestSettings,
  AbVersionResult,
  RssSettings,
} from '@mailora/shared';
import {
  CAMPAIGN_STATUSES,
  CONSENT_SOURCES,
  CONTACT_EMAIL_STATUSES,
  CONTACT_EVENT_KINDS,
  CUSTOM_FIELD_TYPES,
  IMPORT_ROW_OUTCOMES,
  IMPORT_STATUSES,
  ORGANISATION_ROLES,
  SUBSCRIPTION_STATUSES,
} from '@mailora/shared';

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
};

export const organisationRole = pgEnum('organisation_role', ORGANISATION_ROLES);
export const organisationStatus = pgEnum('organisation_status', ['active', 'suspended']);
export const userTokenPurpose = pgEnum('user_token_purpose', [
  'email_verification',
  'password_reset',
  /** Confirms `users.pending_email` from the new inbox (slice 22a). */
  'email_change',
  /** Puts the previous address back, from the notice sent to it (AUD-387). */
  'email_change_undo',
]);

/** Global identities. Not tenant-owned: a user may belong to many organisations. */
export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Stored trimmed and lower-cased by the application. */
    email: text('email').notNull(),
    name: text('name').notNull(),
    passwordHash: text('password_hash').notNull(),
    emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
    /**
     * A requested new address, trimmed and lower-cased, until its link is confirmed
     * (slice 22a). Not unique: the address is checked again when it is confirmed.
     */
    pendingEmail: text('pending_email'),
    /** When a requested address stops being offered: 24 hours, like its link (slice 22a). */
    pendingEmailExpiresAt: timestamp('pending_email_expires_at', { withTimezone: true }),
    /**
     * When two-factor sign-in was turned on; null when off (slice 22b). Kept by
     * the database functions only: the app role may read it, never write it.
     */
    mfaEnabledAt: timestamp('mfa_enabled_at', { withTimezone: true }),
    /** Locked by a platform administrator: no sign-in, no sessions (ADR-0017). */
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [uniqueIndex('users_email_key').on(t.email)],
);

/** Tenants. Protected by row-level security (see the RLS migration). */
export const organisations = pgTable(
  'organisations',
  {
    id: uuid('id').primaryKey(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    status: organisationStatus('status').notNull().default('active'),
    /** Every member must use two-factor sign-in to open the organisation (AUD-400). */
    requireMfa: boolean('require_mfa').notNull().default(false),
    /**
     * Soft bounces in a row after which an address counts as bounced
     * (ADR-0030); null: never.
     */
    softBounceLimit: smallint('soft_bounce_limit').default(3),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('organisations_slug_key').on(t.slug),
    check(
      'organisations_soft_bounce_limit',
      sql`${t.softBounceLimit} is null or ${t.softBounceLimit} between 2 and 10`,
    ),
  ],
);

/** User ↔ organisation link carrying the member's role. Tenant-owned; RLS protected. */
export const memberships = pgTable(
  'memberships',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: organisationRole('role').notNull(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('memberships_organisation_user_key').on(t.organisationId, t.userId),
    index('memberships_user_idx').on(t.userId),
  ],
);

/**
 * Server-side sessions. The primary key is the SHA-256 of the cookie token, so a
 * database leak does not yield usable session cookies. User-owned, not tenant-owned.
 */
export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    activeOrganisationId: uuid('active_organisation_id').references(() => organisations.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    /** Idle expiry; slides forward with use, never past absoluteExpiresAt. */
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    /** Hard limit from sign-in; a stolen token cannot be kept alive forever. */
    absoluteExpiresAt: timestamp('absolute_expires_at', { withTimezone: true })
      .notNull()
      // Fallback only for rows inserted by an older app version during a rolling deploy.
      .default(sql`now() + interval '30 days'`),
    ipAddress: inet('ip_address'),
    userAgent: text('user_agent'),
  },
  (t) => [
    index('sessions_user_idx').on(t.userId),
    index('sessions_expires_idx').on(t.expiresAt),
    index('sessions_absolute_expires_idx').on(t.absoluteExpiresAt),
  ],
);

/** Append-only security and activity log. Org-scoped rows are RLS protected. */
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    organisationId: uuid('organisation_id').references(() => organisations.id, {
      onDelete: 'cascade',
    }),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    metadata: jsonb('metadata')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    ipAddress: inet('ip_address'),
    /** Reserved for platform-staff actions (super-admin portal, later phase). */
    isPlatformAction: boolean('is_platform_action').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('audit_logs_organisation_created_idx').on(t.organisationId, t.createdAt),
    index('audit_logs_actor_idx').on(t.actorUserId),
  ],
);

/**
 * Single-use tokens emailed to a user (verification, password reset). Only the
 * SHA-256 of the token is stored. User-owned, looked up by hash only; no RLS.
 */
export const userTokens = pgTable(
  'user_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    purpose: userTokenPurpose('purpose').notNull(),
    tokenHash: text('token_hash').notNull(),
    /** The address an `email_change` link confirms; it must still be the pending one. */
    address: text('address'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('user_tokens_token_hash_key').on(t.tokenHash),
    index('user_tokens_user_purpose_idx').on(t.userId, t.purpose),
    index('user_tokens_expires_idx').on(t.expiresAt),
  ],
);

/**
 * Invitations to join an organisation. Tenant-owned and RLS protected; the
 * invitee reaches one only through its emailed token (see
 * app_invitation_by_token_hash in migration 0005).
 */
export const invitations = pgTable(
  'invitations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    /** Stored trimmed and lower-cased. */
    email: text('email').notNull(),
    role: organisationRole('role').notNull(),
    invitedByUserId: uuid('invited_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    /** Set by the worker each time the email is sent; earlier links stop working. */
    tokenHash: text('token_hash'),
    lastSentAt: timestamp('last_sent_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    acceptedByUserId: uuid('accepted_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('invitations_token_hash_key').on(t.tokenHash),
    uniqueIndex('invitations_pending_email_key')
      .on(t.organisationId, t.email)
      .where(sql`accepted_at IS NULL AND revoked_at IS NULL`),
    index('invitations_organisation_created_idx').on(t.organisationId, t.createdAt),
  ],
);

// ---- Contacts and audiences (slice 6) ---------------------------------------
//
// Every child table references its parents through (organisation_id, id), so a
// row can never link records from two organisations even if a query is wrong.

export const contactEmailStatus = pgEnum('contact_email_status', CONTACT_EMAIL_STATUSES);
export const subscriptionStatus = pgEnum('subscription_status', SUBSCRIPTION_STATUSES);
export const consentSource = pgEnum('consent_source', CONSENT_SOURCES);
export const customFieldType = pgEnum('custom_field_type', CUSTOM_FIELD_TYPES);
export const contactEventKind = pgEnum('contact_event_kind', CONTACT_EVENT_KINDS);

export const audiences = pgTable(
  'audiences',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    /** New sign-ups through forms start as `pending` until confirmed (forms slice). */
    doubleOptIn: boolean('double_opt_in').notNull().default(true),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('audiences_org_id_key').on(t.organisationId, t.id),
    uniqueIndex('audiences_org_name_key').on(t.organisationId, sql`lower(${t.name})`),
  ],
);

export const contacts = pgTable(
  'contacts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    /** Stored trimmed and lower-cased; unique per organisation (duplicate detection). */
    email: text('email').notNull(),
    firstName: text('first_name'),
    lastName: text('last_name'),
    /** Custom field values keyed by custom_fields.id. */
    attributes: jsonb('attributes').$type<Record<string, unknown>>().notNull().default({}),
    /** Address-level deliverability state; overrides every audience subscription. */
    emailStatus: contactEmailStatus('email_status').notNull().default('active'),
    emailStatusChangedAt: timestamp('email_status_changed_at', { withTimezone: true }),
    /** Soft bounces since the last delivered email (ADR-0030). */
    softBounces: smallint('soft_bounces').notNull().default(0),
    /**
     * When the last counted soft-bounced message was sent: a message sent after
     * it that drew no report within 3 days counts as delivered (ADR-0031, AUD-530).
     */
    softBounceSentAt: timestamp('soft_bounce_sent_at', { withTimezone: true }),
    /**
     * Search keys (AUD-338), kept by PostgreSQL: lower() is not leakproof, so
     * an index on an expression is never used under FORCE RLS, but one on a
     * stored column is. Search is "starts with" (starts_with is leakproof).
     */
    emailDomain: text('email_domain').generatedAlwaysAs(sql`split_part(email, '@', 2)`),
    // Runs of white space become one space, as the search term's do (filters.ts).
    searchName: text('search_name').generatedAlwaysAs(
      sql`lower(btrim(regexp_replace(coalesce(first_name, '') || ' ' || coalesce(last_name, ''), '[[:space:]]+', ' ', 'g')))`,
    ),
    searchLastName: text('search_last_name').generatedAlwaysAs(
      sql`lower(btrim(regexp_replace(last_name, '[[:space:]]+', ' ', 'g')))`,
    ),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('contacts_org_id_key').on(t.organisationId, t.id),
    uniqueIndex('contacts_org_email_key').on(t.organisationId, t.email),
    index('contacts_org_created_idx').on(
      t.organisationId,
      t.createdAt.desc().nullsFirst(),
      t.id.desc().nullsFirst(),
    ),
    // API v1 `updatedSince` sync: oldest change first, keyset by (updated_at, id) (AUD-240).
    index('contacts_org_updated_idx').on(t.organisationId, t.updatedAt, t.id),
    // Capped in code at 100 (ADR-0030, AUD-526).
    check('contacts_soft_bounces_range', sql`${t.softBounces} between 0 and 100`),
    // Deliverability counts of bounced and suppressed addresses (slice 14).
    index('contacts_org_inactive_status_idx')
      .on(t.organisationId, t.emailStatus)
      .where(sql`${t.emailStatus} <> 'active'`),
    // No trigram indexes: LIKE operators are not leakproof, so PostgreSQL will
    // not use them as index conditions on a FORCE RLS table (AUD-047). Search
    // is by prefix instead: starts_with is leakproof and becomes a range on
    // these pattern indexes (AUD-338).
    index('contacts_org_email_prefix_idx').on(t.organisationId, t.email.op('text_pattern_ops')),
    index('contacts_org_domain_prefix_idx').on(
      t.organisationId,
      t.emailDomain.op('text_pattern_ops'),
    ),
    index('contacts_org_name_prefix_idx').on(t.organisationId, t.searchName.op('text_pattern_ops')),
    index('contacts_org_last_name_prefix_idx').on(
      t.organisationId,
      t.searchLastName.op('text_pattern_ops'),
    ),
  ],
);

/**
 * Audience counts (AUD-337, ADR-0021), by effective state: the subscription
 * status, or `bounced` / `suppressed` when the contact's address is. Triggers
 * on audience_memberships and contacts only append to
 * `audience_count_changes` (no counter rows are locked, so writers never wait
 * for or deadlock on each other); a job folds the changes into these totals
 * every minute. The audience list reads both. The app role may only read.
 */
const countStateCheck = (name: string, column: unknown) =>
  check(name, sql`${column} in ('subscribed', 'pending', 'unsubscribed', 'bounced', 'suppressed')`);

export const audienceCounts = pgTable(
  'audience_counts',
  {
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    audienceId: uuid('audience_id')
      .notNull()
      .references(() => audiences.id, { onDelete: 'cascade' }),
    state: text('state').notNull(),
    members: bigint('members', { mode: 'number' }).notNull().default(0),
  },
  (t) => [
    primaryKey({ name: 'audience_counts_pkey', columns: [t.audienceId, t.state] }),
    index('audience_counts_org_idx').on(t.organisationId),
    countStateCheck('audience_counts_state_check', t.state),
  ],
);

/**
 * Changes not yet folded into `audience_counts`. No foreign key on the
 * audience: a change for an audience being deleted must not fail the write
 * that made it (the fold drops changes of audiences that are gone).
 */
export const audienceCountChanges = pgTable(
  'audience_count_changes',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    audienceId: uuid('audience_id').notNull(),
    state: text('state').notNull(),
    delta: bigint('delta', { mode: 'number' }).notNull(),
  },
  (t) => [
    index('audience_count_changes_org_idx').on(t.organisationId),
    countStateCheck('audience_count_changes_state_check', t.state),
  ],
);

export const audienceMemberships = pgTable(
  'audience_memberships',
  {
    organisationId: uuid('organisation_id').notNull(),
    audienceId: uuid('audience_id').notNull(),
    contactId: uuid('contact_id').notNull(),
    status: subscriptionStatus('status').notNull(),
    /** Where the current status came from (consent source). */
    source: consentSource('source').notNull(),
    statusChangedAt: timestamp('status_changed_at', { withTimezone: true }).notNull().defaultNow(),
    subscribedAt: timestamp('subscribed_at', { withTimezone: true }),
    unsubscribedAt: timestamp('unsubscribed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'audience_memberships_pkey', columns: [t.audienceId, t.contactId] }),
    index('audience_memberships_contact_idx').on(t.organisationId, t.contactId),
    index('audience_memberships_audience_status_idx').on(t.organisationId, t.audienceId, t.status),
    // Audience growth on the dashboard (slice 15): subscriptions and unsubscribes by day.
    index('audience_memberships_org_subscribed_idx')
      .on(t.organisationId, t.subscribedAt)
      .where(sql`${t.subscribedAt} is not null`),
    index('audience_memberships_org_unsubscribed_idx')
      .on(t.organisationId, t.unsubscribedAt)
      .where(sql`${t.unsubscribedAt} is not null`),
    foreignKey({
      name: 'audience_memberships_audience_fk',
      columns: [t.organisationId, t.audienceId],
      foreignColumns: [audiences.organisationId, audiences.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'audience_memberships_contact_fk',
      columns: [t.organisationId, t.contactId],
      foreignColumns: [contacts.organisationId, contacts.id],
    }).onDelete('cascade'),
  ],
);

export const tags = pgTable(
  'tags',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('tags_org_id_key').on(t.organisationId, t.id),
    uniqueIndex('tags_org_name_key').on(t.organisationId, sql`lower(${t.name})`),
  ],
);

export const contactTags = pgTable(
  'contact_tags',
  {
    organisationId: uuid('organisation_id').notNull(),
    contactId: uuid('contact_id').notNull(),
    tagId: uuid('tag_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'contact_tags_pkey', columns: [t.contactId, t.tagId] }),
    index('contact_tags_tag_idx').on(t.organisationId, t.tagId),
    foreignKey({
      name: 'contact_tags_contact_fk',
      columns: [t.organisationId, t.contactId],
      foreignColumns: [contacts.organisationId, contacts.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'contact_tags_tag_fk',
      columns: [t.organisationId, t.tagId],
      foreignColumns: [tags.organisationId, tags.id],
    }).onDelete('cascade'),
  ],
);

export const customFields = pgTable(
  'custom_fields',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    /** Merge-tag key, e.g. `company` → {{ contact.company }}. Immutable. */
    key: text('key').notNull(),
    label: text('label').notNull(),
    type: customFieldType('type').notNull(),
    ...timestamps,
  },
  (t) => [uniqueIndex('custom_fields_org_key_key').on(t.organisationId, t.key)],
);

/**
 * Append-only contact history, including consent: who changed what, when,
 * from which source. The application role may insert and read only.
 */
export const contactEvents = pgTable(
  'contact_events',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    organisationId: uuid('organisation_id').notNull(),
    contactId: uuid('contact_id').notNull(),
    kind: contactEventKind('kind').notNull(),
    audienceId: uuid('audience_id').references(() => audiences.id, { onDelete: 'set null' }),
    source: consentSource('source').notNull(),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    ipAddress: inet('ip_address'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('contact_events_contact_idx').on(t.organisationId, t.contactId, t.id.desc().nullsFirst()),
    foreignKey({
      name: 'contact_events_contact_fk',
      columns: [t.organisationId, t.contactId],
      foreignColumns: [contacts.organisationId, contacts.id],
    }).onDelete('cascade'),
  ],
);

export const suppressionReason = pgEnum('suppression_reason', [
  'unsubscribed',
  'suppressed',
  'bounced',
]);

/**
 * Addresses that must never be emailed again by this organisation, kept after
 * the contact is deleted. Holds a SHA-256 of the normalised address, never the
 * address itself. Re-adding a listed address creates the contact suppressed.
 */
export const suppressedAddresses = pgTable(
  'suppressed_addresses',
  {
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    emailHash: text('email_hash').notNull(),
    reason: suppressionReason('reason').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'suppressed_addresses_pkey', columns: [t.organisationId, t.emailHash] }),
  ],
);

// ---- CSV imports (slice 7) -----------------------------------------------------

export const importStatus = pgEnum('import_status', IMPORT_STATUSES);
export const importRowOutcome = pgEnum('import_row_outcome', IMPORT_ROW_OUTCOMES);

/**
 * One CSV upload and its progress. The file itself is never stored: the upload
 * is parsed as it streams in and its rows land in contact_import_rows.
 */
export const contactImports = pgTable(
  'contact_imports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    status: importStatus('status').notNull().default('uploading'),
    fileName: text('file_name').notNull(),
    headers: jsonb('headers').$type<string[]>().notNull(),
    totalRows: integer('total_rows').notNull(),
    /** Column mapping and options, set when the import is started. */
    options: jsonb('options').$type<ImportOptions>(),
    processedRows: integer('processed_rows').notNull().default(0),
    createdCount: integer('created_count').notNull().default(0),
    updatedCount: integer('updated_count').notNull().default(0),
    unchangedCount: integer('unchanged_count').notNull().default(0),
    skippedCount: integer('skipped_count').notNull().default(0),
    failedCount: integer('failed_count').notNull().default(0),
    /** Job runs that have started; a run beyond the limit marks the import failed. */
    attempts: integer('attempts').notNull().default(0),
    errorMessage: text('error_message'),
    /** Last time a run made progress; stalled imports are failed by the hourly sweep. */
    lastActivityAt: timestamp('last_activity_at', { withTimezone: true }).notNull().defaultNow(),
    /** When the row data may be purged: 24 h after an unstarted upload, 7 days after the end. */
    rowsExpireAt: timestamp('rows_expire_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('contact_imports_org_id_key').on(t.organisationId, t.id),
    index('contact_imports_org_created_idx').on(
      t.organisationId,
      t.createdAt.desc().nullsFirst(),
      t.id.desc().nullsFirst(),
    ),
    index('contact_imports_rows_expire_idx')
      .on(t.rowsExpireAt)
      .where(sql`${t.rowsExpireAt} is not null`),
  ],
);

/**
 * Staged CSV rows. `values` holds the raw cells until the row is imported;
 * imported rows are emptied straight away, and failed or skipped rows are kept
 * for the error report until the import's rows expire.
 */
export const contactImportRows = pgTable(
  'contact_import_rows',
  {
    organisationId: uuid('organisation_id').notNull(),
    importId: uuid('import_id').notNull(),
    /** Line in the file where the row starts (the header is line 1); increases with each row. */
    rowNumber: integer('row_number').notNull(),
    values: jsonb('values').$type<string[]>().notNull(),
    outcome: importRowOutcome('outcome'),
    error: text('error'),
    /** SHA-256 of the normalised email of an imported row: finds later duplicates in the file. */
    emailHash: text('email_hash'),
  },
  (t) => [
    primaryKey({ name: 'contact_import_rows_pkey', columns: [t.importId, t.rowNumber] }),
    index('contact_import_rows_email_hash_idx')
      .on(t.importId, t.emailHash)
      .where(sql`${t.emailHash} is not null`),
    foreignKey({
      name: 'contact_import_rows_import_fk',
      columns: [t.organisationId, t.importId],
      foreignColumns: [contactImports.organisationId, contactImports.id],
    }).onDelete('cascade'),
  ],
);

/**
 * Saved contact filters (slice 8). The definition is evaluated as SQL every
 * time the segment is used; the last count is cached only for display.
 */
export const segments = pgTable(
  'segments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    definition: jsonb('definition').$type<SegmentDefinition>().notNull(),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    lastCount: integer('last_count'),
    lastCountedAt: timestamp('last_counted_at', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('segments_org_id_key').on(t.organisationId, t.id),
    uniqueIndex('segments_org_name_key').on(t.organisationId, sql`lower(${t.name})`),
    check('segments_name_length', sql`char_length(${t.name}) between 1 and 80`),
    check('segments_definition_object', sql`jsonb_typeof(${t.definition}) = 'object'`),
    check('segments_last_count_nonnegative', sql`${t.lastCount} is null or ${t.lastCount} >= 0`),
  ],
);

/**
 * Saved email designs (ADR-0007). `document` is validated by the shared
 * schema on every write; `revision` guards against lost updates.
 */
export const emailDesigns = pgTable(
  'email_designs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    /**
     * `design` (an email), `template` (a starting point for new emails) or
     * `campaign` (a campaign's own email, ADR-0009).
     */
    kind: text('kind').$type<StoredDesignKind>().notNull().default('design'),
    name: text('name').notNull(),
    /** Templates only (TEMPLATE_CATEGORIES). */
    category: text('category').$type<TemplateCategory>(),
    description: text('description').notNull().default(''),
    document: jsonb('document').$type<EmailDocument>().notNull(),
    revision: integer('revision').notNull().default(1),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    updatedByUserId: uuid('updated_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('email_designs_org_id_key').on(t.organisationId, t.id),
    index('email_designs_org_updated_idx').on(
      t.organisationId,
      t.kind,
      t.updatedAt.desc().nullsFirst(),
    ),
    check('email_designs_name_length', sql`char_length(${t.name}) between 1 and 80`),
    check('email_designs_kind', sql`${t.kind} in ('design', 'template', 'campaign')`),
    check(
      'email_designs_category',
      sql`${t.category} is null or (${t.kind} = 'template' and ${t.category} in ('newsletter', 'announcement', 'promotion', 'product_launch', 'welcome', 'event', 'ecommerce', 'abandoned_cart', 'transactional', 'seasonal'))`,
    ),
    check('email_designs_description_length', sql`char_length(${t.description}) <= 300`),
    check('email_designs_document_object', sql`jsonb_typeof(${t.document}) = 'object'`),
    check('email_designs_revision_positive', sql`${t.revision} >= 1`),
  ],
);

/**
 * Snapshots of a design (ADR-0008): taken automatically while editing (at
 * most one per 10 minutes), named by a user, or taken before a restore.
 * Immutable; old automatic snapshots are pruned.
 */
export const emailDesignVersions = pgTable(
  'email_design_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    designId: uuid('design_id').notNull(),
    kind: text('kind').$type<'auto' | 'named' | 'restore'>().notNull(),
    label: text('label'),
    revision: integer('revision').notNull(),
    document: jsonb('document').$type<EmailDocument>().notNull(),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'email_design_versions_design_fk',
      columns: [t.organisationId, t.designId],
      foreignColumns: [emailDesigns.organisationId, emailDesigns.id],
    }).onDelete('cascade'),
    index('email_design_versions_design_idx').on(
      t.organisationId,
      t.designId,
      t.createdAt.desc().nullsFirst(),
    ),
    check('email_design_versions_kind', sql`${t.kind} in ('auto', 'named', 'restore')`),
    check(
      'email_design_versions_label',
      sql`(${t.kind} = 'named') = (${t.label} is not null) and char_length(coalesce(${t.label}, 'x')) between 1 and 80`,
    ),
    check('email_design_versions_document_object', sql`jsonb_typeof(${t.document}) = 'object'`),
  ],
);

/** Saved sections (ADR-0008): one reusable row, with immutable versions. */
/**
 * The image library (slice 11b, ADR-0022). Files live in the configured store
 * (a disk volume or an S3-compatible bucket) under `storageKey`, a random,
 * unguessable path; the public address is the store's base URL + the key.
 */
export const images = pgTable(
  'images',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    storageKey: text('storage_key').notNull(),
    name: text('name').notNull(),
    alt: text('alt').notNull().default(''),
    contentType: text('content_type').$type<ImageStoredType>().notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    bytes: bigint('bytes', { mode: 'number' }).notNull(),
    /** Of the stored file: the same image uploaded again is not stored twice. */
    sha256: text('sha256').notNull(),
    source: text('source').$type<ImageSource>().notNull(),
    sourceUrl: text('source_url'),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('images_storage_key_key').on(t.storageKey),
    uniqueIndex('images_org_id_key').on(t.organisationId, t.id),
    uniqueIndex('images_org_sha256_key').on(t.organisationId, t.sha256),
    index('images_org_created_idx').on(
      t.organisationId,
      t.createdAt.desc().nullsFirst(),
      t.id.desc().nullsFirst(),
    ),
    check('images_name_length', sql`char_length(${t.name}) between 1 and 120`),
    check('images_alt_length', sql`char_length(${t.alt}) <= 300`),
    check('images_content_type', sql`${t.contentType} in ('image/jpeg', 'image/png', 'image/gif')`),
    check('images_source', sql`${t.source} in ('upload', 'import')`),
    check('images_dimensions', sql`${t.width} > 0 and ${t.height} > 0`),
    check('images_bytes', sql`${t.bytes} > 0`),
    check(
      'images_storage_key_shape',
      sql`${t.storageKey} ~ '^[a-z0-9]{2}/[A-Za-z0-9]{32}[.](jpg|png|gif)$'`,
    ),
  ],
);

/**
 * Stored files to delete (ADR-0022): filled by a trigger whenever an image row
 * goes, whatever deleted it (the library, an organisation's deletion), and
 * emptied by the worker. No organisation column: it outlives the organisation.
 */
export const storageDeletions = pgTable(
  'storage_deletions',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    storageKey: text('storage_key').notNull(),
    queuedAt: timestamp('queued_at', { withTimezone: true }).notNull().defaultNow(),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    lastError: text('last_error'),
  },
  // For the orphan sweep's "already queued" check (migration 0037).
  (t) => [index('storage_deletions_key_idx').on(t.storageKey)],
);

export const emailSections = pgTable(
  'email_sections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    category: text('category').$type<SectionCategory>().notNull(),
    /** The latest published version. */
    version: integer('version').notNull().default(1),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    updatedByUserId: uuid('updated_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('email_sections_org_id_key').on(t.organisationId, t.id),
    index('email_sections_org_name_idx').on(t.organisationId, t.name),
    check('email_sections_name_length', sql`char_length(${t.name}) between 1 and 60`),
    check('email_sections_version_positive', sql`${t.version} >= 1`),
    check(
      'email_sections_category',
      sql`${t.category} in ('header', 'footer', 'navigation', 'product', 'promotion', 'cta', 'testimonial', 'layout', 'other')`,
    ),
  ],
);

export const emailSectionVersions = pgTable(
  'email_section_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    sectionId: uuid('section_id').notNull(),
    version: integer('version').notNull(),
    row: jsonb('row').$type<EmailRow>().notNull(),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'email_section_versions_section_fk',
      columns: [t.organisationId, t.sectionId],
      foreignColumns: [emailSections.organisationId, emailSections.id],
    }).onDelete('cascade'),
    uniqueIndex('email_section_versions_section_version_key').on(t.sectionId, t.version),
    check('email_section_versions_row_object', sql`jsonb_typeof(${t.row}) = 'object'`),
  ],
);

/** Brand kits (ADR-0008). At most one default per organisation. */
export const brandKits = pgTable(
  'brand_kits',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    isDefault: boolean('is_default').notNull().default(false),
    kit: jsonb('kit').$type<BrandKit>().notNull(),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    updatedByUserId: uuid('updated_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
  },
  (t) => [
    index('brand_kits_org_idx').on(t.organisationId, t.name),
    uniqueIndex('brand_kits_one_default')
      .on(t.organisationId)
      .where(sql`${t.isDefault}`),
    check('brand_kits_name_length', sql`char_length(${t.name}) between 1 and 60`),
    check('brand_kits_kit_object', sql`jsonb_typeof(${t.kit}) = 'object'`),
  ],
);

// ---- Campaigns (slice 12, ADR-0009) ----------------------------------------------

export const campaignStatus = pgEnum('campaign_status', CAMPAIGN_STATUSES);

/**
 * A campaign: sender, subject, recipients and its own email (`design_id`, a
 * design of kind `campaign`). `audience_id` and `segment_id` also have
 * organisation-scoped foreign keys that clear only that column when the
 * audience or segment is deleted (`ON DELETE SET NULL (col)`, PostgreSQL 15+),
 * written by hand in migration 0013 because Drizzle cannot express them.
 * Exclusion lists are checked on use: a deleted one is reported as a problem.
 */
export const campaigns = pgTable(
  'campaigns',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    status: campaignStatus('status').notNull().default('draft'),
    designId: uuid('design_id').notNull(),
    fromName: text('from_name').notNull().default(''),
    fromEmail: text('from_email').notNull().default(''),
    replyTo: text('reply_to').notNull().default(''),
    subject: text('subject').notNull().default(''),
    audienceId: uuid('audience_id'),
    segmentId: uuid('segment_id'),
    excludeAudienceIds: uuid('exclude_audience_ids')
      .array()
      .notNull()
      .default(sql`'{}'`),
    excludeSegmentIds: uuid('exclude_segment_ids')
      .array()
      .notNull()
      .default(sql`'{}'`),
    scheduledAt: timestamp('scheduled_at', { withTimezone: true }),
    queuedAt: timestamp('queued_at', { withTimezone: true }),
    /** Delivery (ADR-0010): first send, end, and a pause with its reason. */
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    pausedAt: timestamp('paused_at', { withTimezone: true }),
    /** Set when delivery paused itself; null when a person paused it. */
    pauseReason: text('pause_reason'),
    /** Why delivery paused itself: `plan_limit` resumes by itself once there is room (ADR-0016). */
    pauseCause: text('pause_cause'),
    /** Last time the billing tick checked a plan-paused campaign for room. */
    planCheckedAt: timestamp('plan_checked_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    /** Frozen with the recipients when the campaign is queued. */
    recipientCount: integer('recipient_count'),
    /** The email exactly as queued: delivery renders this, never the editable copy. */
    sentDocument: jsonb('sent_document').$type<EmailDocument>(),
    failureReason: text('failure_reason'),
    /** Engagement tracking (ADR-0012): an open pixel, and links through Mailora. */
    trackOpens: boolean('track_opens').notNull().default(true),
    trackClicks: boolean('track_clicks').notNull().default(true),
    /** A/B test of subject lines and sender names (ADR-0027): versions after A, sample, metric, wait. */
    abTest: jsonb('ab_test').$type<AbTestSettings>(),
    /** When the winner is chosen automatically: the queue time plus the wait. */
    abDecideAt: timestamp('ab_decide_at', { withTimezone: true }),
    abDecidedAt: timestamp('ab_decided_at', { withTimezone: true }),
    /** The version sent to everyone else (0 is A). */
    abWinner: smallint('ab_winner'),
    abWinnerByPerson: boolean('ab_winner_by_person').notNull().default(false),
    /** The sample's results when the winner was chosen: what decided it. */
    abResults: jsonb('ab_results').$type<AbVersionResult[]>(),
    /**
     * Automations (ADR-0013): a "Send email" step's email is a campaign of kind
     * `automation`, hidden from campaign lists, that stays `sending` while the
     * automation can reach it. The foreign key to `automations` is written by
     * hand in migration 0019 (it clears only this column).
     */
    kind: text('kind')
      .$type<'regular' | 'automation' | 'transactional' | 'rss'>()
      .notNull()
      .default('regular'),
    /**
     * RSS campaigns (ADR-0029): the feed and schedule, when it is next checked,
     * and the posts already sent (ids, newest last). Each issue is a regular
     * campaign whose `rss_parent_id` names its RSS campaign; that foreign key
     * is written by hand in migration 0047 (it clears only this column).
     */
    rss: jsonb('rss').$type<RssSettings>(),
    rssParentId: uuid('rss_parent_id'),
    rssSince: timestamp('rss_since', { withTimezone: true }),
    rssNextCheckAt: timestamp('rss_next_check_at', { withTimezone: true }),
    rssLastCheckedAt: timestamp('rss_last_checked_at', { withTimezone: true }),
    rssLastError: text('rss_last_error'),
    rssSeen: text('rss_seen')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** Transactional emails (ADR-0028): the data each request may fill in, as {{data.<key>}}. */
    dataFields: text('data_fields')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    automationId: uuid('automation_id'),
    /** Set when a published change stopped using this email: it completes once its queue empties. */
    automationRetiredAt: timestamp('automation_retired_at', { withTimezone: true }),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    updatedByUserId: uuid('updated_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('campaigns_org_id_key').on(t.organisationId, t.id),
    uniqueIndex('campaigns_design_key').on(t.designId),
    index('campaigns_org_updated_idx').on(t.organisationId, t.updatedAt.desc().nullsFirst()),
    foreignKey({
      name: 'campaigns_design_fk',
      columns: [t.organisationId, t.designId],
      foreignColumns: [emailDesigns.organisationId, emailDesigns.id],
      // NO ACTION, not RESTRICT: checked at the end of the statement, so deleting
      // an organisation (which cascades to both tables) succeeds, while deleting
      // a campaign's email on its own is still refused (AUD-139).
    }).onDelete('no action'),
    check('campaigns_name_length', sql`char_length(${t.name}) between 1 and 120`),
    check('campaigns_kind', sql`${t.kind} in ('regular', 'automation', 'transactional', 'rss')`),
    check('campaigns_rss_seen', sql`cardinality(${t.rssSeen}) <= 500`),
    check(
      'campaigns_rss_error',
      sql`${t.rssLastError} is null or char_length(${t.rssLastError}) <= 500`,
    ),
    index('campaigns_rss_due_idx')
      .on(t.rssNextCheckAt)
      .where(sql`${t.kind} = 'rss' and ${t.status} = 'sending'`),
    index('campaigns_org_rss_parent_idx')
      .on(t.organisationId, t.rssParentId)
      .where(sql`${t.rssParentId} is not null`),
    check('campaigns_data_fields', sql`cardinality(${t.dataFields}) <= 20`),
    index('campaigns_org_automation_idx')
      .on(t.organisationId, t.automationId)
      .where(sql`${t.automationId} is not null`),
    check(
      'campaigns_exclusions',
      sql`cardinality(${t.excludeAudienceIds}) <= 5 and cardinality(${t.excludeSegmentIds}) <= 5`,
    ),
    check(
      'campaigns_schedule',
      sql`${t.status} not in ('scheduled', 'queued') or ${t.scheduledAt} is not null`,
    ),
    check('campaigns_ab_winner', sql`${t.abWinner} is null or ${t.abWinner} between 0 and 2`),
    check(
      'campaigns_recipient_count_nonnegative',
      sql`${t.recipientCount} is null or ${t.recipientCount} >= 0`,
    ),
  ],
);

/**
 * The recipients frozen when a campaign is queued (ADR-0009), with their
 * delivery state (ADR-0010). Addresses are read from `contacts` when each is
 * sent, so a contact deleted before its turn is never emailed. The row stays
 * when the contact is deleted later (`contact_id` is cleared by a hand-written
 * `ON DELETE SET NULL (contact_id)` foreign key in migration 0015, which
 * Drizzle cannot express), so the campaign's results stay complete (AUD-145).
 */
export const campaignRecipients = pgTable(
  'campaign_recipients',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    organisationId: uuid('organisation_id').notNull(),
    campaignId: uuid('campaign_id').notNull(),
    contactId: uuid('contact_id'),
    /** The automation run that queued this email (ADR-0013); null for campaigns. No foreign key: runs may be deleted, the send record stays. */
    runId: bigint('run_id', { mode: 'number' }),
    /** The automation step that queued it: survives revising the step's email (AUD-207). */
    nodeId: text('node_id'),
    status: text('status').$type<RecipientStatus>().notNull().default('pending'),
    /** The A/B version this recipient gets (ADR-0027); null outside A/B tests and while held. */
    variant: smallint('variant'),
    /** In the A/B test's sample: its engagement decides the winner. */
    abSample: boolean('ab_sample').notNull().default(false),
    /**
     * A transactional email's message (ADR-0028): one row per request, so the
     * same contact can have many. Its data is cleared once it is sent.
     */
    transactional: boolean('transactional').notNull().default(false),
    data: jsonb('data').$type<Record<string, string | number | boolean | null>>(),
    idempotencyKey: text('idempotency_key'),
    failure: text('failure').$type<RecipientFailure>(),
    attempts: smallint('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    /** The provider's id for the message: how bounce and complaint events find the recipient. */
    providerMessageId: text('provider_message_id'),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    bouncedAt: timestamp('bounced_at', { withTimezone: true }),
    bounceType: text('bounce_type').$type<'hard' | 'soft'>(),
    complainedAt: timestamp('complained_at', { withTimezone: true }),
    unsubscribedAt: timestamp('unsubscribed_at', { withTimezone: true }),
    /**
     * Engagement (ADR-0012): first open and click of any kind, the first
     * that looked like a person (not a privacy proxy or security scanner),
     * and capped counts of each.
     */
    openedAt: timestamp('opened_at', { withTimezone: true }),
    humanOpenedAt: timestamp('human_opened_at', { withTimezone: true }),
    openCount: smallint('open_count').notNull().default(0),
    clickedAt: timestamp('clicked_at', { withTimezone: true }),
    humanClickedAt: timestamp('human_clicked_at', { withTimezone: true }),
    clickCount: smallint('click_count').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // One row per contact for a campaign; an automation's email has one row per
    // run instead, so a contact entering again receives it again (ADR-0013).
    uniqueIndex('campaign_recipients_campaign_contact_key')
      .on(t.campaignId, t.contactId)
      .where(sql`${t.runId} is null and not ${t.transactional}`),
    uniqueIndex('campaign_recipients_idempotency_key')
      .on(t.campaignId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null`),
    uniqueIndex('campaign_recipients_campaign_run_key')
      .on(t.campaignId, t.runId)
      .where(sql`${t.runId} is not null`),
    // Claiming the next batch, the log by status and the progress counts.
    index('campaign_recipients_campaign_status_idx').on(t.campaignId, t.status, t.id),
    index('campaign_recipients_contact_idx').on(t.organisationId, t.contactId),
    // Not unique: a provider repeating an id must not make recording a
    // batch's outcomes fail (events then match the first row).
    index('campaign_recipients_message_idx')
      .on(t.providerMessageId)
      .where(sql`${t.providerMessageId} is not null`),
    // Deliverability trends (slice 14): sends by day, and the rarer events by their own day.
    index('campaign_recipients_org_sent_idx')
      .on(t.organisationId, t.sentAt)
      .where(sql`${t.sentAt} is not null`),
    // Platform-wide sending health (ADR-0017): recent sends of every organisation.
    index('campaign_recipients_sent_at_idx')
      .on(t.sentAt)
      .where(sql`${t.sentAt} is not null`),
    index('campaign_recipients_org_bounced_idx')
      .on(t.organisationId, t.bouncedAt)
      .where(sql`${t.bouncedAt} is not null`),
    index('campaign_recipients_org_complained_idx')
      .on(t.organisationId, t.complainedAt)
      .where(sql`${t.complainedAt} is not null`),
    index('campaign_recipients_org_unsubscribed_idx')
      .on(t.organisationId, t.unsubscribedAt)
      .where(sql`${t.unsubscribedAt} is not null`),
    // Daily deliveries for the analytics rollup (slice 15 review).
    index('campaign_recipients_org_delivered_idx')
      .on(t.organisationId, t.deliveredAt)
      .where(sql`${t.deliveredAt} is not null`),
    // Daily engagement (slice 15): people opening or clicking, by the day they first did.
    index('campaign_recipients_org_human_opened_idx')
      .on(t.organisationId, t.humanOpenedAt)
      .where(sql`${t.humanOpenedAt} is not null`),
    index('campaign_recipients_org_human_clicked_idx')
      .on(t.organisationId, t.humanClickedAt)
      .where(sql`${t.humanClickedAt} is not null`),
    foreignKey({
      name: 'campaign_recipients_campaign_fk',
      columns: [t.organisationId, t.campaignId],
      foreignColumns: [campaigns.organisationId, campaigns.id],
    }).onDelete('cascade'),
    check(
      'campaign_recipients_status',
      sql`${t.status} in ('pending', 'held', 'sending', 'sent', 'failed', 'skipped')`,
    ),
    check('campaign_recipients_variant', sql`${t.variant} is null or ${t.variant} between 0 and 2`),
    check(
      'campaign_recipients_data_size',
      sql`${t.data} is null or octet_length(${t.data}::text) <= 65536`,
    ),
    check(
      'campaign_recipients_failure',
      sql`${t.failure} is null or ${t.failure} in ('rejected', 'refused_by_provider', 'gave_up', 'unknown_outcome', 'unsubscribed', 'not_active', 'suppressed', 'contact_deleted')`,
    ),
    check(
      'campaign_recipients_bounce_type',
      sql`${t.bounceType} is null or ${t.bounceType} in ('hard', 'soft')`,
    ),
    check('campaign_recipients_attempts', sql`${t.attempts} between 0 and 10`),
    check(
      'campaign_recipients_engagement_counts',
      sql`${t.openCount} between 0 and 50 and ${t.clickCount} between 0 and 100`,
    ),
  ],
);

/**
 * A queued campaign's email rendered once (ADR-0010): HTML and text with
 * opaque merge tokens, filled in for each recipient as it is sent. Deleted
 * when delivery ends; `campaigns.sent_document` keeps the design.
 */
export const campaignContents = pgTable(
  'campaign_contents',
  {
    organisationId: uuid('organisation_id').notNull(),
    campaignId: uuid('campaign_id').primaryKey(),
    html: text('html').notNull(),
    text: text('text').notNull(),
    merge: jsonb('merge').$type<MergeFields>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'campaign_contents_campaign_fk',
      columns: [t.organisationId, t.campaignId],
      foreignColumns: [campaigns.organisationId, campaigns.id],
    }).onDelete('cascade'),
  ],
);

/**
 * Test emails (ADR-0009): rendered once in the API, personalised and sent by
 * the worker to members of the organisation (by user id; no addresses are
 * stored). The rendered content is cleared once sent. Each belongs to a
 * campaign, or to a saved design or template tested from the builder.
 */
export const campaignTestSends = pgTable(
  'campaign_test_sends',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id').notNull(),
    campaignId: uuid('campaign_id'),
    designId: uuid('design_id'),
    requestedByUserId: uuid('requested_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    userIds: uuid('user_ids').array().notNull(),
    subject: text('subject').notNull(),
    html: text('html'),
    text: text('text'),
    merge: jsonb('merge').$type<MergeFields>(),
    status: text('status')
      .$type<'queued' | 'sending' | 'sent' | 'failed'>()
      .notNull()
      .default('queued'),
    sentCount: integer('sent_count').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
  },
  (t) => [
    index('campaign_test_sends_org_created_idx').on(
      t.organisationId,
      t.createdAt.desc().nullsFirst(),
    ),
    foreignKey({
      name: 'campaign_test_sends_campaign_fk',
      columns: [t.organisationId, t.campaignId],
      foreignColumns: [campaigns.organisationId, campaigns.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'campaign_test_sends_design_fk',
      columns: [t.organisationId, t.designId],
      foreignColumns: [emailDesigns.organisationId, emailDesigns.id],
    }).onDelete('cascade'),
    check('campaign_test_sends_owner', sql`num_nonnulls(${t.campaignId}, ${t.designId}) = 1`),
    check(
      'campaign_test_sends_status',
      sql`${t.status} in ('queued', 'sending', 'sent', 'failed')`,
    ),
    check('campaign_test_sends_recipients', sql`cardinality(${t.userIds}) between 1 and 5`),
  ],
);

/**
 * How many test emails an organisation asked for, for the hourly limit
 * (AUD-614). Kept apart from the test sends, which are deleted with their
 * campaign or design: deleting one must not give its tests back. The app role
 * can only read and add rows; the hourly cleanup deletes them after a day.
 */
export const testSendUsage = pgTable(
  'test_send_usage',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    recipients: integer('recipients').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('test_send_usage_org_created_idx').on(t.organisationId, t.createdAt),
    index('test_send_usage_created_idx').on(t.createdAt),
    check('test_send_usage_recipients', sql`${t.recipients} between 1 and 5`),
  ],
);

// ---- Sending domains (slice 14, ADR-0011) ----------------------------------------

/**
 * A domain an organisation sends from. Its DKIM key pair is generated by
 * Mailora: the public key is published by the customer in DNS, the private
 * key is stored encrypted (AES-256-GCM under `DATA_ENCRYPTION_KEY`, bound to
 * this row) and used to sign messages or registered with the provider.
 */
export const sendingDomains = pgTable(
  'sending_domains',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    domain: text('domain').notNull(),
    dkimSelector: text('dkim_selector').notNull(),
    /** Base64 SubjectPublicKeyInfo (the `p=` value of the DKIM record). */
    dkimPublicKey: text('dkim_public_key').notNull(),
    dkimPrivateKeyEnc: text('dkim_private_key_enc').notNull(),
    dkimStatus: text('dkim_status').$type<DkimStatus>().notNull().default('unchecked'),
    /**
     * A key rotation in progress (ADR-0035): the next key pair, published by
     * the customer beside the current one and switched to once its record is
     * found. All four set, or none.
     */
    dkimNextSelector: text('dkim_next_selector'),
    dkimNextPublicKey: text('dkim_next_public_key'),
    /** Sealed like the current key, with the same row context. */
    dkimNextPrivateKeyEnc: text('dkim_next_private_key_enc'),
    dkimNextStatus: text('dkim_next_status').$type<DkimStatus>(),
    dkimRotationRequestedAt: timestamp('dkim_rotation_requested_at', { withTimezone: true }),
    /** The selector before the last rotation: its record can be removed a week after. */
    dkimPreviousSelector: text('dkim_previous_selector'),
    dkimRotatedAt: timestamp('dkim_rotated_at', { withTimezone: true }),
    spfStatus: text('spf_status').$type<SpfStatus>().notNull().default('unchecked'),
    spfDetail: text('spf_detail').$type<DomainCheckDetail>(),
    spfLookups: smallint('spf_lookups'),
    dmarcStatus: text('dmarc_status').$type<DmarcStatus>().notNull().default('unchecked'),
    dmarcDetail: text('dmarc_detail').$type<DomainCheckDetail>(),
    providerStatus: text('provider_status')
      .$type<ProviderDomainStatus>()
      .notNull()
      .default('pending'),
    providerDetail: text('provider_detail').$type<DomainCheckDetail>(),
    /**
     * The custom MAIL FROM domain the provider was given (ADR-0032), the MX
     * host its records point at, and the provider's status. Null with a relay.
     */
    mailFromDomain: text('mail_from_domain'),
    mailFromMx: text('mail_from_mx'),
    mailFromStatus: text('mail_from_status').$type<MailFromStatus>(),
    /** Mailora's own lookup of the MAIL FROM SPF record; null until looked up. */
    mailFromSpfFound: boolean('mail_from_spf_found'),
    /** A custom tracking domain, `<label>.<domain>` (ADR-0037). All three set, or none. */
    trackingHost: text('tracking_host'),
    trackingStatus: text('tracking_status').$type<TrackingHostStatus>(),
    trackingRequestedAt: timestamp('tracking_requested_at', { withTimezone: true }),
    /** First time it became ready to send from. */
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
    checkRequestedAt: timestamp('check_requested_at', { withTimezone: true }),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('sending_domains_org_id_key').on(t.organisationId, t.id),
    uniqueIndex('sending_domains_org_domain_key').on(t.organisationId, t.domain),
    index('sending_domains_domain_idx').on(t.domain),
    check('sending_domains_domain_format', sql`${t.domain} ~ '^[a-z0-9.-]{3,253}$'`),
    check('sending_domains_selector_format', sql`${t.dkimSelector} ~ '^[a-z0-9-]{1,63}$'`),
    check(
      'sending_domains_dkim_next',
      sql`(${t.dkimNextSelector} is null) = (${t.dkimNextPublicKey} is null)
        and (${t.dkimNextSelector} is null) = (${t.dkimNextPrivateKeyEnc} is null)
        and (${t.dkimNextSelector} is null) = (${t.dkimNextStatus} is null)
        and (${t.dkimNextSelector} is null) = (${t.dkimRotationRequestedAt} is null)
        and (${t.dkimNextSelector} is null or (${t.dkimNextSelector} ~ '^[a-z0-9-]{1,63}$'
          and ${t.dkimNextSelector} <> ${t.dkimSelector}))
        and (${t.dkimNextStatus} is null
          or ${t.dkimNextStatus} in ('unchecked', 'not_found', 'mismatch', 'verified', 'error'))`,
    ),
    check(
      'sending_domains_tracking',
      sql`(${t.trackingHost} is null) = (${t.trackingStatus} is null)
        and (${t.trackingHost} is null) = (${t.trackingRequestedAt} is null)
        and (${t.trackingHost} is null or ${t.trackingHost} ~ '^[a-z0-9.-]{3,253}$')
        and (${t.trackingStatus} is null or ${t.trackingStatus} in
          ('unchecked', 'not_found', 'mismatch', 'awaiting_certificate', 'live', 'error'))`,
    ),
    check(
      'sending_domains_dkim_previous',
      sql`(${t.dkimPreviousSelector} is null) = (${t.dkimRotatedAt} is null)`,
    ),
    check(
      'sending_domains_mail_from_status',
      sql`${t.mailFromStatus} is null or ${t.mailFromStatus} in ('pending', 'verified')`,
    ),
    check(
      'sending_domains_dkim_status',
      sql`${t.dkimStatus} in ('unchecked', 'not_found', 'mismatch', 'verified', 'error')`,
    ),
    check(
      'sending_domains_spf_status',
      sql`${t.spfStatus} in ('unchecked', 'missing', 'ok', 'invalid', 'not_included', 'error')`,
    ),
    check(
      'sending_domains_dmarc_status',
      sql`${t.dmarcStatus} in ('unchecked', 'missing', 'none', 'quarantine', 'reject', 'invalid', 'error')`,
    ),
    check(
      'sending_domains_provider_status',
      sql`${t.providerStatus} in ('pending', 'verified', 'failed', 'not_applicable')`,
    ),
    check(
      'sending_domains_spf_lookups',
      sql`${t.spfLookups} is null or ${t.spfLookups} between 0 and 100`,
    ),
  ],
);

/**
 * The links of a campaign's email, numbered when it is prepared for sending
 * (ADR-0012). A tracked click names a campaign and a number, and is only
 * ever redirected to the address stored here.
 */
export const campaignLinks = pgTable(
  'campaign_links',
  {
    organisationId: uuid('organisation_id').notNull(),
    campaignId: uuid('campaign_id').notNull(),
    idx: smallint('idx').notNull(),
    url: text('url').notNull(),
  },
  (t) => [
    primaryKey({ name: 'campaign_links_pkey', columns: [t.campaignId, t.idx] }),
    foreignKey({
      name: 'campaign_links_campaign_fk',
      columns: [t.organisationId, t.campaignId],
      foreignColumns: [campaigns.organisationId, campaigns.id],
    }).onDelete('cascade'),
    check('campaign_links_idx', sql`${t.idx} between 0 and 499`),
    check('campaign_links_url', sql`char_length(${t.url}) between 8 and 2048`),
  ],
);

/**
 * Opens and clicks as they arrive (ADR-0012). No IP address or user agent is
 * kept: only a device class, an email client family and whether the request
 * looked automated. Written only by `app_record_email_event`.
 */
export const emailEvents = pgTable(
  'email_events',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    organisationId: uuid('organisation_id').notNull(),
    campaignId: uuid('campaign_id').notNull(),
    recipientId: bigint('recipient_id', { mode: 'number' })
      .notNull()
      .references(() => campaignRecipients.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<'open' | 'click'>().notNull(),
    linkIdx: smallint('link_idx'),
    agent: text('agent').$type<'person' | 'privacy_proxy' | 'scanner'>().notNull(),
    client: text('client').notNull(),
    device: text('device').notNull(),
    /** ISO country of a person's address (ADR-0033); never the address itself. */
    country: text('country'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('email_events_campaign_idx').on(t.campaignId, t.kind, t.occurredAt),
    index('email_events_recipient_idx').on(t.recipientId),
    foreignKey({
      name: 'email_events_campaign_fk',
      columns: [t.organisationId, t.campaignId],
      foreignColumns: [campaigns.organisationId, campaigns.id],
    }).onDelete('cascade'),
    check('email_events_kind', sql`${t.kind} in ('open', 'click')`),
    check('email_events_agent', sql`${t.agent} in ('person', 'privacy_proxy', 'scanner')`),
    check('email_events_link', sql`(${t.kind} = 'click') = (${t.linkIdx} is not null)`),
    check(
      'email_events_country',
      sql`${t.country} is null or (${t.country} ~ '^[A-Z]{2}$' and ${t.agent} = 'person')`,
    ),
  ],
);

/** A campaign's figures, recomputed by the analytics rollup (ADR-0012). */
export const campaignStats = pgTable(
  'campaign_stats',
  {
    campaignId: uuid('campaign_id').primaryKey(),
    organisationId: uuid('organisation_id').notNull(),
    refreshedAt: timestamp('refreshed_at', { withTimezone: true }).notNull().defaultNow(),
    recipients: integer('recipients').notNull().default(0),
    sent: integer('sent').notNull().default(0),
    delivered: integer('delivered').notNull().default(0),
    failed: integer('failed').notNull().default(0),
    skipped: integer('skipped').notNull().default(0),
    hardBounces: integer('hard_bounces').notNull().default(0),
    softBounces: integer('soft_bounces').notNull().default(0),
    complaints: integer('complaints').notNull().default(0),
    unsubscribes: integer('unsubscribes').notNull().default(0),
    opensUnique: integer('opens_unique').notNull().default(0),
    opensHumanUnique: integer('opens_human_unique').notNull().default(0),
    opensTotal: integer('opens_total').notNull().default(0),
    clicksUnique: integer('clicks_unique').notNull().default(0),
    clicksHumanUnique: integer('clicks_human_unique').notNull().default(0),
    clicksTotal: integer('clicks_total').notNull().default(0),
    links: jsonb('links').$type<CampaignLinkStat[]>().notNull().default([]),
    devices: jsonb('devices').$type<Record<string, number>>().notNull().default({}),
    clients: jsonb('clients').$type<Record<string, number>>().notNull().default({}),
    /** People who opened or clicked, by country (ADR-0033). */
    countries: jsonb('countries').$type<Record<string, number>>().notNull().default({}),
    timeline: jsonb('timeline').$type<CampaignTimelinePoint[]>().notNull().default([]),
  },
  (t) => [
    index('campaign_stats_org_idx').on(t.organisationId),
    foreignKey({
      name: 'campaign_stats_campaign_fk',
      columns: [t.organisationId, t.campaignId],
      foreignColumns: [campaigns.organisationId, campaigns.id],
    }).onDelete('cascade'),
  ],
);

/** An organisation's campaign figures by UTC day, from the rollup (ADR-0012). */
export const orgDailyStats = pgTable(
  'org_daily_stats',
  {
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    day: date('day', { mode: 'string' }).notNull(),
    sent: integer('sent').notNull().default(0),
    delivered: integer('delivered').notNull().default(0),
    hardBounces: integer('hard_bounces').notNull().default(0),
    softBounces: integer('soft_bounces').notNull().default(0),
    complaints: integer('complaints').notNull().default(0),
    unsubscribes: integer('unsubscribes').notNull().default(0),
    /** People who first opened (or clicked) that day; proxies and scanners excluded. */
    humanOpens: integer('human_opens').notNull().default(0),
    humanClicks: integer('human_clicks').notNull().default(0),
  },
  (t) => [primaryKey({ name: 'org_daily_stats_pkey', columns: [t.organisationId, t.day] })],
);

/**
 * Campaigns whose figures changed since the last rollup (an open, click,
 * provider event or unsubscribe). Marked with insert-if-absent, taken by
 * `app_take_dirty_campaigns`.
 */
export const analyticsDirty = pgTable(
  'analytics_dirty',
  {
    campaignId: uuid('campaign_id').primaryKey(),
    organisationId: uuid('organisation_id').notNull(),
    markedAt: timestamp('marked_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'analytics_dirty_campaign_fk',
      columns: [t.organisationId, t.campaignId],
      foreignColumns: [campaigns.organisationId, campaigns.id],
    }).onDelete('cascade'),
  ],
);

/**
 * Automations (migration 0019, ADR-0013). `graph` is the workflow being
 * edited; `published_graph` and `published_trigger` are what contacts
 * follow, copied from the edited version when it is published.
 */
export const automations = pgTable(
  'automations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    status: text('status').$type<AutomationStatus>().notNull().default('draft'),
    /** Who can enter, and whose subscription every email needs. Cleared (by hand-written FK) if the audience is deleted. */
    audienceId: uuid('audience_id'),
    trigger: jsonb('trigger').$type<AutomationTrigger>().notNull(),
    graph: jsonb('graph').$type<AutomationGraph>().notNull(),
    publishedTrigger: jsonb('published_trigger').$type<AutomationTrigger>(),
    publishedGraph: jsonb('published_graph').$type<AutomationGraph>(),
    reentry: text('reentry').$type<AutomationReentry>().notNull().default('once'),
    revision: integer('revision').notNull().default(0),
    activatedAt: timestamp('activated_at', { withTimezone: true }),
    /** Date triggers run once a day: the last day done. */
    dateSweptOn: date('date_swept_on', { mode: 'string' }),
    /** Campaign activity triggers: engagement up to this time has been looked at. */
    activityWatermark: timestamp('activity_watermark', { withTimezone: true }),
    /** HMAC key for webhook signatures, sealed with DATA_ENCRYPTION_KEY. */
    webhookSecretEnc: text('webhook_secret_enc'),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    updatedByUserId: uuid('updated_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('automations_org_id_key').on(t.organisationId, t.id),
    index('automations_org_updated_idx').on(t.organisationId, t.updatedAt.desc().nullsFirst()),
    index('automations_active_idx')
      .on(t.organisationId)
      .where(sql`${t.status} = 'active'`),
    check('automations_name_length', sql`char_length(${t.name}) between 1 and 120`),
    check('automations_status', sql`${t.status} in ('draft', 'active', 'paused')`),
    check('automations_reentry', sql`${t.reentry} in ('once', 'repeat')`),
    check(
      'automations_published',
      sql`${t.status} = 'draft' or (${t.publishedGraph} is not null and ${t.publishedTrigger} is not null)`,
    ),
  ],
);

/**
 * One contact's journey through an automation. The table is also the work
 * queue: due runs (`wake_at` passed, status active or waiting) are claimed
 * with SKIP LOCKED, so execution state never lives only in memory.
 */
export const automationRuns = pgTable(
  'automation_runs',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    organisationId: uuid('organisation_id').notNull(),
    automationId: uuid('automation_id').notNull(),
    contactId: uuid('contact_id').notNull(),
    status: text('status').$type<AutomationRunStatus>().notNull().default('active'),
    /** The step to run next (or being waited on); null once finished. */
    nodeId: text('node_id'),
    wakeAt: timestamp('wake_at', { withTimezone: true }),
    /** Failed attempts at the current step (webhooks retry with back-off). */
    attempts: smallint('attempts').notNull().default(0),
    /** A code for why the run left early or failed (shown in words). */
    reason: text('reason'),
    enteredAt: timestamp('entered_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('automation_runs_org_id_key').on(t.organisationId, t.id),
    // At most one run in progress per contact and automation.
    uniqueIndex('automation_runs_live_key')
      .on(t.automationId, t.contactId)
      .where(sql`${t.status} in ('active', 'waiting')`),
    // Due runs, read per active automation so paused ones cost nothing (AUD-208).
    index('automation_runs_due_idx')
      .on(t.automationId, t.wakeAt, t.id)
      .where(sql`${t.status} in ('active', 'waiting')`),
    index('automation_runs_automation_idx').on(t.automationId, t.id.desc().nullsFirst()),
    // Re-entry checks: has this contact been through the automation (recently)?
    index('automation_runs_automation_contact_idx').on(t.automationId, t.contactId, t.enteredAt),
    index('automation_runs_contact_idx').on(t.organisationId, t.contactId),
    // Runs started and finished in a period, for the dashboard (slice A); automation and
    // status in the key so the busiest-automations query is an index-only scan.
    index('automation_runs_org_entered_idx').on(
      t.organisationId,
      t.enteredAt,
      t.automationId,
      t.status,
    ),
    index('automation_runs_org_finished_idx')
      .on(t.organisationId, t.finishedAt, t.status)
      .where(sql`${t.finishedAt} is not null`),
    // Step retention walks finished runs in order (AUD-202).
    index('automation_runs_finished_idx')
      .on(t.finishedAt, t.id)
      .where(sql`${t.finishedAt} is not null`),
    check(
      'automation_runs_status',
      sql`${t.status} in ('active', 'waiting', 'completed', 'exited', 'failed', 'cancelled')`,
    ),
    check(
      'automation_runs_live',
      sql`(${t.status} in ('active', 'waiting')) = (${t.finishedAt} is null)`,
    ),
    check('automation_runs_reason_length', sql`char_length(coalesce(${t.reason}, '')) <= 300`),
    foreignKey({
      name: 'automation_runs_automation_fk',
      columns: [t.organisationId, t.automationId],
      foreignColumns: [automations.organisationId, automations.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'automation_runs_contact_fk',
      columns: [t.organisationId, t.contactId],
      foreignColumns: [contacts.organisationId, contacts.id],
    }).onDelete('cascade'),
  ],
);

/**
 * How far step retention has got (AUD-202): one row, the last finished run
 * (by `finished_at`, then id) whose steps were removed. Only the purge
 * function (`SECURITY DEFINER`) reads and writes it.
 */
export const automationStepRetention = pgTable(
  'automation_step_retention',
  {
    id: smallint('id').primaryKey(),
    throughFinishedAt: timestamp('through_finished_at', { withTimezone: true }).notNull(),
    throughRunId: bigint('through_run_id', { mode: 'number' }).notNull(),
  },
  (t) => [check('automation_step_retention_single', sql`${t.id} = 1`)],
);

/** Execution history: what each step did for a run. */
export const automationRunSteps = pgTable(
  'automation_run_steps',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    organisationId: uuid('organisation_id').notNull(),
    automationId: uuid('automation_id').notNull(),
    runId: bigint('run_id', { mode: 'number' }).notNull(),
    nodeId: text('node_id').notNull(),
    nodeType: text('node_type').notNull(),
    outcome: text('outcome')
      .$type<'done' | 'skipped' | 'failed' | 'retrying' | 'waiting'>()
      .notNull(),
    detail: text('detail'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('automation_run_steps_run_idx').on(t.runId, t.id),
    index('automation_run_steps_node_idx').on(t.automationId, t.nodeId),
    check(
      'automation_run_steps_outcome',
      sql`${t.outcome} in ('done', 'skipped', 'failed', 'retrying', 'waiting')`,
    ),
    check('automation_run_steps_detail_length', sql`char_length(coalesce(${t.detail}, '')) <= 300`),
    foreignKey({
      name: 'automation_run_steps_run_fk',
      columns: [t.organisationId, t.runId],
      foreignColumns: [automationRuns.organisationId, automationRuns.id],
    }).onDelete('cascade'),
  ],
);

/**
 * Run counts per automation and status, kept exact by statement-level triggers
 * on `automation_runs` (migration 0021), so the list never scans runs (AUD-213).
 * Read-only to the app: only the triggers write.
 */
export const automationRunCounts = pgTable(
  'automation_run_counts',
  {
    organisationId: uuid('organisation_id').notNull(),
    automationId: uuid('automation_id').notNull(),
    status: text('status').notNull(),
    n: bigint('n', { mode: 'number' }).notNull().default(0),
  },
  (t) => [
    primaryKey({ name: 'automation_run_counts_pkey', columns: [t.automationId, t.status] }),
    // Contacts in a run now, per organisation, for the dashboard (slice A).
    index('automation_run_counts_organisation_idx').on(t.organisationId),
    foreignKey({
      name: 'automation_run_counts_automation_fk',
      columns: [t.organisationId, t.automationId],
      foreignColumns: [automations.organisationId, automations.id],
    }).onDelete('cascade'),
  ],
);

/**
 * Per step: contacts on it now (live runs) and times it was done (history),
 * kept by triggers on `automation_runs` and `automation_run_steps` (AUD-213).
 */
export const automationNodeCounts = pgTable(
  'automation_node_counts',
  {
    organisationId: uuid('organisation_id').notNull(),
    automationId: uuid('automation_id').notNull(),
    nodeId: text('node_id').notNull(),
    current: bigint('current', { mode: 'number' }).notNull().default(0),
    done: bigint('done', { mode: 'number' }).notNull().default(0),
  },
  (t) => [
    primaryKey({ name: 'automation_node_counts_pkey', columns: [t.automationId, t.nodeId] }),
    foreignKey({
      name: 'automation_node_counts_automation_fk',
      columns: [t.organisationId, t.automationId],
      foreignColumns: [automations.organisationId, automations.id],
    }).onDelete('cascade'),
  ],
);

// ---- Forms and landing pages (ADR-0014) ----------------------------------------

export const forms = pgTable(
  'forms',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    /** The id in embed codes and page URLs (16 base62 characters), unique across organisations. */
    publicId: text('public_id').notNull(),
    name: text('name').notNull(),
    kind: text('kind').$type<FormKind>().notNull(),
    status: text('status').$type<FormStatus>().notNull().default('draft'),
    /** Cleared (by hand-written FK) if the audience is deleted; publishing needs one. */
    audienceId: uuid('audience_id'),
    tagIds: uuid('tag_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    fields: jsonb('fields').$type<FormField[]>().notNull(),
    content: jsonb('content').$type<FormContent>().notNull(),
    style: jsonb('style').$type<FormStyle>().notNull(),
    popup: jsonb('popup').$type<FormPopup>().notNull(),
    allowedDomains: text('allowed_domains')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    revision: integer('revision').notNull().default(1),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    updatedByUserId: uuid('updated_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('forms_org_id_key').on(t.organisationId, t.id),
    uniqueIndex('forms_public_id_key').on(t.publicId),
    index('forms_org_updated_idx').on(t.organisationId, t.updatedAt.desc().nullsFirst()),
    check('forms_name_length', sql`char_length(${t.name}) between 1 and 120`),
    check('forms_kind', sql`${t.kind} in ('embedded', 'popup', 'landing')`),
    check('forms_status', sql`${t.status} in ('draft', 'published')`),
    check('forms_public_id_format', sql`${t.publicId} ~ '^[A-Za-z0-9]{16}$'`),
  ],
);

/**
 * Double opt-in confirmations (ADR-0014). The worker mints the token when it
 * sends the email and stores only its SHA-256 hash. Form name and consent
 * text are copied, so the consent record stays complete if the form changes
 * or is deleted.
 */
export const formConfirmations = pgTable(
  'form_confirmations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id').notNull(),
    formId: uuid('form_id'),
    contactId: uuid('contact_id').notNull(),
    audienceId: uuid('audience_id').notNull(),
    formName: text('form_name').notNull(),
    consentText: text('consent_text').notNull(),
    tokenHash: text('token_hash'),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('form_confirmations_token_hash_key').on(t.tokenHash),
    index('form_confirmations_contact_idx').on(
      t.organisationId,
      t.contactId,
      t.audienceId,
      t.createdAt.desc().nullsFirst(),
    ),
    index('form_confirmations_expires_idx').on(t.expiresAt),
    foreignKey({
      name: 'form_confirmations_contact_fk',
      columns: [t.organisationId, t.contactId],
      foreignColumns: [contacts.organisationId, contacts.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'form_confirmations_audience_fk',
      columns: [t.organisationId, t.audienceId],
      foreignColumns: [audiences.organisationId, audiences.id],
    }).onDelete('cascade'),
  ],
);

/** Per form and UTC day: views, submissions, new contacts and confirmations. */
export const formDailyStats = pgTable(
  'form_daily_stats',
  {
    organisationId: uuid('organisation_id').notNull(),
    formId: uuid('form_id').notNull(),
    day: date('day', { mode: 'string' }).notNull(),
    views: integer('views').notNull().default(0),
    submissions: integer('submissions').notNull().default(0),
    newContacts: integer('new_contacts').notNull().default(0),
    confirmations: integer('confirmations').notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.formId, t.day] }),
    index('form_daily_stats_org_day_idx').on(t.organisationId, t.day),
    foreignKey({
      name: 'form_daily_stats_form_fk',
      columns: [t.organisationId, t.formId],
      foreignColumns: [forms.organisationId, forms.id],
    }).onDelete('cascade'),
  ],
);

/**
 * Confirmation emails per address per UTC day, across all organisations
 * (AUD-217): one person cannot be flooded through many organisations' forms.
 * Holds only the address's SHA-256 hash (as the suppression list does). The
 * app has no privileges on it: `app_claim_form_confirmation` counts and
 * decides, `app_purge_old_form_confirmations` clears old days.
 */
export const formConfirmationLimits = pgTable(
  'form_confirmation_limits',
  {
    emailHash: text('email_hash').notNull(),
    day: date('day', { mode: 'string' }).notNull(),
    sent: integer('sent').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.emailHash, t.day] })],
);

// ---- Public API, webhooks and e-commerce events (migration 0024, ADR-0015) ----

/**
 * API keys. Only the SHA-256 hash of the full key is stored; the prefix is
 * kept in clear so people can tell keys apart. A key acts for the
 * organisation, not for its creator.
 */
export const apiKeys = pgTable(
  'api_keys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    prefix: text('prefix').notNull(),
    keyHash: text('key_hash').notNull(),
    scopes: text('scopes').array().$type<ApiKeyScope[]>().notNull(),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('api_keys_org_id_key').on(t.organisationId, t.id),
    uniqueIndex('api_keys_key_hash_key').on(t.keyHash),
    index('api_keys_org_created_idx').on(t.organisationId, t.createdAt.desc().nullsFirst()),
    check('api_keys_name_length', sql`char_length(${t.name}) between 1 and 60`),
    check('api_keys_prefix_format', sql`${t.prefix} ~ '^[A-Za-z0-9]{8}$'`),
    check('api_keys_hash_format', sql`${t.keyHash} ~ '^[0-9a-f]{64}$'`),
    check(
      'api_keys_scopes',
      sql`cardinality(${t.scopes}) between 1 and 5 and ${t.scopes} <@ array['contacts:read','contacts:write','campaigns:read','events:write','transactional:send']::text[]`,
    ),
  ],
);

/** One row per v1 request: no bodies, no query values (ADR-0015). Kept 30 days. */
export const apiRequestLogs = pgTable(
  'api_request_logs',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    apiKeyId: uuid('api_key_id'),
    method: text('method').notNull(),
    route: text('route').notNull(),
    status: smallint('status').notNull(),
    errorCode: text('error_code'),
    durationMs: integer('duration_ms').notNull(),
    ipAddress: inet('ip_address'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('api_request_logs_org_idx').on(t.organisationId, t.id.desc().nullsFirst()),
    index('api_request_logs_time_idx').on(t.occurredAt),
    foreignKey({
      name: 'api_request_logs_key_fk',
      columns: [t.organisationId, t.apiKeyId],
      foreignColumns: [apiKeys.organisationId, apiKeys.id],
    }).onDelete('cascade'),
    check('api_request_logs_route_length', sql`char_length(${t.route}) <= 200`),
    check('api_request_logs_error_length', sql`char_length(${t.errorCode}) <= 60`),
  ],
);

/** Outbound webhook endpoints. The signing secret is sealed with DATA_ENCRYPTION_KEY. */
export const webhookEndpoints = pgTable(
  'webhook_endpoints',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    url: text('url').notNull(),
    description: text('description'),
    events: text('events').array().$type<WebhookEvent[]>().notNull(),
    secretEnc: text('secret_enc').notNull(),
    status: text('status').$type<WebhookEndpointStatus>().notNull().default('active'),
    disabledReason: text('disabled_reason'),
    consecutiveFailures: integer('consecutive_failures').notNull().default(0),
    lastSuccessAt: timestamp('last_success_at', { withTimezone: true }),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('webhook_endpoints_org_id_key').on(t.organisationId, t.id),
    index('webhook_endpoints_org_idx').on(t.organisationId, t.createdAt),
    check('webhook_endpoints_status', sql`${t.status} in ('active', 'disabled')`),
    check('webhook_endpoints_url_length', sql`char_length(${t.url}) between 9 and 2000`),
    check('webhook_endpoints_events', sql`cardinality(${t.events}) between 1 and 20`),
  ],
);

/**
 * The webhook outbox: one row per event per subscribed endpoint, written in
 * the transaction of the change. The payload is kept 30 days.
 */
export const webhookDeliveries = pgTable(
  'webhook_deliveries',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    organisationId: uuid('organisation_id').notNull(),
    endpointId: uuid('endpoint_id').notNull(),
    eventId: uuid('event_id').notNull(),
    eventType: text('event_type').$type<WebhookEventType>().notNull(),
    payload: jsonb('payload').notNull(),
    /**
     * The contact the payload describes (`data.contact.id`), so deleting the
     * contact can erase its data from earlier deliveries (AUD-234). No foreign
     * key: the delivery stays, erased, after the contact is gone.
     */
    contactId: uuid('contact_id'),
    status: text('status').$type<WebhookDeliveryStatus>().notNull().default('pending'),
    attempts: smallint('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).defaultNow(),
    responseStatus: smallint('response_status'),
    error: text('error'),
    durationMs: integer('duration_ms'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
  },
  (t) => [
    foreignKey({
      name: 'webhook_deliveries_endpoint_fk',
      columns: [t.organisationId, t.endpointId],
      foreignColumns: [webhookEndpoints.organisationId, webhookEndpoints.id],
    }).onDelete('cascade'),
    index('webhook_deliveries_due_idx')
      .on(t.endpointId, t.nextAttemptAt, t.id)
      .where(sql`${t.status} = 'pending'`),
    index('webhook_deliveries_endpoint_idx').on(t.endpointId, t.id.desc().nullsFirst()),
    index('webhook_deliveries_created_idx').on(t.createdAt),
    index('webhook_deliveries_contact_idx')
      .on(t.organisationId, t.contactId)
      .where(sql`${t.contactId} is not null`),
    // Endpoint list: the last 24 hours' counts, a bounded range scan (AUD-248).
    index('webhook_deliveries_endpoint_created_idx').on(t.endpointId, t.createdAt),
    check('webhook_deliveries_status', sql`${t.status} in ('pending', 'succeeded', 'failed')`),
    check(
      'webhook_deliveries_pending_due',
      sql`(${t.status} = 'pending') = (${t.nextAttemptAt} is not null)`,
    ),
    check('webhook_deliveries_error_length', sql`char_length(${t.error}) <= 300`),
  ],
);

/**
 * Orders and abandoned carts sent through the API, only for known contacts.
 * `external_id` is unique per organisation and type, so retries count once.
 */
export const commerceEvents = pgTable(
  'commerce_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id').notNull(),
    contactId: uuid('contact_id').notNull(),
    type: text('type').$type<CommerceEventType>().notNull(),
    externalId: text('external_id').notNull(),
    currency: text('currency').notNull(),
    totalMinor: bigint('total_minor', { mode: 'number' }).notNull(),
    items: jsonb('items').notNull(),
    url: text('url'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    /** Cleared (by hand-written FK) if the campaign is deleted. */
    attributedCampaignId: uuid('attributed_campaign_id'),
  },
  (t) => [
    uniqueIndex('commerce_events_org_id_key').on(t.organisationId, t.id),
    uniqueIndex('commerce_events_external_key').on(t.organisationId, t.type, t.externalId),
    index('commerce_events_org_time_idx').on(t.organisationId, t.type, t.occurredAt),
    index('commerce_events_campaign_idx')
      .on(t.organisationId, t.attributedCampaignId)
      .where(sql`${t.attributedCampaignId} is not null`),
    index('commerce_events_contact_idx').on(t.organisationId, t.contactId),
    foreignKey({
      name: 'commerce_events_contact_fk',
      columns: [t.organisationId, t.contactId],
      foreignColumns: [contacts.organisationId, contacts.id],
    }).onDelete('cascade'),
    check('commerce_events_type', sql`${t.type} in ('order_placed', 'cart_abandoned')`),
    check('commerce_events_currency', sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check('commerce_events_total', sql`${t.totalMinor} >= 0`),
    check('commerce_events_external_length', sql`char_length(${t.externalId}) between 1 and 100`),
  ],
);

// ---- Billing, plans and plan limits (migration 0026, ADR-0016) ------------------

/**
 * Plans and their limits: platform data, not tenant data. The app reads them;
 * only migrations and scripts (and the super-admin later) change them.
 */
export const plans = pgTable(
  'plans',
  {
    key: text('key').primaryKey(),
    name: text('name').notNull(),
    priceMinor: integer('price_minor').notNull(),
    currency: text('currency').notNull().default('ZAR'),
    selfServe: boolean('self_serve').notNull().default(true),
    paystackPlanCode: text('paystack_plan_code'),
    /** `PlanLimits`: every limit key, a number or null for none. */
    limits: jsonb('limits').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps,
  },
  (t) => [
    check('plans_key', sql`${t.key} ~ '^[a-z][a-z0-9_]{1,30}$'`),
    check('plans_price', sql`${t.priceMinor} >= 0`),
    check('plans_currency', sql`${t.currency} ~ '^[A-Z]{3}$'`),
  ],
);

/** At most one per organisation; none means Free (ADR-0016). */
export const organisationSubscriptions = pgTable(
  'organisation_subscriptions',
  {
    organisationId: uuid('organisation_id')
      .primaryKey()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    planKey: text('plan_key')
      .notNull()
      .references(() => plans.key),
    status: text('status').notNull(),
    provider: text('provider').notNull(),
    providerCustomerCode: text('provider_customer_code'),
    providerSubscriptionCode: text('provider_subscription_code'),
    providerEmailToken: text('provider_email_token'),
    /** The saved card authorization, sealed (downgrades start without the customer). */
    providerAuthorizationEnc: text('provider_authorization_enc'),
    currentPeriodEnd: timestamp('current_period_end', { withTimezone: true }),
    pendingPlanKey: text('pending_plan_key').references(() => plans.key),
    pendingSubscriptionCode: text('pending_subscription_code'),
    pendingEmailToken: text('pending_email_token'),
    graceUntil: timestamp('grace_until', { withTimezone: true }),
    /** When the payment behind the current subscription was made (adoption looks after it). */
    checkoutPaidAt: timestamp('checkout_paid_at', { withTimezone: true }),
    /** A plan change talking to the provider; others wait (cleared after, stale after 2 min). */
    changeStartedAt: timestamp('change_started_at', { withTimezone: true }),
    /** Last time the billing tick looked at this row (oldest first, so none starve). */
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    check(
      'organisation_subscriptions_status',
      sql`${t.status} in ('active', 'non_renewing', 'past_due', 'cancelled')`,
    ),
    check(
      'organisation_subscriptions_provider',
      sql`${t.provider} in ('paystack', 'fake', 'manual')`,
    ),
    index('organisation_subscriptions_customer_idx').on(t.providerCustomerCode),
    // No provider subscription can belong to two organisations.
    uniqueIndex('organisation_subscriptions_code_key')
      .on(t.provider, t.providerSubscriptionCode)
      .where(sql`provider_subscription_code is not null`),
    uniqueIndex('organisation_subscriptions_pending_code_key')
      .on(t.provider, t.pendingSubscriptionCode)
      .where(sql`pending_subscription_code is not null`),
  ],
);

/** Counts per calendar month (UTC); the month's first day is the period. */
export const organisationUsage = pgTable(
  'organisation_usage',
  {
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    period: date('period', { mode: 'string' }).notNull(),
    emailsSent: integer('emails_sent').notNull().default(0),
    /** Usage warnings already sent this month, e.g. `contacts:80`. */
    warned: text('warned')
      .array()
      .notNull()
      .default(sql`'{}'`),
    /** Warnings decided but not yet queued; the billing tick sends them. */
    notify: text('notify')
      .array()
      .notNull()
      .default(sql`'{}'`),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.period] })],
);

/**
 * Public API requests per calendar month, apart from `organisation_usage` so
 * API calls never wait for a delivery transaction holding that row.
 */
export const organisationApiUsage = pgTable(
  'organisation_api_usage',
  {
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    period: date('period', { mode: 'string' }).notNull(),
    requests: integer('requests').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.period] })],
);

/** Billing name and address for invoices (owners edit them). */
export const organisationBillingProfiles = pgTable('organisation_billing_profiles', {
  organisationId: uuid('organisation_id')
    .primaryKey()
    .references(() => organisations.id, { onDelete: 'cascade' }),
  legalName: text('legal_name'),
  address: text('address'),
  vatNumber: text('vat_number'),
  billingEmail: text('billing_email'),
  ...timestamps,
});

/** One per attempt to pay for a plan; the reference goes to Paystack. */
export const billingCheckouts = pgTable(
  'billing_checkouts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    reference: text('reference').notNull(),
    planKey: text('plan_key')
      .notNull()
      .references(() => plans.key),
    amountMinor: integer('amount_minor').notNull(),
    provider: text('provider').notNull(),
    status: text('status').notNull().default('pending'),
    /** Why a checkout failed: `mismatch:<field>`, `expired`, `superseded`. */
    failureReason: text('failure_reason'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('billing_checkouts_reference_key').on(t.reference),
    index('billing_checkouts_org_idx').on(t.organisationId, t.createdAt.desc().nullsFirst()),
    check('billing_checkouts_status', sql`${t.status} in ('pending', 'completed', 'failed')`),
  ],
);

/** Mailora's own invoices; the number comes from one platform sequence. */
export const billingInvoices = pgTable(
  'billing_invoices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    number: text('number').notNull(),
    planKey: text('plan_key')
      .notNull()
      .references(() => plans.key),
    planName: text('plan_name').notNull(),
    periodStart: timestamp('period_start', { withTimezone: true }),
    periodEnd: timestamp('period_end', { withTimezone: true }),
    totalMinor: integer('total_minor').notNull(),
    vatMinor: integer('vat_minor').notNull().default(0),
    vatRate: text('vat_rate').notNull().default('0'),
    currency: text('currency').notNull().default('ZAR'),
    status: text('status').notNull(),
    providerReference: text('provider_reference'),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    /** Seller and buyer as they were when it was issued. */
    seller: jsonb('seller').notNull(),
    buyer: jsonb('buyer').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('billing_invoices_number_key').on(t.number),
    uniqueIndex('billing_invoices_reference_key').on(t.organisationId, t.providerReference),
    index('billing_invoices_org_idx').on(t.organisationId, t.createdAt.desc().nullsFirst()),
    check('billing_invoices_status', sql`${t.status} in ('paid', 'failed')`),
    check('billing_invoices_total', sql`${t.totalMinor} >= 0 and ${t.vatMinor} >= 0`),
  ],
);

/**
 * Webhook events as received, once each (ADR-0016). Not tenant data: the
 * organisation is unknown until processed. Reached only through SECURITY
 * DEFINER functions.
 */
export const billingEvents = pgTable(
  'billing_events',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    provider: text('provider').notNull(),
    eventKey: text('event_key').notNull(),
    eventType: text('event_type').notNull(),
    payload: jsonb('payload').notNull(),
    organisationId: uuid('organisation_id'),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    error: text('error'),
    /** Events that matched no organisation yet are tried again until a day old. */
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('billing_events_key').on(t.provider, t.eventKey),
    index('billing_events_received_idx').on(t.receivedAt),
    index('billing_events_retry_idx')
      .on(t.nextAttemptAt)
      .where(sql`processed_at is null and next_attempt_at is not null`),
  ],
);

// ---- Platform administration (ADR-0017) -----------------------------------------
// Not tenant data. The application role has no privileges on the admin
// tables: SECURITY DEFINER functions check an admin session and audit.

/** Platform administrators: granted and revoked only by the `admin` CLI. */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
});

export const platformAdmins = pgTable('platform_admins', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  /**
   * The raw TOTP secret. Codes are checked inside the database
   * (`app_admin_session_open`), so only the owner role ever reads it: the
   * app role has no privilege on this table (ADR-0017).
   */
  totpSecret: bytea('totp_secret').notNull(),
  /** The last TOTP time step accepted: a code is never accepted twice. */
  lastTotpStep: bigint('last_totp_step', { mode: 'number' }),
  /** Wrong codes since `codeFailuresSince` (five in 15 minutes, then wait). */
  codeFailures: integer('code_failures').notNull().default(0),
  codeFailuresSince: timestamp('code_failures_since', { withTimezone: true }),
  grantedAt: timestamp('granted_at', { withTimezone: true }).notNull().defaultNow(),
  note: text('note'),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
});

/** A signed-in user's admin session, opened with a TOTP code. */
export const adminSessions = pgTable(
  'admin_sessions',
  {
    /** SHA-256 of the cookie token. */
    id: text('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Ends with the ordinary session it was opened from. */
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    absoluteExpiresAt: timestamp('absolute_expires_at', { withTimezone: true }).notNull(),
    ipAddress: inet('ip_address'),
    userAgent: text('user_agent'),
  },
  (t) => [index('admin_sessions_user_idx').on(t.userId)],
);

/** Global settings: maintenance mode, the announcement, sign-ups. */
export const platformSettings = pgTable('platform_settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
});

/**
 * Periods in which a staging server also sends its email to the real
 * recipients (ADR-0038). Opened with a fresh code, 24 hours at most, never
 * extended. The app role has no privilege here: it asks through functions.
 */
export const liveEmailWindows = pgTable(
  'live_email_windows',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    openedBy: uuid('opened_by').references(() => users.id, { onDelete: 'set null' }),
    reason: text('reason').notNull(),
    openedAt: timestamp('opened_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closedBy: uuid('closed_by').references(() => users.id, { onDelete: 'set null' }),
    /** Real copies the relay accepted, and those it did not. */
    sentCount: integer('sent_count').notNull().default(0),
    failedCount: integer('failed_count').notNull().default(0),
    /** The newest failure's short code: never an address. */
    lastFailure: text('last_failure'),
  },
  (t) => [
    index('live_email_windows_expires_idx').on(t.expiresAt),
    check(
      'live_email_windows_length',
      sql`${t.expiresAt} > ${t.openedAt} and ${t.expiresAt} <= ${t.openedAt} + interval '24 hours'`,
    ),
  ],
);

/** Each worker process reports in every 30 seconds. */
export const workerHeartbeats = pgTable('worker_heartbeats', {
  id: text('id').primaryKey(),
  host: text('host').notNull(),
  pid: integer('pid').notNull(),
  version: text('version'),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
  rssBytes: bigint('rss_bytes', { mode: 'number' }).notNull().default(0),
  heapUsedBytes: bigint('heap_used_bytes', { mode: 'number' }).notNull().default(0),
  hostMemoryTotal: bigint('host_memory_total', { mode: 'number' }).notNull().default(0),
  hostMemoryFree: bigint('host_memory_free', { mode: 'number' }).notNull().default(0),
  loadAverage: doublePrecision('load_average').notNull().default(0),
  cpuCount: integer('cpu_count').notNull().default(1),
});

/** Server errors worth an operator's look (5xx, billing problems), kept 14 days. */
export const platformErrors = pgTable(
  'platform_errors',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    source: text('source').notNull(),
    code: text('code').notNull(),
    message: text('message'),
    route: text('route'),
    organisationId: uuid('organisation_id'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('platform_errors_occurred_idx').on(t.occurredAt)],
);

/** When each resource warning was last emailed to the administrators. */
export const platformAlertState = pgTable('platform_alert_state', {
  key: text('key').primaryKey(),
  lastSentAt: timestamp('last_sent_at', { withTimezone: true }).notNull(),
});

/**
 * Two-factor sign-in for ordinary accounts (slice 22b, ADR-0020). The secret is
 * readable only by the database functions that check codes; the app role has no
 * privileges on this table. A row with `confirmedAt` null is a setup in progress.
 */
export const userMfa = pgTable('user_mfa', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  totpSecret: bytea('totp_secret').notNull(),
  confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
  /** The last time step accepted: a code is never accepted twice. */
  lastTotpStep: bigint('last_totp_step', { mode: 'number' }),
  /** Wrong codes since `codeFailuresSince` (five in 15 minutes, then wait). */
  codeFailures: integer('code_failures').notNull().default(0),
  codeFailuresSince: timestamp('code_failures_since', { withTimezone: true }),
  /**
   * Times the wrong-code limit tripped since `lockoutsSince` (24 hours). From
   * the third, the wait is an hour instead of 15 minutes.
   */
  lockouts: integer('lockouts').notNull().default(0),
  lockoutsSince: timestamp('lockouts_since', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Single-use recovery codes, SHA-256 only. No app-role privileges. */
export const userRecoveryCodes = pgTable(
  'user_recovery_codes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('user_recovery_codes_user_hash_key').on(t.userId, t.codeHash)],
);

/**
 * The step between a right password and the code: a short-lived challenge
 * held in a cookie, only its hash stored. No session exists until the code is
 * right.
 */
export const mfaChallenges = pgTable(
  'mfa_challenges',
  {
    id: text('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('mfa_challenges_expires_idx').on(t.expiresAt)],
);

// ---- Background exports (slice B, ADR-0025) -------------------------------------

/**
 * A CSV built by the worker for the person who asked for it. Row-level
 * security limits each row to its organisation *and* its requester; the file
 * lives in the private export store under `storage_key` until `expires_at`.
 */
export const dataExports = pgTable(
  'data_exports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organisationId: uuid('organisation_id')
      .notNull()
      .references(() => organisations.id, { onDelete: 'cascade' }),
    requestedBy: uuid('requested_by')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<ExportKind>().notNull(),
    /** The validated request (filters or campaign), re-checked when the file is built. */
    params: jsonb('params').$type<Record<string, unknown>>().notNull(),
    status: text('status').$type<ExportStatus>().notNull().default('queued'),
    fileName: text('file_name').notNull(),
    storageKey: text('storage_key'),
    rowCount: integer('row_count'),
    byteSize: bigint('byte_size', { mode: 'number' }),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
  },
  (t) => [
    index('data_exports_requester_idx').on(
      t.organisationId,
      t.requestedBy,
      t.createdAt.desc().nullsFirst(),
    ),
    index('data_exports_expiry_idx')
      .on(t.expiresAt)
      .where(sql`${t.status} = 'ready'`),
    uniqueIndex('data_exports_storage_key_key').on(t.storageKey),
    check('data_exports_kind', sql`${t.kind} in ('contacts', 'campaign_activity', 'audit')`),
    check(
      'data_exports_status',
      sql`${t.status} in ('queued', 'running', 'ready', 'failed', 'expired')`,
    ),
    check(
      'data_exports_storage_key_shape',
      sql`${t.storageKey} ~ '^[a-z0-9]{2}/[A-Za-z0-9]{32}[.]csv$'`,
    ),
    check('data_exports_file_name', sql`${t.fileName} ~ '^[a-z0-9-]{1,100}[.]csv$'`),
    check(
      'data_exports_ready_has_file',
      sql`(${t.status} = 'ready') = (${t.storageKey} is not null and ${t.expiresAt} is not null)`,
    ),
    check('data_exports_error_length', sql`char_length(${t.error}) <= 300`),
  ],
);
