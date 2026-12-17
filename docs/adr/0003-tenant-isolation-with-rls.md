# ADR-0003: Tenant isolation with application scoping plus PostgreSQL row-level security

- **Status:** Accepted, implemented
- **Date:** 2026-12-17

## Context

Every organisation's contacts, campaigns and analytics must be isolated (brief §4, §19). A single
missed `WHERE organisation_id = …` in application code is a cross-tenant data breach. The brief
asks for isolation "at the backend and database levels".

## Options considered

1. Application-level filtering only. Simple, but one mistake leaks data.
2. Schema or database per tenant. Strong isolation, but migrations and connection counts grow with tenants. Unsuitable for a small VPS.
3. **Shared tables + RLS + application filtering.** Defence in depth with one schema.

## Decision

- Tenant-owned tables carry `organisation_id` and have RLS **enabled and forced**.
- The API connects as `mailora_app`: `NOSUPERUSER NOBYPASSRLS`, DML-only grants.
- Each tenant-scoped unit of work runs in a transaction that first calls
  `set_config('app.org_id', …, true)` and `set_config('app.user_id', …, true)`
  (`apps/api/src/db/tenant.ts`). `is_local = true` means the setting dies with the transaction, so
  pooled connections cannot leak context. A test covers this.
- With no context, policies return no tenant rows.
- Application code still filters by organisation explicitly. RLS is the backstop, not the only check.
- The schema-owner role `mailora_owner` runs migrations and backups and has `BYPASSRLS`, because
  `pg_dump` requires it. It is never given to the application runtime. The API refuses to start in
  production if its own role is a superuser or can bypass RLS (`apps/api/src/db/role-check.ts`).
- Platform super-administration (a later phase) will use a separate, audited mechanism, not a
  bypass inside the customer API.

## Consequences

- Every new tenant table needs a policy migration. The code-review checklist includes this.
- Policies that reference other tables (e.g. `organisations_select` reads `memberships`) must avoid recursion. Currently, `memberships` policies do not reference `organisations`.
- Verified by tests in `apps/api/test/tenancy.test.ts`. A mutation check (disabling RLS) made exactly the four DB-level tests fail, confirming they exercise the policies.
