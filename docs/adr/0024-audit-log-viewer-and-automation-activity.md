# ADR-0024: The organisation's audit log, and automation activity on the dashboard

- **Status:** Accepted, implemented 2026-12-27
- **Date:** 2026-12-27
- **Brief:** §7 (dashboard: "Automation activity"), §3 and the data list ("Audit logs").

## Context

`audit_logs` has recorded who did what in each organisation since slice 1, in the same transaction
as the change. Only platform administrators could read it, in the portal (ADR-0017). Owners and
admins had no way to see what their own team did. The permission `audit:read` was defined for
owners and admins from the start, but no route used it.

The dashboard showed campaigns and recent activity, but nothing about automations: whether
contacts were going through them, finishing or failing.

## Decision

### The audit log inside an organisation

- `GET /api/organisation/audit` needs `audit:read` (owners and admins). It reads through the
  ordinary application role, so the row-level security policy on `audit_logs`
  (`organisation_id = app_current_org_id()`) applies. The route also filters on the organisation,
  so the existing index on `(organisation_id, created_at)` is used.
- Newest first, 50 entries a page (at most 100), keyset paging on `(created_at, id)`. The cursor
  carries `created_at` as PostgreSQL printed it, so microseconds survive, and the id is checked as
  a bigint (`BIGINT_ID` in `lib/pagination.ts`). A tampered cursor is a 400 `INVALID_CURSOR`.
- Filters: a **category** (groups of action prefixes in `packages/shared/src/audit.ts`), a
  **member**, and **from** and **to** dates. Dates are whole UTC days, turned into times with
  `at time zone 'UTC'`, so the database session's time zone does not matter. They must be real
  days (`2026-02-31` is a 400, not rolled over) and at most 366 days apart. In LIKE patterns, `_`
  is escaped so it is matched literally.
- Each entry has a label in words. An action Mailora has no label for reads from its name
  (`customer.thing_done` → "Customer thing done"), so a new action never shows a raw code.
- **Mailora staff actions** are the rows written by the admin portal (`is_platform_action`, or an
  action named `admin.*`). They are shown as "Mailora staff". The administrator's identity, their
  reason, the recorded details and the address are **not** returned: the reason is an internal note
  for Mailora. Filtering by a member never matches a staff action, even when that administrator is
  also a member.
- Each entry says what kind of actor did it (`actorKind`):
  - **member**: a current member, with their name and email;
  - **former member**: someone no longer in the organisation, shown as "A former member" with no
    name or email. Their details come from their live account, so showing them would tell the old
    organisation about later changes to their name or email;
  - **staff**: see above;
  - **API key**: the row names an `apiKeyId`, shown with the key's name;
  - **outside**: no member but an address, such as a public form, an unsubscribe link, or an API
    call whose row does not name the key;
  - **system**: no member and no address: Mailora by itself (a campaign finishing, a webhook
    turned off), shown as "Mailora (automatic)".
- Only rows with the organisation's id are listed. Account events (sign-in, password, email and
  two-factor changes) are recorded with no organisation, because they belong to the person, so
  they are not in any organisation's log. Platform administrators still see them in the portal.
- Entries are kept as long as the organisation exists; deleting the organisation deletes them.
- The web page is **Settings → Audit log** (`/app/settings/audit`), in the navigation only for those
  with `audit:read`. The filters live in the address, so a filtered view can be shared. Details
  show only plain values (text, numbers, yes or no, short lists), at most eight, each cut at 120
  characters.

### Automation activity on the dashboard

- `GET /api/analytics/overview` gains `automations`:
  - **current** and **previous** period: runs that **entered** in the period, and runs that
    **finished** in it, by how they finished (completed, exited early, failed). A run that entered
    in one period and finished in the next counts in each for what happened there.
  - **inProgress**: contacts in a run now, from `automation_run_counts` (kept by triggers,
    AUD-213), so `automation_runs` is never scanned.
  - **top**: the five automations most contacts entered in the period, each with those contacts'
    completions and its live emails' sends, people who opened and people who clicked since it was
    published (from `campaign_stats`).
- Indexes (migration 0041):
  - `automation_runs (organisation_id, entered_at, automation_id, status)`, so the period count
    and the busiest-automations query are index-only scans;
  - a partial `automation_runs (organisation_id, finished_at, status) WHERE finished_at IS NOT NULL`;
  - `automation_run_counts (organisation_id)`, for the contacts in a run now.
- Recent activity now includes automations being published, paused and resumed, linked to the
  automation.

## Options considered

- **A separate audit export instead of a page.** Rejected for now: background exports are a later
  slice; the page answers "who did this?" without a file.
- **Showing staff actions in full.** Rejected: the reason is written for Mailora's own records, and
  administrators' names are not the customer's business. Hiding the rows entirely was also
  rejected: a customer should be able to see that Mailora suspended them or viewed their account.
- **Showing former members by name.** Considered first, and the review (AUD-469) changed it. Names
  come from the live account, so a former member's later name or email would reach an
  organisation they left. A copy of the name taken when each row is written would allow names to
  be shown, but no existing row has one. That can follow if owners need it.
- **Automation figures from rollups.** Not needed yet: the two indexed counts and the counts table
  keep the query small. A daily rollup like `org_daily_stats` can follow if it becomes slow.

## Consequences

- Owners and admins can answer "who deleted this?" or "who changed this role?" themselves.
- The audit log is now visible to customers, so a new audit action needs a label in
  `packages/shared/src/audit.ts`. Without one, its name is shown in words. Its metadata must be
  fit for the organisation's owners and admins to read.
- The security matrix's snapshot ignores only the victim's own CSV-export rows
  (`contacts.exported`, `campaign.activity_exported`), which its own snapshot reads record. Any
  other new row fails the check.
