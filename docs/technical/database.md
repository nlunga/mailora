# Database

One PostgreSQL 18 database holds every organisation's data, the sessions and the job queues. The
schema is defined in TypeScript (`apps/api/src/db/schema/index.ts`, Drizzle) and changed only by
migrations in `apps/api/drizzle/`. The full design notes, migration by migration, are in
[Database design](../DATABASE_DESIGN.md); this page is the map.

## Roles

| Role            | Used by                        | Can                                                                                                        |
| --------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `mailora_owner` | Migrations, backups, admin CLI | Owns the schema; `BYPASSRLS` (needed by `pg_dump`); never used by the running app                          |
| `mailora_app`   | API and worker                 | Reads and writes rows only (no DDL), cannot bypass row-level security; narrower grants on sensitive tables |
| `postgres`      | Database container only        | Superuser, for maintenance by hand                                                                         |

The API refuses to start in production if its connection could bypass row-level security
(`db/role-check.ts`). Passwords, admin tables and other sensitive data are readable only through
`SECURITY DEFINER` functions that return exactly what is needed; for example the app role cannot
select `users.password_hash`, and sign-in uses `app_credentials_for_email`.

## Tenancy at a glance

Of 61 tables, 51 have row-level security **enabled and forced**: the 50 that carry
`organisation_id`, and `organisations` itself. A query with no tenant context sees none of their
rows ([Multi-tenancy](./multi-tenancy.md)). The rest are
global and deliberately small: `users`, `sessions` and `user_tokens` (accounts belong to people,
not organisations), `plans`, the platform tables (`platform_settings`, `platform_errors`,
`platform_alert_state`, `worker_heartbeats`) and the super-admin tables (`platform_admins`,
`admin_sessions`, which have row-level security but are reached only through definer functions).

## Entities and relationships

Every tenant table also references `organisations`; those links are left out below for clarity.
Composite foreign keys `(organisation_id, id)` stop a row from pointing at another organisation's
row even if the application had a bug.

### Accounts and organisations

```mermaid
erDiagram
  users ||--o{ sessions : "signs in with"
  users ||--o{ user_tokens : "verification, reset"
  users ||--o{ memberships : "belongs through"
  organisations ||--o{ memberships : has
  organisations ||--o{ invitations : sends
  organisations ||--o| organisation_subscriptions : "is on a plan"
  plans ||--o{ organisation_subscriptions : ""
  organisations ||--o{ billing_invoices : ""
  organisations ||--o{ audit_logs : records
  users ||--o| platform_admins : "may be"
  platform_admins ||--o{ admin_sessions : ""
```

### Contacts

```mermaid
erDiagram
  contacts ||--o{ audience_memberships : "subscribed to"
  audiences ||--o{ audience_memberships : ""
  contacts ||--o{ contact_tags : ""
  tags ||--o{ contact_tags : ""
  contacts ||--o{ contact_events : "history and consent"
  contact_imports ||--o{ contact_import_rows : "staged rows"
  segments }o--|| organisations : "saved filters"
  custom_fields }o--|| organisations : "typed fields"
  suppressed_addresses }o--|| organisations : "hashed addresses"
```

- `contacts.email_status`: `active`, `bounced` or `suppressed`, for the address as a whole.
- `audience_memberships.status`: `subscribed`, `unsubscribed` or `pending` (double opt-in), per
  audience. Someone is sent email only if both allow it.
- `suppressed_addresses` stores a hash of the address, so it survives the contact's deletion and
  a re-import cannot bring them back.

### Email designs and campaigns

```mermaid
erDiagram
  email_designs ||--o{ email_design_versions : "history"
  email_sections ||--o{ email_section_versions : ""
  brand_kits }o--|| organisations : ""
  images }o--|| organisations : "image library"
  email_designs ||--o| campaigns : "owned copy"
  audiences ||--o{ campaigns : "sent to"
  segments |o--o{ campaigns : "narrowed by"
  campaigns ||--o| campaign_contents : "frozen email"
  campaigns ||--o{ campaign_recipients : "frozen list"
  contacts ||--o{ campaign_recipients : ""
  campaigns ||--o{ campaign_links : "tracked links"
  campaign_recipients ||--o{ email_events : "opens, clicks, bounces"
  campaigns ||--o| campaign_stats : "rolled up"
  campaigns ||--o{ campaign_test_sends : ""
  email_designs ||--o{ campaign_test_sends : ""
  organisations ||--o{ test_send_usage : ""
  sending_domains }o--|| organisations : "DKIM keys"
```

### Automations, forms, integrations

```mermaid
erDiagram
  audiences ||--o{ automations : ""
  automations ||--o{ automation_runs : ""
  contacts ||--o{ automation_runs : ""
  automation_runs ||--o{ automation_run_steps : "history"
  automations ||--o{ campaigns : "send-email steps"
  audiences ||--o{ forms : ""
  forms ||--o{ form_confirmations : "double opt-in"
  forms ||--o{ form_daily_stats : ""
  api_keys ||--o{ api_request_logs : ""
  webhook_endpoints ||--o{ webhook_deliveries : "outbox"
  contacts ||--o{ commerce_events : "orders, carts"
  campaigns |o--o{ commerce_events : "attributed"
```

## Keys, pages and counts

- **Ids** are UUIDs generated by PostgreSQL (`gen_random_uuid()`); high-volume logs and events use
  identity columns.
- **Lists page by key**, never by offset: `(created_at, id) < (cursor)` against an index in the same
  order, so the hundredth page costs what the first does. Descending index columns are declared
  `.desc().nullsFirst()` to match `ORDER BY … DESC`; a schema test fails otherwise (AUD-334).
- **Counts that screens need often** (automation runs by status, people at each step, campaign and
  daily statistics) are kept in small tables by triggers or by the analytics roll-up, so a page
  never scans history.
- **Statement timeout:** every API connection has one (`DB_STATEMENT_TIMEOUT_MS`, 15 s by default);
  segment counts use a shorter one.

## Functions

Logic that must work across tenants, or that guards sensitive data, lives in SQL functions named
`app_*`, mostly `SECURITY DEFINER` with a fixed `search_path` and execute granted only to the
application role. Examples:

| Function                               | Purpose                                                             |
| -------------------------------------- | ------------------------------------------------------------------- |
| `app_credentials_for_email`            | Sign-in: the password hash for one address, nothing else            |
| `app_api_key_by_hash`                  | Resolve an API key to its organisation and scopes                   |
| `app_due_automation_runs`              | Due runs across organisations, interleaved, for the worker          |
| `app_due_webhook_deliveries`           | Due webhook deliveries across organisations                         |
| `app_sending_domains_due`              | Domains due a DNS check                                             |
| `app_sending_domain_taken`             | Whether another organisation already uses a domain (a boolean only) |
| `app_admin_*`                          | Every super-admin action, checked and audited in the database       |
| `app_touch_contacts_from_*` (triggers) | Mark contacts changed when their subscriptions or tags change       |

## Migrations

- Applied by the one-shot `migrate` service in production (`node dist/db/migrate.js`), or
  `npm run db:migrate` in development, as `mailora_owner`. All pending migrations run in one
  transaction: they apply completely or not at all.
- Generated migrations come from schema changes (`npm run db:generate`); policies, grants,
  functions and triggers are custom SQL migrations.
- The pg-boss queue schema is installed and upgraded by migrations too; the worker never changes
  the schema at run time.
- A migration that rebuilds indexes builds the new ones first and swaps them in at the end, with a
  lock timeout, so reads are not blocked while it runs (migration 0029).

Migration history and the reason for each: [Database design](../DATABASE_DESIGN.md).
