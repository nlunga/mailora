import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  inet,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type {
  BrandKit,
  DesignKind,
  EmailDocument,
  EmailRow,
  ImportOptions,
  SectionCategory,
  SegmentDefinition,
  TemplateCategory,
} from '@mailora/shared';
import {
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
    ...timestamps,
  },
  (t) => [uniqueIndex('organisations_slug_key').on(t.slug)],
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
    ...timestamps,
  },
  (t) => [
    uniqueIndex('contacts_org_id_key').on(t.organisationId, t.id),
    uniqueIndex('contacts_org_email_key').on(t.organisationId, t.email),
    index('contacts_org_created_idx').on(t.organisationId, t.createdAt.desc(), t.id.desc()),
    // No trigram indexes: LIKE operators are not leakproof, so PostgreSQL will
    // not use them as index conditions on a FORCE RLS table (AUD-047).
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
    index('contact_events_contact_idx').on(t.organisationId, t.contactId, t.id.desc()),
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
    index('contact_imports_org_created_idx').on(t.organisationId, t.createdAt.desc(), t.id.desc()),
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
    /** `design` (an email) or `template` (a starting point for new emails). */
    kind: text('kind').$type<DesignKind>().notNull().default('design'),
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
    index('email_designs_org_updated_idx').on(t.organisationId, t.kind, t.updatedAt.desc()),
    check('email_designs_name_length', sql`char_length(${t.name}) between 1 and 80`),
    check('email_designs_kind', sql`${t.kind} in ('design', 'template')`),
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
    index('email_design_versions_design_idx').on(t.organisationId, t.designId, t.createdAt.desc()),
    check('email_design_versions_kind', sql`${t.kind} in ('auto', 'named', 'restore')`),
    check(
      'email_design_versions_label',
      sql`(${t.kind} = 'named') = (${t.label} is not null) and char_length(coalesce(${t.label}, 'x')) between 1 and 80`,
    ),
    check('email_design_versions_document_object', sql`jsonb_typeof(${t.document}) = 'object'`),
  ],
);

/** Saved sections (ADR-0008): one reusable row, with immutable versions. */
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
