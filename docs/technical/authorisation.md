# Authorisation

What a signed-in person may do depends on their **role in the organisation** they are working in.
One module defines it, `packages/shared/src/permissions.ts`: the API enforces it on every
organisation route, and the web app reads the same module only to hide what a role cannot use.

## Roles

| Role               | For                                                                       |
| ------------------ | ------------------------------------------------------------------------- |
| Organisation Owner | Everything, including billing and deleting the organisation               |
| Administrator      | Everything except billing changes and deleting the organisation           |
| Marketing Manager  | Contacts, imports, exports, campaigns, automations; sees integrations     |
| Campaign Manager   | Designs, templates and campaigns, including sending                       |
| Designer           | Designs and templates                                                     |
| Analyst            | Read everything that is read-only, export contacts, see integrations      |
| Read-only User     | Read contacts, designs, campaigns, automations, analytics, deliverability |

The full table of 24 permissions by role is generated from the code in the
[API reference](./api-reference.md#roles-and-permissions).

Some actions need two permissions: publishing or resuming an automation also needs
`campaigns:send`, because it starts sending; editing a campaign's email needs `campaigns:write` as
well as `templates:write`.

## Who can assign which role

`canAssignRole` in the same module: an owner can assign any role, including owner; an
administrator can assign any role except owner. Nobody can change their own role, and an
organisation always keeps at least one owner (the last owner cannot leave, be removed or be
demoted).

## Where it is enforced

```mermaid
flowchart LR
  R[Route handler] --> S["inActiveOrganisation(db, auth, permission, fn)"]
  S --> T[BEGIN; set tenant context]
  T --> M[Re-read membership and role<br/>and organisation status]
  M -->|no membership, suspended,<br/>or missing permission| X[403 / 404, nothing done]
  M -->|allowed| F[fn runs in the same transaction]
```

- **API:** `lib/organisation-scope.ts`. The membership is read inside the same transaction as the
  work, so there is no window between the check and the change. A foreign organisation's id gets
  the same answer as one that does not exist.
- **Database:** row-level security means that even a route that forgot its check could only see
  the active organisation's rows ([Multi-tenancy](./multi-tenancy.md)).
- **Web app:** `useCan(permission)` hides buttons and pages; it is never a security boundary.

## Other principals

| Principal           | How it is authorised                                                                                                                                                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| API key             | Scopes chosen when the key is created (for example `contacts:write`), checked per route; see [API](./api.md)                                                                                                                                                 |
| Super-administrator | A separate capability, not an organisation role: listed in `platform_admins`, needs a TOTP code, and every action is a definer function that checks the admin session and writes an audit row ([ADR-0017](../adr/0017-super-admin-portal-and-monitoring.md)) |
| Worker              | Runs as the application role; each job sets the tenant context of the organisation it works for                                                                                                                                                              |
| Public visitor      | Only the public form, unsubscribe and tracking endpoints, each limited to what its signed token or public id allows                                                                                                                                          |

Every change that matters is written to `audit_logs` in the same transaction, with the actor, the
organisation and what changed. The application role can insert audit rows but not change or
delete them.
