# Database Design

PostgreSQL (developed on 18, CI on 17). Schema in `apps/api/src/db/schema/index.ts`; migrations in
`apps/api/drizzle/` (generated SQL + hand-written SQL for RLS).

## Roles

| Role            | Used by                          | Rights                                                                                                                                                               |
| --------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mailora_owner` | migrations, backups, maintenance | owns schema; `BYPASSRLS`                                                                                                                                             |
| `mailora_app`   | API and worker                   | `SELECT/INSERT/UPDATE/DELETE`, sequences, functions; **no** `BYPASSRLS`, not superuser. On `users`, `SELECT` is column-level and excludes `password_hash` (AUD-022). |

Created by `scripts/setup-local-db.sh` (local/CI). Production steps are in `DEPLOYMENT_STRATEGY.md`.

## Entities (implemented)

```mermaid
erDiagram
  users ||--o{ memberships : has
  organisations ||--o{ memberships : has
  users ||--o{ sessions : has
  organisations |o--o{ sessions : "active in"
  organisations |o--o{ audit_logs : scopes
  users |o--o{ audit_logs : acts

  users { uuid id PK
    text email UK "lower-case enforced by CHECK"
    text name
    text password_hash "argon2id"
    timestamptz email_verified_at }
  organisations { uuid id PK
    text name
    text slug UK
    enum status "active | suspended" }
  memberships { uuid id PK
    uuid organisation_id FK
    uuid user_id FK
    enum role "7 organisation roles" }
  sessions { text id PK "sha256(token)"
    uuid user_id FK
    uuid active_organisation_id FK
    timestamptz expires_at
    inet ip_address }
  audit_logs { bigint id PK
    uuid organisation_id FK
    uuid actor_user_id FK
    text action
    jsonb metadata }
```

| Table           | Tenant-owned                                | RLS                                                               | Key constraints / indexes                                                                                                                            |
| --------------- | ------------------------------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `users`         | no (global identity)                        | no                                                                | `users_email_key` unique; `users_email_lowercase_check`                                                                                              |
| `organisations` | yes (is the tenant)                         | enabled + forced                                                  | `organisations_slug_key` unique; no DELETE policy; `require_mfa` (0039)                                                                              |
| `memberships`   | yes                                         | enabled + forced                                                  | unique `(organisation_id, user_id)`; index `user_id`                                                                                                 |
| `sessions`      | no (user-owned, accessed by hashed id only) | no                                                                | index `user_id`, `expires_at`                                                                                                                        |
| `audit_logs`    | yes (nullable for user-level events)        | enabled + forced; no UPDATE/DELETE policies (append-only for app) | index `(organisation_id, created_at)`, `actor_user_id`                                                                                               |
| `user_tokens`   | no (user-owned, looked up by hash only)     | no                                                                | unique `token_hash`; index `(user_id, purpose)`, `expires_at`; purpose enum `email_verification`/`password_reset`/`email_change`/`email_change_undo` |
| `invitations`   | yes                                         | enabled + forced (select/insert/update/delete by `app.org_id`)    | unique `token_hash`; partial unique `(organisation_id, email)` while pending; lowercase email check                                                  |

### Contacts and audiences (migrations 0006, 0007)

```mermaid
erDiagram
  organisations ||--o{ audiences : owns
  organisations ||--o{ contacts : owns
  audiences ||--o{ audience_memberships : has
  contacts ||--o{ audience_memberships : "subscribes via"
  contacts ||--o{ contact_tags : has
  tags ||--o{ contact_tags : labels
  organisations ||--o{ custom_fields : defines
  contacts ||--o{ contact_events : "history of"

  contacts { uuid id PK
    text email "lower-case; unique per organisation"
    jsonb attributes "custom field values keyed by custom_fields.id"
    enum email_status "active | bounced | suppressed" }
  audience_memberships { uuid audience_id PK
    uuid contact_id PK
    enum status "subscribed | pending | unsubscribed"
    enum source "manual | import | form | api | unsubscribe_link | system" }
  contact_events { bigint id PK
    enum kind
    jsonb metadata "field names and reasons, never values" }
```

| Table                  | RLS                                      | Key constraints / indexes                                                                                                                                                          |
| ---------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `audiences`            | enabled + forced; all four policies      | unique `(organisation_id, id)`, unique `(organisation_id, lower(name))`                                                                                                            |
| `contacts`             | enabled + forced; all four policies      | unique `(organisation_id, id)`, unique `(organisation_id, email)`; `(organisation_id, created_at desc, id desc)` for keyset lists; email lower-case and `attributes` object checks |
| `audience_memberships` | enabled + forced; all four policies      | PK `(audience_id, contact_id)`; `(organisation_id, contact_id)`, `(organisation_id, audience_id, status)`; composite FKs to both parents                                           |
| `tags`                 | enabled + forced; all four policies      | unique `(organisation_id, id)`, unique `(organisation_id, lower(name))`                                                                                                            |
| `contact_tags`         | enabled + forced; all four policies      | PK `(contact_id, tag_id)`; `(organisation_id, tag_id)`; composite FKs to both parents                                                                                              |
| `custom_fields`        | enabled + forced; all four policies      | unique `(organisation_id, key)`; key format check `^[a-z][a-z0-9_]{0,39}$`                                                                                                         |
| `contact_events`       | enabled + forced; SELECT and INSERT only | `(organisation_id, contact_id, id desc)`; composite FK to `contacts` (cascade); audience and actor set null on delete                                                              |

**Composite foreign keys.** Every link between two tenant tables references `(organisation_id, id)`, backed by a unique index on the parent. A membership, tag link or event therefore cannot join rows from different organisations, even for a role that bypasses RLS. The parent's unique index must be created before the foreign key; `0006` is hand-ordered for this, because Drizzle emits foreign keys first.

**Subscription model.** Subscription status is per audience. An address problem (`bounced`, `suppressed`) on the contact overrides every audience: `effectiveState()` in `@mailora/shared` is the single definition, and only `active` + `subscribed` is sendable. An `unsubscribed` membership can be moved to `pending` (re-confirmation) but never straight back to `subscribed`, by hand or in bulk.

**Suppression list (migration 0008).** `suppressed_addresses (organisation_id, email_hash, reason)` keeps a SHA-256 of the normalised address, never the address. Deleting a contact who is suppressed, bounced or unsubscribed from any audience adds an entry. Re-adding that address, or changing a contact's email to it, makes the contact suppressed, and a team member cannot lift it. RLS: select and insert only. Unsubscribed memberships are never deleted by the app, so the per-audience record survives too.

**Search.** There are no trigram indexes: LIKE is not leakproof, so PostgreSQL will not use such an index under FORCE RLS. Search filters the organisation's rows via `contacts_org_created_idx` (AUD-058).

**Custom field values** live in `contacts.attributes`, keyed by the field's id rather than its key. Deleting a field makes its values unreachable at once, and a new field that reuses the key never inherits old values. Orphaned values are ignored on read and dropped the next time that contact's custom fields are saved.

### Contact imports (migration 0009)

| Table                 | RLS                                                  | Key constraints / indexes                                                                                                                                   |
| --------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contact_imports`     | enabled + forced; SELECT, INSERT, UPDATE (no DELETE) | unique `(organisation_id, id)`; `(organisation_id, created_at desc, id desc)` for the history; partial index on `rows_expire_at`; non-negative count checks |
| `contact_import_rows` | enabled + forced; SELECT, INSERT, UPDATE (no DELETE) | PK `(import_id, row_number)`; composite FK `(organisation_id, import_id)` to `contact_imports` (cascade); `values` must be a JSON array                     |

**No file storage.** The upload is parsed as it streams in, and its rows are written straight to `contact_import_rows` in batches of 500, each batch in its own short transaction. Row data therefore gets the same RLS isolation as any tenant table, and the API and worker need no shared disk.

**Lifecycle.** `uploading` → `uploaded` (waiting for the column mapping) → `queued` → `processing` → `completed`, `failed` or `cancelled`. `rows_expire_at` controls retention:

- 24 hours after upload while the import waits for its mapping;
- cleared while it is queued or running;
- 7 days after it ends;
- immediately for discarded uploads and failed uploads.

An imported row's `values` are emptied in the same transaction that records its outcome. Only failed and skipped rows keep their cells, for the downloadable problem report.

**Maintenance functions.** Two `SECURITY DEFINER` functions, like the 0005 ones, because the hourly maintenance job has no organisation context. Neither takes table, column or organisation input. The app role has no DELETE policy on either table.

- `app_purge_expired_import_rows(batch)` deletes one bounded batch of rows whose import has passed `rows_expire_at`, then deletes the records of unstarted imports that have no rows left.
- `app_fail_stalled_imports(hours)` marks `queued` or `processing` imports with no progress (`last_activity_at`) for 6 hours as failed, and schedules their rows for purge (AUD-063).

**Duplicates within a file.** Each batch checks its valid rows against `email_hash` (SHA-256 of the normalised address), which is recorded only on rows that imported. The first _valid_ occurrence of an address wins, and the comparison uses the same normalisation as the validator. The partial index `(import_id, email_hash)` keeps the lookup to one index probe per row. An earlier set-based SQL pre-pass picked the first occurrence even when it was invalid (AUD-062). Before that was found, it also planned as a nested loop: 5.4 s for 5,000 rows (AUD-073).

### Segments (migration 0010)

`segments`: `name` (unique per organisation, case-insensitive, 1–80 characters), `description`, `definition jsonb` (checked to be an object; its shape is enforced by the shared Zod schema), `created_by_user_id` (set null when the user is deleted), and `last_count` / `last_counted_at`, a display cache only. Forced RLS with all four policies; segments may be deleted. At most 100 per organisation, enforced under `lockForLimit`.

Definitions are compiled to a WHERE clause on `contacts` at each use (ADR-0005). They reference audiences, tags and custom fields by id, without foreign keys, because the references live inside jsonb. Deleting a referenced row leaves the segment unusable until it is edited (400 `SEGMENT_INVALID`), never silently wider. The cached count is written only if `updated_at` still matches the definition that was counted. While a segment is evaluated, the audiences, tags and fields it names are locked `FOR SHARE`, so a concurrent delete cannot widen it mid-query.

### Email designs (migration 0011)

`email_designs`: `name` (1–80 characters; not unique, so copies can share a name), `document jsonb` (checked to be an object; its shape is enforced by the shared `emailDocumentSchema` on every write), `revision` (starts at 1, increases with every save; a save must name the current revision, ADR-0007), `created_by_user_id` and `updated_by_user_id` (set null when the user is deleted). Indexed by `(organisation_id, updated_at desc)` for the list. Forced RLS with all four policies; designs may be deleted. At most 500 per organisation, enforced under `lockForLimit`.

### Templates, version history, saved sections and brand kits (migration 0012, ADR-0008)

- `email_designs` gains `kind` (`design` | `template`, checked), `category` (null, or one of ten template categories and only on templates, checked) and `description` (≤ 300 characters). The list index is now `(organisation_id, kind, updated_at desc)`. Limits are per kind: 500 designs and 200 templates.
- `email_design_versions`: immutable snapshots of a design: `kind` (`auto` | `named` | `restore`), `label` (required exactly for named versions, ≤ 80 characters), `revision`, `document`, `created_by_user_id`, `created_at`. A composite foreign key `(organisation_id, design_id)` → `email_designs` (cascade) keeps a snapshot in its design's organisation. Indexed by `(organisation_id, design_id, created_at desc)`. RLS: SELECT, INSERT and DELETE only, so not even the owning organisation can rewrite history. Retention: newest 25 `auto`/`restore` snapshots per design (pruned on write); named versions are kept, at most 25.
- `email_sections`: `name` (1–60), `category` (checked list), `version` (latest), created and updated by and at; unique `(organisation_id, id)` for the composite key. At most 100 per organisation.
- `email_section_versions`: `(organisation_id, section_id)` → `email_sections` (cascade), `version`, `row` (jsonb, validated as one email row, ≤ 50 KB), unique `(section_id, version)`. RLS: SELECT, INSERT and DELETE only. The newest 30 versions are kept.
- `brand_kits`: `name` (1–60), `is_default`, `kit` (jsonb, validated by `brandKitSchema` on write and again on read), created and updated by and at. A partial unique index on `(organisation_id) where is_default` allows at most one default. At most 20 per organisation. Forced RLS with all four policies.

### Campaigns (migration 0013, ADR-0009)

- `email_designs.kind` also allows `campaign`: each campaign's private email. Design limits count per kind, so campaign emails count only against the campaign limit.
- `campaigns`: `name` (1–120), `status` (enum `campaign_status`: draft, scheduled, queued, sending, completed, paused, cancelled, failed), `design_id` (unique; composite foreign key `(organisation_id, design_id)` → `email_designs`, `ON DELETE RESTRICT`, so a campaign's email cannot be deleted under it), sender fields, `subject`, `audience_id` and `segment_id` (composite foreign keys with `ON DELETE SET NULL (audience_id)` / `(segment_id)`, which clear only that column and leave `organisation_id` intact; written by hand because Drizzle cannot express a column list), `exclude_audience_ids` and `exclude_segment_ids` (uuid arrays, at most 5 each, checked; ids are validated against the organisation on write and re-checked at send time), `scheduled_at`, `queued_at`, `cancelled_at`, `archived_at`, `recipient_count`, `failure_reason`, created and updated by and at. Unique `(organisation_id, id)`; indexed by `(organisation_id, updated_at desc)`. Forced RLS with all four policies. At most 2,000 per organisation, under `lockForLimit`.
- `campaign_recipients`: primary key `(campaign_id, contact_id)`; composite foreign keys to `campaigns` and `contacts` (both cascade); `status` checked to `pending` (slice 13 adds delivery states). Written once by a single `INSERT … SELECT` when a scheduled campaign is dispatched. RLS: SELECT, INSERT and DELETE.
- `campaign_test_sends`: one row per test request, for either a campaign (`campaign_id`) or a saved design or template (`design_id`, migration 0057; exactly one is set, and deleting it deletes the row), with the rendered HTML, text and merge data, the recipient user ids and status. Content is cleared once sent; rows older than 7 days are deleted by `app_purge_old_campaign_test_sends(batch)`. Forced RLS with all four policies.
- `test_send_usage` (migration 0058, AUD-614): how many test emails were asked for and when, for the hourly limit. Separate from `campaign_test_sends` so that deleting a campaign or design does not give its tests back. Forced RLS; the app role may only SELECT and INSERT. Rows a day old are deleted by `app_purge_old_campaign_test_sends`.

**Migration 0014** (review fixes) changes `campaigns_design_fk` to `ON DELETE NO ACTION` (checked at the end of the statement, so organisation deletion never depends on cascade order), allows test-send status `sending`, and adds `app_fail_stalled_campaigns(p_hours)` (`SECURITY DEFINER`, same constraints): campaigns still `scheduled` that many hours after their time become `failed` with a reason and an audit entry, skipping rows a dispatch holds.

**`app_purge_old_campaign_test_sends(p_batch)`** is `SECURITY DEFINER` (owner `mailora_owner`, `search_path = public, pg_temp`) because the hourly cleanup job runs without an organisation context. It marks test sends stalled for an hour (or failed with content left) as failed and clears their content, then deletes at most `p_batch` rows older than 7 days and returns the count; it reads nothing back. EXECUTE is revoked from PUBLIC and granted to `mailora_app`.

### Delivery (migration 0015, ADR-0010)

- `campaign_recipients` gains delivery state and a new identity primary key `id` (the old
  `(campaign_id, contact_id)` key becomes a unique index, used by the freeze's
  `ON CONFLICT DO NOTHING`). `contact_id` is nullable: the contact foreign key is now
  `ON DELETE SET NULL (contact_id)` (hand-written), so a deleted contact keeps its campaign
  results (AUD-145) and delivery skips it. Columns: `status` (checked: pending, sending, sent,
  failed, skipped), `failure` (checked list of codes), `attempts` (0–10), `next_attempt_at`,
  `claimed_at`, `sent_at`, `provider_message_id`, `delivered_at`, `bounced_at`, `bounce_type`
  (hard, soft), `complained_at`, `unsubscribed_at`. Indexes: `(campaign_id, status, id)` for
  claiming batches, the log and progress counts; partial, non-unique `(provider_message_id)` for
  provider events (not unique, so a provider repeating an id cannot make recording a batch fail).
  RLS now also has an UPDATE policy.
- `campaigns` gains `started_at`, `completed_at`, `paused_at` and `pause_reason` (set when
  delivery paused itself).
- `campaign_contents`: one row per campaign in delivery with the rendered HTML, text and merge
  data; primary key `campaign_id`, composite foreign key to `campaigns` (cascade). Deleted when
  delivery completes. Forced RLS (SELECT, INSERT, DELETE).
- `app_find_campaign_recipient(p_message_id)` (`SECURITY DEFINER`, same constraints as the other
  functions): for provider webhooks, which arrive without a tenant, returns the organisation,
  campaign and recipient ids of the one row with that provider message id, and nothing else.
- `app_campaigns_in_delivery(p_limit)` (`SECURITY DEFINER`): ids of campaigns `queued` or
  `sending`, for the hourly sweep that re-enqueues their delivery jobs.

### Sending domains (migration 0016, ADR-0011)

- `sending_domains`: `id`, `organisation_id`, `domain` (lower-case ASCII, IDN in punycode),
  `dkim_selector`, `dkim_public_key` (SPKI base64), `dkim_private_key_enc` (AES-256-GCM sealed
  PKCS#8, `v1.` format), `dkim_status`, `spf_status` / `spf_detail` / `spf_lookups`,
  `dmarc_status` / `dmarc_detail`, `provider_status` (default `pending`) / `provider_detail`
  (all checked lists), `verified_at` (first time ready), `last_checked_at`,
  `check_requested_at`, `created_by_user_id`, timestamps. Unique `(organisation_id, id)` and
  `(organisation_id, domain)`. An index on `domain` serves the cross-organisation "taken" check.
  Forced RLS (SELECT, INSERT, UPDATE, DELETE on the current organisation).
- `app_sending_domains_due(p_limit)` (`SECURITY DEFINER`): ids of domains due a check (never
  checked; not checked for 12 hours; unverified, under a week old and not checked for an hour),
  for the hourly sweep. Capped at 1,000.
- `app_sending_domain_taken(p_domain, p_organisation_id)` (`SECURITY DEFINER`): whether another
  organisation has that exact domain ready to send. Returns a boolean only.
- Deliverability indexes: partial `(organisation_id, sent_at)`, `(organisation_id, bounced_at)`,
  `(organisation_id, complained_at)` and `(organisation_id, unsubscribed_at)` on
  `campaign_recipients` where each is not null, and `(organisation_id, email_status)` on
  `contacts` where the status is not `active`.

### Engagement tracking and analytics (migration 0017, ADR-0012)

- `campaigns.track_opens`, `campaigns.track_clicks`: booleans, default true, editable while the
  campaign is a draft.
- `campaign_recipients` engagement columns:
  - `opened_at` and `human_opened_at`: first open of any kind, and first open by a person.
  - `clicked_at` and `human_clicked_at`: the same for clicks.
  - `open_count` and `click_count`: smallint counters, with a check constraint capping them at
    50 and 100.
  - Partial indexes on `(organisation_id, human_opened_at)` and
    `(organisation_id, human_clicked_at)`.
- `campaign_links`: `(campaign_id, idx)` primary key (idx 0–499), `organisation_id`, and `url`
  (8–2048 characters). Composite foreign key to the campaign, with cascade. Written at render
  time.
- `email_events`: append-only.
  - Columns: bigint id, organisation, campaign, `recipient_id` (cascade), `kind`
    (`open`/`click`), `link_idx` (clicks only, by check constraint), `agent`
    (`person`/`privacy_proxy`/`scanner`), `client`, `device`, `occurred_at`.
  - Indexes: `(campaign_id, kind, occurred_at)` and `recipient_id`.
  - It has no IP address or user agent column.
- `campaign_stats`: one row per campaign.
  - Integer counts: sent, delivered, failed, skipped, bounces, complaints, unsubscribes, opens
    and clicks (all, people, total).
  - jsonb columns: `links`, `devices`, `clients` and `timeline`.
  - `refreshed_at`.
- `org_daily_stats`: `(organisation_id, day)` primary key. Sends, deliveries, bounces,
  complaints, unsubscribes, people opening and people clicking, per UTC day.
- `analytics_dirty`: `campaign_id` primary key with `marked_at`. A campaign is marked by an open,
  a click, an SES event or an unsubscribe, with insert-if-absent.
- RLS policies:

  | Table                               | Policies                                                        |
  | ----------------------------------- | --------------------------------------------------------------- |
  | `campaign_links`                    | SELECT, INSERT                                                  |
  | `email_events`                      | SELECT (rows are written only by the function)                  |
  | `campaign_stats`, `org_daily_stats` | SELECT, INSERT, UPDATE                                          |
  | `analytics_dirty`                   | SELECT, INSERT (`ON CONFLICT` also needs SELECT), DELETE (0018) |

- `SECURITY DEFINER` functions (owner `mailora_owner`, pinned `search_path`, EXECUTE only for
  `mailora_app`):
  - `app_record_email_event(org, campaign, recipient, kind, link_idx, agent, client, device)`:
    locks the recipient, applies the 10-second scanner rule and the caps, records the event and
    marks the campaign dirty. It returns the link to redirect to, `''` for an open, or NULL.
  - `app_dirty_campaigns(limit)` (0018, replacing 0017's `app_take_dirty_campaigns`): lists marks
    oldest first. The rollup deletes each organisation's marks inside the transaction that
    refreshes it.
  - `app_campaigns_for_rollup(limit)`: campaigns that are queued, sending or paused, completed in
    the last 2 hours, or started without stats.
- Migration 0018 adds a partial index on `campaign_recipients (organisation_id, delivered_at)`
  for the daily rollup.
- `audience_memberships` partial indexes on `(organisation_id, subscribed_at)` and
  `(organisation_id, unsubscribed_at)` serve subscriber growth.

### Automations (migration 0019, ADR-0013)

- `consent_source` gains `automation`.
- `automations`:
  - Columns: uuid id, organisation, `name`, `audience_id` (composite foreign key, SET NULL on the column), `status` (`draft`/`active`/`paused`), `trigger` and `graph` (the draft, jsonb), `published_trigger` and `published_graph` (what contacts follow), `reentry` (`once`/`repeat`), `revision`, `webhook_secret_enc` (sealed with `DATA_ENCRYPTION_KEY`), `date_swept_on` (the date sweep's last UTC day), `activity_watermark` (campaign-activity triggers), `activated_at`, created and updated by and at.
  - Unique `(organisation_id, id)` for composite keys.
- `automation_runs`: one row per contact per entry.
  - Columns: bigint id, organisation, automation (cascade), contact (cascade), `status` (`active`/`waiting`/`completed`/`exited`/`failed`/`cancelled`), `node_id`, `wake_at` (also the 60 s lease while a webhook is called), `attempts`, `reason` (≤ 300 characters), `entered_at`, `finished_at`. A check keeps `finished_at` null exactly while the run is live.
  - Partial unique index `(automation_id, contact_id) WHERE status IN ('active','waiting')`: one live run per contact.
  - For the dashboard's automation activity (migration 0041, ADR-0024): `automation_runs_org_entered_idx (organisation_id, entered_at, automation_id, status)` (index-only scans), the partial `automation_runs_org_finished_idx (organisation_id, finished_at, status) WHERE finished_at IS NOT NULL`, and `automation_run_counts_organisation_idx (organisation_id)`.
  - Indexes: due runs `(automation_id, wake_at, id)` (partial, live runs only; was `(wake_at)` until migration 0020), `(automation_id, id desc)` for the history list, `(automation_id, contact_id, entered_at)` for re-entry, and `(organisation_id, contact_id)`.
- `automation_run_steps`: append-only history, kept 90 days after its run finishes. `app_purge_automation_steps(days, batch)` (`SECURITY DEFINER`, migration 0038; never under 90 days, at most 10,000 runs a call) walks finished runs in order through `automation_runs_finished_idx (finished_at, id) WHERE finished_at IS NOT NULL` from the position kept in `automation_step_retention` (one row; no access for `mailora_app`) and deletes their steps without lowering the per-step totals (AUD-202).
  - Columns: bigint id, organisation, automation, run (cascade), `node_id`, `node_type`, `outcome` (`done`/`skipped`/`waiting`/`retrying`/`failed`), `detail` (≤ 300 characters), `occurred_at`.
- `automation_run_counts` (automation, status → n) and `automation_node_counts` (automation, step → `current` live runs, `done` history rows done or skipped), migration 0021 (AUD-213):
  - kept exact by statement-level triggers on `automation_runs` (insert, update, delete) and `automation_run_steps` (insert, delete), using transition tables so a bulk enrolment is one aggregated upsert; the trigger functions are `SECURITY DEFINER` (owner, pinned `search_path`) and skip automations already deleted (cascades);
  - forced RLS with a SELECT policy only; `mailora_app` has SELECT and no write privileges;
  - the automation list and builder read these instead of counting runs and history.
- `campaigns`:
  - `kind` (`regular`/`automation`, check constraint);
  - `automation_id` (composite foreign key, SET NULL on the column); the check `campaigns_automation_kind` ties `kind` to it;
  - `automation_retired_at`;
  - index `(organisation_id, automation_id)`.
- `campaign_recipients.run_id`, and `node_id` (the automation step that queued it; migration 0020). The old unique `(campaign_id, contact_id)` becomes partial (`WHERE run_id IS NULL`), and `(campaign_id, run_id) WHERE run_id IS NOT NULL` is added.
- RLS policies:

  | Table                  | Policies                                    |
  | ---------------------- | ------------------------------------------- |
  | `automations`          | SELECT, INSERT, UPDATE, DELETE              |
  | `automation_runs`      | SELECT, INSERT, UPDATE, DELETE              |
  | `automation_run_steps` | SELECT, INSERT (history is never rewritten) |

- `SECURITY DEFINER` functions (owner `mailora_owner`, pinned `search_path`, EXECUTE only for `mailora_app`):
  - `app_due_automation_runs(limit)`: `(organisation_id, run_id)` of due runs of active automations: at most 25 per automation and per organisation, organisations interleaved, oldest first within each (replaced in migration 0020). The worker then claims each inside its organisation with `FOR UPDATE SKIP LOCKED`.
  - `app_swept_automations(after, limit)`: active automations with a campaign-activity trigger, or a date trigger not yet swept today (UTC), after `after` by id, at most `limit` (≤ 1,000) a page (replaced in migration 0020).
  - `app_campaigns_in_delivery` and `app_campaigns_for_rollup` are replaced. They include automation emails only when they have pending or sending recipients, or missing stats, so idle automation emails cost nothing.

Worst-case version storage is 50 snapshots × 200 KB per design before TOAST compression; realistic designs need 1–2 MB each. Byte quotas per organisation come with plans.

**Credential and token functions (migration 0005).** Both are `SECURITY DEFINER`, owned by `mailora_owner`, with `search_path = public, pg_temp`. EXECUTE is revoked from PUBLIC and granted to `mailora_app`.

- `app_credentials_for_email(email)` returns one `(user_id, password_hash)` row for an exact email. It is used only by login.
- `app_invitation_by_token_hash(hash)` returns one invitation with its organisation and inviter names. It lets an invitee who has no organisation context reach the invitation.

When adding a column to `users`, also add it to the column grant in `scripts/setup-local-db.sh` and in a migration. The startup check refuses production if `password_hash` becomes selectable.

### Forms and landing pages (migration 0022, ADR-0014)

- `forms`: uuid id, organisation, `public_id` (16 base62 characters, unique across organisations, used in embed codes and page URLs), `name`, `kind` (`embedded`/`popup`/`landing`), `status` (`draft`/`published`), `audience_id` (composite foreign key, SET NULL on the column; publishing needs one), `tag_ids` (uuid[]), `fields`, `content`, `style`, `popup` (jsonb, validated by the shared `formInputSchema`), `allowed_domains` (text[]), `revision`, `published_at`, created and updated by and at. Unique `(organisation_id, id)`.
- `form_confirmations`: double opt-in. uuid id, organisation, `form_id` (SET NULL on the column: a confirmation outlives its form), contact and audience (composite foreign keys, cascade), `form_name` and `consent_text` (copied, the consent evidence), `token_hash` (SHA-256 hex, unique, set by the worker when it sends), `sent_at`, `confirmed_at`, `expires_at` (7 days). Indexed by `(organisation_id, contact_id, audience_id, created_at desc)` for the 24-hour email cooldown (per contact, whichever audience, AUD-217), and by `expires_at`.
- `form_daily_stats`: `(form_id, day)` primary key, organisation, `views`, `submissions`, `new_contacts`, `confirmations`; upserted at each event; cascade with the form.
- All three: forced RLS with the usual four policies.
- `SECURITY DEFINER` functions (pinned `search_path`, EXECUTE for `mailora_app` only): `app_public_form(public_id)` returns the organisation and form ids of a **published** form only; `app_form_confirmation_by_token(token_hash)` returns the organisation and confirmation ids; `app_purge_old_form_confirmations(batch)` deletes rows a day after they expired or were confirmed, and earlier days' address counts (hourly cleanup).
- `form_confirmation_limits` (migration 0023, AUD-217): not tenant data. `(email_hash, day)` primary key and a `sent` count of confirmation emails per address per UTC day across all organisations; the address is kept only as its SHA-256 hash. Forced RLS with no policies and no privileges for `mailora_app`: only `app_claim_form_confirmation(email_hash, max)` (`SECURITY DEFINER`) counts, returning false once the address has had `max` today.
- Contact history: form events use the existing kinds (`created`, `updated`, `pending`, `subscribed`, `tags_changed`) with source `form` and the form's id, name and consent text in `metadata`.

### Public API, webhooks and e-commerce events (migration 0024, ADR-0015)

- `api_keys`: uuid id, organisation, `name`, `prefix` (the 8 characters after `mlr_`, shown in lists), `key_hash` (SHA-256 hex of the whole key, unique; the key itself is never stored), `scopes` (text[], each one of `contacts:read`, `contacts:write`, `campaigns:read`, `events:write`, checked), `created_by`, `created_at`, `last_used_at` (updated at most once a minute), `expires_at`, `revoked_at`. Unique `(organisation_id, id)`; index `(organisation_id, created_at desc)`. RLS: select, insert, update (no delete: revoked keys stay for the record). At most 25 active keys per organisation, counted under a lock.
- `api_request_logs`: bigint id, organisation, key (composite foreign key, cascade), `method`, `route` (the route **pattern**, never the URL with its ids or query values), `status`, `error_code`, `duration_ms`, `ip_address`, `occurred_at`. No request or response bodies. Index `api_request_logs_org_idx (organisation_id, id desc)` for the log page (id cursor) and `occurred_at` for the purge. RLS: select, insert.
- `webhook_endpoints`: uuid id, organisation, `url` (https), `description`, `events` (text[]), `secret_enc` (the signing secret sealed with AES-256-GCM under `DATA_ENCRYPTION_KEY`, context `webhook-endpoint:{org}:{id}`), `status` (`active`/`disabled`), `disabled_reason`, `consecutive_failures`, `last_success_at`, created by and at. At most 10 per organisation. RLS: all four policies.
- `webhook_deliveries`: the outbox. bigint id, organisation, endpoint (composite foreign key, cascade), `event_id` (uuid, the same for every endpoint and for resends; sent as `Mailora-Webhook-Id` and the idempotency key), `event_type`, `payload` (jsonb), `status` (`pending`/`succeeded`/`failed`), `attempts`, `next_attempt_at` (not null exactly while pending, checked), `response_status`, `error`, `last_attempt_at`, `created_at`. Rows are written in the same transaction as the change they describe. Indexes: due `(endpoint_id, next_attempt_at, id) WHERE status = 'pending'`, and `(endpoint_id, id desc)` for the log. RLS: select, insert, update. Migration 0038: `contact_id` (the contact in `data.contact.id`, no foreign key; backfilled; copied by resends), index `webhook_deliveries_contact_idx (organisation_id, contact_id)`, `app_erased_webhook_payload(payload, contact)` (keeps only the contact's id and sets `data.erased`), used when a contact is deleted, and the trigger `webhook_deliveries_erase_contact_deleted`, which erases a `contact.deleted` payload when it leaves `pending` (AUD-234). Updates touching many deliveries (erasure, an endpoint turned off) lock them in id order.
- `commerce_events`: bigint id, organisation, contact (composite foreign key, cascade), `type` (`order_placed`/`cart_abandoned`), `external_id`, `occurred_at`, `currency` (3 upper-case letters), `total_minor` (bigint, minor units), `items` (jsonb, at most 50), `url`, `attributed_campaign_id` (composite foreign key with SET NULL on the column), `created_at`. Unique `(organisation_id, type, external_id)`: a repeated event is answered with the first one. Indexes for revenue by period and by campaign. RLS: select, insert.
- Migration 0025 (independent review): `contacts_org_updated_idx (organisation_id, updated_at, id)` for `updatedSince` (AUD-240); `webhook_deliveries_endpoint_created_idx (endpoint_id, created_at)` for the endpoint list's 24-hour counts (AUD-248); statement-level `AFTER` triggers with transition tables on `audience_memberships` (insert, update, delete) and `contact_tags` (insert, delete) that set `contacts.updated_at` for the contacts involved (AUD-239). They run as the caller, so RLS applies; removals touch a contact only while the audience or tag still exists, so deleting a whole audience or tag does not rewrite its members; rows already touched in the transaction are skipped. The purge now also removes deliveries still pending after the retention period (AUD-241).
- Migration 0028 (slice 21b, load tests): the three touch functions update the changed contacts one by one through the primary key instead of joining the transition table to `contacts` in one statement. On a large first import the planner's statistics still described a small organisation and it walked the organisation's existing contacts for every batch (2.8 s per 500-row batch near 100,000 contacts, growing with the square of the import). A primary-key lookup is chosen whatever the statistics say; the 100,000-row import on a fresh database went from 90 s to 55 s. Same rows and condition, still as the caller under RLS (AUD-333); rows are locked in key order (AUD-347).
- Migration 0029 (slice 21b, load tests): the 16 descending indexes are rebuilt as plain `DESC` (NULLS FIRST), the order `ORDER BY ... DESC` asks for. Built `DESC NULLS LAST` (Drizzle's `.desc()`), they never matched, so every list sorted all of the organisation's rows for one page. Declare descending index columns as `.desc().nullsFirst()`; a schema test in `tenancy.test.ts` fails on any `DESC NULLS LAST` index (AUD-334). The migrator runs all pending migrations in one transaction and holds every lock until it commits, so 0029 builds the new indexes under temporary names first (blocking writes to those tables, not reads), then drops the old ones and renames at the end, so reads wait only for that last moment; `lock_timeout` 10 s makes it fail cleanly rather than queue behind a long transaction (AUD-340). 0.8 s in all on 120,000 contacts.
- `SECURITY DEFINER` functions (pinned `search_path`, EXECUTE for `mailora_app` only): `app_api_key_by_hash(hash)` returns the organisation, key id and scopes of a key that is not revoked or expired, in an active organisation; `app_due_webhook_deliveries(limit)` lists due deliveries of active endpoints, at most 10 per endpoint and per organisation, interleaved, at most 500; `app_purge_integration_logs(days, batch)` deletes request logs and finished deliveries older than 30 days (hourly cleanup).

### Billing and plan limits (migration 0026, ADR-0016)

- `plans`: the plan catalogue as data (no limit is hard-coded): `key` (`free`, `starter`, `professional`, `business`, `enterprise`), `name`, `price_minor` (ZAR cents, VAT included), `currency`, `limits` (jsonb, checked by `planLimitsSchema`; `null` means unlimited, `0` not included), `self_serve`, `sort_order`, `paystack_plan_code` (set by `billing:sync-plans`). Not tenant data: the app role may only SELECT; prices change by migration or by the owner role.
- `organisation_subscriptions`: one row per organisation (RLS): `plan_key`, `status` (`active`, `non_renewing`, `past_due`, `cancelled`), `provider` (`paystack`, `fake`, `manual`), customer, subscription and email-token codes (the email token sealed), `current_period_end`, `grace_until`, `pending_plan_key` (a downgrade at period end), `pending_subscription_code`, `pending_email_token`, `checkout_paid_at` (adoption looks only at subscriptions made since), `change_started_at` (one plan change at a time), `last_synced_at` (the tick takes the oldest first). Index on customer code, not unique: Paystack reuses a customer per email. Unique partial indexes on (provider, subscription code) and (provider, pending code).
- `organisation_api_usage`: (organisation, `period`) with `requests`, apart from the email counter so API calls never wait on a delivery transaction (AUD-261).
- `organisation_usage`: (organisation, `period`) with `emails_sent`, `warned` and `notify` (text[] of `limit:level` keys; a warning is recorded once per period and taken by the billing tick).
- `organisation_billing_profiles`: legal name, address, VAT number and billing email for invoices.
- `billing_checkouts`: uuid id, organisation, `reference` (`mlr-` + 24 hex, unique), plan, amount, status (`pending`, `completed`, `failed`), `failure_reason` (`mismatch:<field>`, `expired`, `superseded`; only `expired` can still complete), the paying user. Completed only after the provider confirms the reference, amount, currency, organisation, plan and customer.
- `billing_invoices`: uuid id, organisation, `number` (`MLR-` + 6 digits from `billing_invoice_number_seq` through `app_next_invoice_number`), plan, period, net, VAT and total in minor units, status, reference, and seller and buyer **as they were** when issued (jsonb). The app role has no UPDATE or DELETE: invoices are never changed.
- `billing_events`: provider webhooks, kept once by `key` (SHA-256 of the raw body), with type, payload, error, `attempts` and `next_attempt_at` (events matching no organisation yet are retried for a day). No table privileges for the app role: written and read only through definer functions, purged after 90 days.
- `campaigns.pause_cause`: `plan_limit` when delivery paused for the monthly email limit (resumed by the billing tick when there is room), cleared by a manual pause or resume; `campaigns.plan_checked_at` moves campaigns still over the limit to the back of the tick's list.
- `SECURITY DEFINER` functions (pinned `search_path`, EXECUTE for `mailora_app` only): `app_record_billing_event`, `app_billing_event`, `app_finish_billing_event`, `app_billing_org_by_reference`, `app_billing_org_by_codes` (subscription code first; by customer, the organisation on the charged plan whose period ends nearest the charge), `app_billing_subscription_holder`, `app_defer_billing_event`, `app_billing_events_due`, `app_expire_billing_checkouts`, `app_next_invoice_number`, `app_billing_subscriptions_due` (including paid rows without a code; ordered by `last_synced_at`), `app_plan_paused_campaigns` (ordered by `plan_checked_at`), `app_purge_billing_events`, `app_take_usage_notices` (`FOR UPDATE SKIP LOCKED`).
- Test and E2E databases add a trigger (`test/unlimited-plan.ts`) giving each new organisation a manual Enterprise subscription unless its name starts with `Free plan`, so older suites are not limited. It is never in a migration.

### Super-admin portal and monitoring (migration 0027, ADR-0017)

- `platform_admins`: `user_id` (primary key), `totp_secret` (bytea, the raw TOTP secret; read only inside `app_admin_session_open`), `last_totp_step` (replay guard), `code_failures` and `code_failures_since` (5 wrong codes per 15 minutes, updated under a row lock), `granted_at`, `note`, `revoked_at`. No privilege for `mailora_app`; RLS enabled with no policy. Backups contain the secrets (AUD-302).
- `admin_sessions`: `id` (SHA-256 of the cookie token), `user_id`, `session_id` (the ordinary session it was opened from), `last_seen_at`, `expires_at` (30 idle minutes), `absolute_expires_at` (8 hours), `ip_address` (inet), `user_agent`. Same protection as `platform_admins`.
- `platform_settings`: `key` (`maintenance`, `announcement`, `signups`), `value` jsonb, `updated_by`, `updated_at`. The app may read; only `app_admin_update_setting` writes.
- `worker_heartbeats`: one row per worker process (`id` host:pid, `version`, `started_at`, `last_seen_at`, memory); upserted every 30 s, deleted on a clean stop, purged after a day.
- `platform_errors`: `source` (`api`, `worker`, `billing`), `code`, `message` (fixed text from the code, never request data), `route`, `organisation_id`, `occurred_at` (indexed). Insert-only for the app, at most 60 a minute per process, purged after 14 days. Exempt from forced RLS (no tenant data, AUD-278).
- `platform_alert_state`: `key` (`<warning>:<level>`), `last_sent_at`: an alert is emailed at most every 6 hours per warning and level, claimed in the transaction that queues the email.
- `organisations.status`: not writable by the app (`UPDATE` granted on `name`, `slug`, `updated_at` only); set by `app_admin_set_organisation_status`.
- `campaign_recipients_sent_at_idx`: partial index on `sent_at` where it is set, for the sending counts of the overview and the monitor.
- `users.locked_at`: column `SELECT` for the app, no `UPDATE` (column grants); set by `app_admin_set_user_lock`.
- `audit_logs_insert` policy: `is_platform_action = false` for every app insert (AUD-023).
- pgcrypto (`CREATE EXTENSION IF NOT EXISTS pgcrypto`) for `hmac`.
- `SECURITY DEFINER` functions: `admin_session_check`, `admin_audit`, `admin_audit_user` and `admin_hotp` (internal, not executable by the app; the session check needs the transaction settings `mailora.admin_session`, and reads `mailora.admin_activity` and `mailora.client_ip`); `app_admin_session_open` (checks the code: `ok`, `invalid`, `used`, `throttled`), `_touch`, `_close`, `app_admin_is_admin`; reads `app_admin_overview`, `_organisations`, `_organisation`, `_users`, `_audit`, `_errors`, `_sending`; changes `app_admin_set_organisation_status`, `_assign_plan`, `_set_user_lock`, `_end_user_sessions`, `_update_plan`, `_update_setting`, `_release_domain`; for the worker `app_platform_admin_recipients`, `app_platform_error_count`, `app_platform_sending_health`, `app_purge_platform`. `app_due_automation_runs` and `app_due_webhook_deliveries` now join active organisations only.

### Real email from a staging server (migration 0056, ADR-0038)

- `live_email_windows`: `opened_by`, `reason`, `opened_at`, `expires_at` (a check allows 24 hours at most), `closed_at`, `closed_by`, `sent_count`, `failed_count`, `last_failure` (a short code). No privilege for `mailora_app`; RLS enabled with no policy.
- `SECURITY DEFINER` functions: `admin_code_check` (internal: an authenticator code outside sign-in, by the rules of `app_admin_session_open`), `app_admin_live_email_open` (`ok`, `invalid`, `used`, `throttled`), `_close`, `app_admin_live_email` (status), and for the worker `app_live_email_window` (the open window or null, by the database's clock) and `app_live_email_result` (counts a copy).

## RLS policies

Defined in `apps/api/drizzle/0001_row_level_security.sql`. Context comes from
`app_current_org_id()` and `app_current_user_id()`, which read transaction-local settings.

- `memberships`: SELECT where `organisation_id = current org OR user_id = current user`; INSERT/UPDATE/DELETE within current org only.
- `organisations`: SELECT current org or orgs the current user belongs to; INSERT/UPDATE current org only.
- `audit_logs`: SELECT current org; INSERT current org or `NULL` org.

> Because `memberships` SELECT also exposes the caller's own memberships in other organisations,
> queries listing an organisation's members must also filter by `organisation_id` explicitly.

## Job queue schema

`pgboss` (pg-boss 12.42.2, schema version 49) is installed by migration `0003_job_queue.sql`. It is
infrastructure, not tenant data: job payloads must carry only ids (never personal data), and
handlers re-read data under `withTenant`.

## Conventions for new tables

1. Tenant-owned tables: `organisation_id uuid not null references organisations on delete cascade`, plus a composite index leading with `organisation_id`.
2. Add RLS policies in the same release (`drizzle-kit generate --custom`).
3. `timestamptz` everywhere; UUID primary keys for externally visible ids; `bigint identity` for high-volume append-only tables.
4. Large-table listing uses keyset pagination on `(organisation_id, created_at, id)`. The cursor carries `created_at::text` so microsecond precision survives the round trip (a JavaScript `Date` keeps only milliseconds).
5. Migrations must be backward compatible with the previous app version (expand → migrate → contract).
6. Links between tenant tables use composite foreign keys on `(organisation_id, id)`.
7. Check the plan of any set-based `UPDATE … FROM (subquery)` under RLS with realistic row counts. A nested loop over a subquery is quadratic (AUD-073).

### Image library (migration 0036, ADR-0022)

- `images`: `storage_key` (unique; `xx/<32 base62>.jpg|png|gif`, checked), `name` (1–120), `alt` (≤ 300), `content_type` (`image/jpeg`, `image/png`, `image/gif`), `width`, `height`, `bytes` (bigint, the optimised size), `sha256` (unique per organisation: the same image is stored once), `source` (`upload`, `import`), `source_url`, `created_by_user_id` (set null when the user goes), created and updated at; index `(organisation_id, created_at desc, id desc)` for the list. Forced RLS with all four policies; the app may insert, select and delete, and update only `name`, `alt` and `updated_at` (column grants).
- `storage_deletions`: keys of files to delete (`storage_key`, `queued_at`, `attempts`, `next_attempt_at`, `last_error`). Filled by the statement-level trigger `images_queue_file_deletion` (`SECURITY DEFINER`) on every image delete, including an organisation's cascade. No privilege for the app; the worker uses `app_storage_deletions_take(limit)` (10-minute lease, `SKIP LOCKED`), `app_storage_deletion_done(ids)` and `app_storage_deletion_failed(id, error)` (backoff up to a day, `infinity` after 20 attempts). Migration 0037: the take function drops a key that has an image row again instead of handing it out; `app_storage_orphans_queue(keys)` queues keys (well-formed only, at most 1,000 a call) that no image row has and are not queued yet, for the worker's daily sweep; index `storage_deletions_key_idx`.
- `plans.limits.imageStorageMb`: set by the migration (Free 100, Starter 1,000, Professional 5,000, Business 20,000, Enterprise none, other plans 1,000).

### Shared limits and account security (migration 0039, ADR-0023)

- `rate_limit_windows`: **unlogged**; `scope` (≤ 40 characters), `key_hash` (bytea, SHA-256 made by the process, ≤ 64 bytes), `window_start`, `count`; primary key `(scope, key_hash, window_start)`, index `window_start`. RLS enabled and forced with no policies, and no privileges for `mailora_app`: it counts only through `app_rate_take(scope, key_hash, max, window_seconds)` (one hit in a clock-aligned fixed window; a refused hit is not counted), `app_rate_is_over` and `app_purge_rate_limit_windows()` (hourly, windows older than 2 hours), all `SECURITY DEFINER`. Not in the Drizzle schema (Drizzle cannot express `UNLOGGED`).
- `app_purge_finished_invitations(batch)` (`SECURITY DEFINER`, hourly): deletes invitations accepted, revoked or expired more than 30 days ago, at most 10,000 a call (AUD-037).
- `organisations.require_mfa` (boolean, default false): members without two-factor sign-in are refused the organisation's data (AUD-400). `mailora_app` may update this column, as it may `name` and `slug`.
- `user_token_purpose` gains `email_change_undo` (the link sent to the previous address, 7 days, AUD-387).
- `app_admin_users` returns `mfa_enabled` as well.
- Migration 0040: `app_mfa_clear_for_undo(user)` (`SECURITY DEFINER`) turns off two-factor sign-in turned on from 24 hours before the change being undone onwards. It works only in the transaction that has just used an undo link for that user (the link's `used_at` is that transaction's `now()`), so the application cannot call it to turn two-factor off at will. Undo links (`user_tokens`, purpose `email_change_undo`) are dated at their change (`created_at`), and links for earlier changes are kept when a later one is issued.

### Background exports (migration 0042, ADR-0025)

- `data_exports`: `requested_by` (the person; cascade), `kind` (`contacts`, `campaign_activity`, `audit`), `params` (jsonb: the filters or the campaign, nothing else), `status` (`queued`, `running`, `ready`, `failed`, `expired`), `file_name` (`^[a-z0-9-]{1,100}[.]csv$`), `storage_key` (unique; `xx/<32 base62>.csv`), `row_count`, `byte_size`, `error` (≤ 300), created, started, finished and expiry times. A ready row has a key and an expiry, and no other row has either (check). Indexes `(organisation_id, requested_by, created_at desc)` for the list and a partial index on `expires_at` where ready. Forced RLS with all four policies on `organisation_id = app_current_org_id() AND requested_by = app_current_user_id()`: an export is its requester's alone. The app may select, insert and delete, and update only the build columns (status, key, counts, error, times) and `params`, from which the worker removes the contacts search text once the build ends (leaving `searched: true`).
- `app_expire_exports(limit)` (`SECURITY DEFINER`, hourly): ready exports past their expiry become `expired` with no key, and their keys are returned for the worker to delete the files. `app_purge_old_exports(days)` fails builds still running 75 minutes after they started and exports waiting a day (dropping their search text), and deletes failed and expired rows older than the given days (at least 7; the worker passes 30).

### DKIM key rotation (migrations 0053 and 0054, ADR-0035)

- `sending_domains` gains a rotation in progress: `dkim_next_selector`, `dkim_next_public_key`, `dkim_next_private_key_enc` (sealed with the same row context as the current key), `dkim_next_status` and `dkim_rotation_requested_at`, all set or none (check `sending_domains_dkim_next`, which also requires a valid selector different from the current one); and the last rotation: `dkim_previous_selector` and `dkim_rotated_at`, both or neither (check `sending_domains_dkim_previous`).
- Migration 0054 replaces `app_organisations_with_old_seals` (same signature, grants kept) so data key rotation covers the new sealed column, and `app_sending_domains_due` so a domain is checked hourly for the first week of a rotation.

### Data key rotation (migration 0052, ADR-0034)

- `app_organisations_with_old_seals(prefix, after)` (`SECURITY DEFINER`, granted to `mailora_app`; refuses anything but a `v2.<key id>.` prefix): in id order after `after`, the ids of organisations holding a sealed value (`sending_domains.dkim_private_key_enc`, `automations.webhook_secret_enc`, `webhook_endpoints.secret_enc`, `organisation_subscriptions.provider_authorization_enc`) that does not start with the current key's prefix. Ids only; the values are read under each organisation's tenant context.

### Countries (migration 0051, ADR-0033)

- `email_events.country`: the ISO country of a person's address, null otherwise; the check `email_events_country` allows only two capital letters, and only when `agent = 'person'`. The address itself is never stored.
- `campaign_stats.countries` (jsonb, default `{}`): distinct people per country.
- `app_record_email_event` takes the country as an optional ninth argument (default null, so the previous release's eight-argument calls still work) and keeps it only for a person. The check is added `NOT VALID`: every existing row has no country, and validating would scan the table under an exclusive lock.

### SES MAIL FROM (migration 0050, ADR-0032)

- `sending_domains.mail_from_domain`, `mail_from_mx`, `mail_from_status` (`pending` or `verified`, checked) and `mail_from_spf_found` (null until looked up); all null with an SMTP relay: the custom MAIL FROM domain set on the SES identity, the MX host its record points at, SES's status (it looks up only the MX), and Mailora's own lookup of its SPF record. Written by the worker's domain check.

### Bounce mailbox (migration 0049, ADR-0031)

- `contacts.soft_bounce_sent_at` (timestamptz): when the last counted soft-bounced message was sent; a message sent after it that drew no report within 3 days counts as delivered. No contact trigger fires on it.
- `app_find_campaign_recipient_by_id(bigint)`: SECURITY DEFINER, executable by `mailora_app` only. It finds a sent recipient by id, the id a verified bounce address names, before the organisation is known, and returns ids only.

### Soft-bounce limit (migration 0048, ADR-0030)

- `organisations.soft_bounce_limit` (smallint, 2–10 or null, checked; default 3), updatable by `mailora_app` through a column grant.
- `contacts.soft_bounces` (smallint, default 0): soft bounces since the last delivery. No contact trigger fires on it.

### RSS campaigns (migration 0047, ADR-0029)

- `campaigns.kind` gains `rss`. `campaigns.rss` (jsonb: feed, frequency, weekday, hour, time zone, posts per email; validated by the API), `rss_since` (when it started: posts dated before are not sent), `rss_next_check_at` (also the lease while a check runs), `rss_last_checked_at` (the last successful read), `rss_last_error` (at most 500 characters, checked) and `rss_seen` (text[], ids of posts already handled, at most 500, checked).
- `campaigns.rss_parent_id` on an issue (a regular campaign): foreign key `campaigns_rss_parent_fk` on `(organisation_id, rss_parent_id)` to `campaigns (organisation_id, id)`, `ON DELETE SET NULL (rss_parent_id)` so removing an RSS campaign's row (the app archives started ones) keeps its issues. Partial index `campaigns_org_rss_parent_idx` where set.
- Partial index `campaigns_rss_due_idx` on `rss_next_check_at` where `kind = 'rss' and status = 'sending'`, used by the SECURITY DEFINER function `app_due_rss_campaigns(limit)` (active organisations only, ids only, executable by `mailora_app`, revoked from PUBLIC).

### Transactional emails (migration 0045, ADR-0028)

- `campaigns.kind` gains `transactional`; `campaigns.data_fields` (text[], at most 20, checked) are the keys each request may fill in.
- `campaign_recipients.transactional` (boolean): one row per request, so the unique `(campaign_id, contact_id)` index now also excludes these rows. `data` (jsonb, at most 64 KB, checked) holds the request's values until the message is settled, then null. `idempotency_key` (text) with a unique index on `(campaign_id, idempotency_key)` where set.
- `api_keys_scopes` allows `transactional:send` (up to five scopes).
- Migration 0046: trigger `campaign_recipients_clear_data` (function `app_clear_recipient_data`) clears `data` when `contact_id` is set to null, which the foreign key does when a contact is deleted.
- `campaigns.pause_cause` may also be `content` (a transactional email that could not be rendered).

### A/B tests (migration 0043, ADR-0027)

- `campaigns.ab_test` (jsonb: versions after A, test share, metric, wait), `ab_decide_at` (set when the sample has gone: then plus the wait), `ab_decided_at`, `ab_winner` (0–2, checked), `ab_winner_by_person` (boolean), `ab_results` (jsonb, migration 0044: the sample's figures when the winner was chosen).
- `campaign_recipients.variant` (0–2 or null, checked) and `ab_sample` (boolean): the sample's rows keep their version and the flag, so the result stays that of the sample. `status` gains `held` (waiting for the winner); once it is chosen, delivery claims held rows in batches and sets the winning version as it does.

## Planned entities

Provider configs. Each
is designed in its roadmap slice.
