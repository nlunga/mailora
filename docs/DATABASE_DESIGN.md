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

| Table           | Tenant-owned                                | RLS                                                               | Key constraints / indexes                                                                                         |
| --------------- | ------------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `users`         | no (global identity)                        | no                                                                | `users_email_key` unique; `users_email_lowercase_check`                                                           |
| `organisations` | yes (is the tenant)                         | enabled + forced                                                  | `organisations_slug_key` unique; no DELETE policy                                                                 |
| `memberships`   | yes                                         | enabled + forced                                                  | unique `(organisation_id, user_id)`; index `user_id`                                                              |
| `sessions`      | no (user-owned, accessed by hashed id only) | no                                                                | index `user_id`, `expires_at`                                                                                     |
| `audit_logs`    | yes (nullable for user-level events)        | enabled + forced; no UPDATE/DELETE policies (append-only for app) | index `(organisation_id, created_at)`, `actor_user_id`                                                            |
| `user_tokens`   | no (user-owned, looked up by hash only)     | no                                                                | unique `token_hash`; index `(user_id, purpose)`, `expires_at`; purpose enum `email_verification`/`password_reset` |
| `invitations`   | yes                                         | enabled + forced (select/insert/update/delete by `app.org_id`)    | unique `token_hash`; partial unique `(organisation_id, email)` while pending; lowercase email check               |

**Credential and token functions (migration 0005).** Both are `SECURITY DEFINER`, owned by `mailora_owner`, with `search_path = public, pg_temp`. EXECUTE is revoked from PUBLIC and granted to `mailora_app`.

- `app_credentials_for_email(email)` returns one `(user_id, password_hash)` row for an exact email. It is used only by login.
- `app_invitation_by_token_hash(hash)` returns one invitation with its organisation and inviter names. It lets an invitee who has no organisation context reach the invitation.

When adding a column to `users`, also add it to the column grant in `scripts/setup-local-db.sh` and in a migration. The startup check refuses production if `password_hash` becomes selectable.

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
4. Large-table listing uses keyset pagination on `(organisation_id, created_at, id)`.
5. Migrations must be backward compatible with the previous app version (expand → migrate → contract).

## Planned entities

Contacts, audiences, segments, tags, consent records, contact activities, campaigns,
campaign_recipients, templates and versions, email documents, brand kits, reusable blocks,
automations/nodes/executions, sending domains, provider configs, delivery events, analytics
aggregates, API keys, integrations, billing, invitations, user tokens (verification/reset). Each
is designed in its roadmap slice.
