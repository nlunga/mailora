# Multi-tenancy

Many organisations share one database. Two independent layers keep each one's data apart
([ADR-0003](../adr/0003-tenant-isolation-with-rls.md)):

1. **The application** scopes every query to the active organisation explicitly.
2. **PostgreSQL row-level security** (RLS) hides every other organisation's rows even if a query
   forgets.

## How a transaction is scoped

```mermaid
sequenceDiagram
  participant H as Handler or job
  participant T as db/tenant.ts
  participant P as PostgreSQL (role mailora_app)
  H->>T: withTenant(db, { organisationId, userId }, fn)
  T->>P: BEGIN
  T->>P: set_config('app.org_id', org, true)<br/>set_config('app.user_id', user, true)
  T->>H: fn(tx)
  H->>P: SELECT … FROM contacts WHERE organisation_id = $1
  Note over P: policy: organisation_id = app_current_org_id()
  H->>T: done
  T->>P: COMMIT (settings end with the transaction)
```

- The settings are **transaction-local** (`set_config(…, true)`), so a pooled connection can never
  carry one organisation's context into the next request. A test checks this.
- With **no context**, the policies match nothing: a forgotten `withTenant` returns empty results
  rather than everyone's data.
- RLS is **forced** on all 54 tenant tables (it applies to the table owner too), and the
  application connects as `mailora_app`, which cannot bypass it. The API refuses to start in
  production if its role could (`db/role-check.ts`).
- **Composite foreign keys** `(organisation_id, id)` mean a row cannot reference another
  organisation's row: the database refuses the insert.

## Entry points

| Code                                             | Used by                                                                                                                                        |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `inActiveOrganisation(db, auth, permission, fn)` | Web app routes: scope, membership, organisation status and permission in one transaction                                                       |
| `inApiScope`                                     | Public API routes: the key's organisation and scope                                                                                            |
| `withTenant(db, ctx, fn)` / `setTenantContext`   | Worker jobs and other code paths that know the organisation                                                                                    |
| `SECURITY DEFINER` functions (`app_*`)           | The few places that must look across organisations: resolving a form's public id, an API key's hash, due runs and deliveries, domain ownership |

Definer functions return only what the caller needs (often a boolean or an id), have a fixed
`search_path`, and are executable only by the application role. Work they find is then done inside
the right tenant scope; for example the automation tick gets due run ids across organisations,
then claims each run in its own organisation's transaction.

## The web app

The active organisation is part of the session. Query keys for organisation data start with
`['organisation', id, …]`, and switching organisation discards every non-session query, so a
screen never shows the previous organisation's data.

## What is shared across organisations

User accounts (one person may belong to several organisations), sessions, plans and the platform
tables. A sending domain can be ready in only one organisation at a time
(`app_sending_domain_taken`), because with Amazon SES one identity serves the whole platform.

## Tests

`apps/api/test/tenancy.test.ts` covers the isolation directly: no rows without context, only the
scoped organisation's rows, refused cross-organisation writes even by id, no context leaking
between pooled transactions, and that the application role cannot bypass RLS. Every other
integration test runs as the same restricted role, so the policies are exercised everywhere.
