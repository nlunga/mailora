# ADR-0017: Super-admin portal and resource monitoring

- **Status:** Accepted, implemented in slice 20; revised the same day after the independent review (database-side codes, idle rules, suspension and billing, reasons on every change)
- **Date:** 2026-12-26
- **Brief:** §16 (super-admin portal: organisations, users, plans, suspension, audit, global settings, server resources, queues, workers, database, email provider, errors and warnings), §2.9 (resource monitoring and alerting), §3 (security: least privilege, audit, no tenant data leakage). Folds in AUD-023 (forgeable platform audit rows), AUD-173 (domain release) and platform alerting for billing errors.

## Context

Mailora runs many organisations on one database whose application role (`mailora_app`) is bound by forced row-level security. Until now nothing could act across organisations: no one could suspend an abusive sender, change a plan by hand, lock a compromised account, release a domain stuck with a previous owner (AUD-173), see whether the worker is alive, or know that the disk is filling. Any such power is the most dangerous code in the product: one bug there reaches every tenant.

The owner's choices (2026-12-26):

| Question            | Answer                                                                                       |
| ------------------- | -------------------------------------------------------------------------------------------- |
| How admins are made | A command-line tool, run with the database owner's credentials. No web path can create one.  |
| Second factor       | TOTP required on every entry to the portal; the admin session ends after 30 idle minutes.    |
| Tenant data         | Metadata only: counts, plan, members, domains. Never contacts, email content or submissions. |
| Where it lives      | `/admin` in the same web app, `/api/admin/*` in the same API.                                |

## Decision

### The application role cannot act as an administrator

- `platform_admins` and `admin_sessions` grant nothing to `mailora_app`, and have row-level security enabled with no policy, so even a stray grant shows no rows. They are not forced, so the owner-run functions are unaffected.
- Every admin read and write is a `SECURITY DEFINER` function `app_admin_*(p_token, …)` owned by the migration role. Each one first calls `admin_session_check(token)` and records changes with `admin_audit(…)`. These two, and `admin_audit_user` and `admin_hotp`, are internal: revoked from PUBLIC and from `mailora_app` (the local default privileges grant EXECUTE on new functions, so the revoke is explicit, tested, and checked at startup).
- **Request context.** The API calls every admin function in a transaction that first sets three settings with `set_config(…, true)`: `mailora.admin_session` (the request's ordinary session id), `mailora.client_ip` (the request's address) and `mailora.admin_activity` (`user` or `background`). `admin_session_check` accepts a token only together with the ordinary session it was opened from, so the token alone is useless even to code running as the app role, and `admin_audit` records the request's address rather than the one the session opened from.
- `organisations.status` is not writable by the app (column grants on `name`, `slug`, `updated_at` only): only `app_admin_set_organisation_status` suspends.
- A function refuses with `RAISE EXCEPTION 'admin:CODE'`; `mapAdminError` turns the code into an HTTP answer.
- `users.locked_at` is readable by the app but not writable (column grants). The startup role check refuses to run in production if the app role can write it or reach the admin tables.
- **AUD-023:** the `audit_logs` insert policy now requires `is_platform_action = false`, so only the definer functions write platform actions.

### Making an administrator

`npm run admin -w @mailora/api -- grant EMAIL [--note TEXT]` (also `list`, `reset-totp EMAIL`, `revoke EMAIL`). It connects with `DATABASE_MIGRATION_URL` only, creates a TOTP secret, stores its raw bytes in `platform_admins.totp_secret`, prints the secret and an `otpauth://` URI once, and audits `admin.granted`, `admin.totp_reset` or `admin.revoked` with `via: cli`. The user must already have a verified account.

**Where the secret lives.** The secret never leaves the database after the CLI writes it: the code is checked inside `app_admin_session_open` with pgcrypto (`admin_hotp`: HMAC-SHA1 of the step, RFC 4226 truncation, verified against the RFC's test vectors and against the TypeScript reference in `lib/totp.ts`). The first design sealed the secret with `DATA_ENCRYPTION_KEY` and had the API fetch and check it; the independent review showed that this let anyone with the app role's database access read the secrets, or skip the code and open a session for any administrator. Now the app role can only submit a code. The secret is stored unsealed, readable only by the owner role: database backups contain it, so they must be protected like the owner's credentials (accepted; `reset-totp` replaces a secret).

### Entering the portal

1. The person signs in to Mailora as usual (password, ordinary session).
2. `/admin` asks for a six-digit code. `POST /api/admin/session` passes it to `app_admin_session_open`, which checks it in the database (RFC 6238, SHA-1, 30-second step, one step of drift either way) and answers `ok`, `invalid`, `used` or `throttled`. The accepted step is stored, so a code works once. Five wrong codes in 15 minutes per administrator, counted on the administrator's row under a row lock (so a parallel burst cannot exceed it, and the count is shared by every API process), then 429 even for the right code until the window passes. A non-administrator gets the same answer as a wrong code. Failures are audited as `admin.code_failed` (a platform action; a replay with `replayed: true`).
3. A separate cookie, `mailora_admin` (`__Host-mailora_admin` in production; httpOnly, SameSite=Strict), carries a random token stored as a SHA-256 hash in `admin_sessions`, tied to the user and to the ordinary session it was opened from. It ends after 30 idle minutes, 8 hours at most, on "Leave admin", on sign-out, when the ordinary session ends, when the admin is revoked or the user locked.
4. `requireAdmin` checks the admin session, then that its user and its ordinary session are the request's own: a stolen admin cookie is useless with any other session, even the same person's other browser. The database refuses it too, before touching anything, so a stolen cookie cannot even keep the victim's admin session alive.
5. **Idle time counts what the person does.** Only requests marked as user activity extend the 30 minutes. The portal sends `x-mailora-idle: 1` on requests made after a minute without a click or key press (pages refreshing themselves), and `GET /api/admin/session` (which the customer app also calls) never extends it. A monitoring page left open therefore ends after 30 minutes, as chosen. When it ends, the portal discards the admin data it holds and asks for a code.

Non-admins get the ordinary "Page not found" at `/admin`, and `GET /api/admin/session` answers `isAdmin: false`, so the portal's existence tells them nothing more than the bundle does.

### What administrators can do (all audited, a reason required for every change)

| Area          | Actions                                                                                                                                                                                                            |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Overview      | Counts of organisations, users, contacts (estimate), subscriptions; resource warnings; sending in the last 24 hours                                                                                                |
| Monitoring    | Host memory, disk, load; database connections and size; the API process; queues; workers; email provider; failed jobs; server errors (refreshed every 15 s)                                                        |
| Organisations | List and search; view metadata (each view audited); suspend and reactivate; assign a plan by hand (not over a live Paystack subscription); release a domain that does not verify and has not for 30 days (AUD-173) |
| Users         | List and search; lock and unlock (never an administrator or oneself; locking ends every session); sign out everywhere                                                                                              |
| Plans         | Name, price, sold in the app, limits (blank is unlimited). A new price clears the Paystack plan code until `billing:sync-plans` runs                                                                               |
| Settings      | Maintenance mode and message, an announcement above every page, sign-ups open or closed                                                                                                                            |
| Audit log     | Every audit row across organisations, newest first, filtered by organisation or administrator actions only                                                                                                         |

**What is audited.** Every change, with its reason (at least 3 characters), including plan edits and settings. Of the reads: each organisation opened, the first page of an organisation search when a search term is given, every first page of the user list (with its search term, since it shows email addresses), and the first page of the audit log (recorded after the read, so it appears on the next one). Overview, monitoring, sending and error pages are not audited: they show no tenant's records. Search terms escape `%`, `_` and `\`, so a search matches literally.

### Effects outside the portal

- **Suspension** keeps every row. Members get 403 `ORGANISATION_SUSPENDED` and a notice naming the organisation; API keys stop; public forms answer 404; campaign delivery pauses with `pause_cause = 'suspended'`; automation runs and webhook deliveries are left out of their ticks. Unsubscribes and tracking keep working.
- **Suspension and billing.** Members cannot open a suspended organisation, so they could not cancel a Paystack subscription themselves. Suspending therefore stops a live Paystack renewal through the ordinary cancel path (the plan lasts to the end of its paid period); the answer says whether it did (`renewal_stopped`), found nothing to stop (`none`), or could not reach Paystack (`failed`, with a prompt to stop it in the Paystack dashboard). After reactivation the owner can undo it with "Keep my plan" on the Billing page. A hand-assigned plan is untouched.
- **Reactivation** resumes paused campaigns, and waiting automation runs carry on from where they were (late). It does not replay what fell due meanwhile: webhook deliveries due during the suspension are marked failed ("Not sent: the organisation was suspended when this was due."), and date or campaign-activity automations do not enrol for the days and activity that passed (the sweep advances past them without starting runs).
- **API keys** are the organisation's, not a person's: locking a user does not stop keys they created. Revoke them in the organisation, or suspend it.
- **A locked user** cannot sign in (403 `ACCOUNT_LOCKED`, said only after the right password) and no session of theirs is accepted.
- **Maintenance:** non-GET `/api/*` answers 503 `MAINTENANCE` with `Retry-After: 300`, except `/api/admin/*`, sign-in and sign-out, and the cookieless paths (provider webhooks, unsubscribe, public forms). Sending carries on. The web app shows the message on every page.
- **Sign-ups closed:** registration answers 403 `SIGNUPS_CLOSED`; invitations still work.
- Settings are read through a 10-second cache (`app.platformSettings`), so a change takes effect within 10 seconds on every API process.

### Monitoring and alerting

- `collectSnapshot` reads the host (`os`, `MemAvailable` on Linux, `statfs(MONITOR_DISK_PATH)`), the database (`pg_stat_activity` against `max_connections`; size estimated from `pg_class.relpages`, because `pg_database_size` took seconds), the pool, pg-boss's per-queue counters, failed jobs in the last hour, worker heartbeats, sending health and the server error count.
- The worker writes a heartbeat every 30 seconds (and removes it on a clean stop). `GET /api/health/worker` answers 503 when none is fresh, for an external uptime monitor.
- Server errors (500s and errors that billing logs) are kept in `platform_errors` with the error code, the route and a fixed message from the code (never request data), at most 60 a minute per process, for 14 days.
- Database connections: the total is every backend; "busy" counts only Mailora's own role, because PostgreSQL hides other roles' state without `pg_read_all_stats`.
- `/api/health/worker` is limited to 60 requests a minute per address.
- Thresholds (`THRESHOLDS` in `monitoring.ts`):

| Key              | Warning                                  | Critical              |
| ---------------- | ---------------------------------------- | --------------------- |
| memory           | under 15% available                      | under 5%              |
| disk             | over 85% used                            | over 95%              |
| cpu              | 5-minute load over 2 per CPU             |                       |
| db_connections   | over 80% of `max_connections`            | 95% or more           |
| queue_backlog    | oldest waiting job over 15 minutes       |                       |
| failed_jobs      | any job failed for good in the last hour |                       |
| worker_down      |                                          | no heartbeat in 120 s |
| server_errors    | any in the last hour                     |                       |
| email_bounces    | hard bounces over 5% (200+ sent in 24 h) |                       |
| email_complaints | complaints over 0.1% (200+ sent in 24 h) |                       |

- The `platform.monitor` job runs every 5 minutes: it collects a snapshot, purges old platform rows, and emails every active, verified, unlocked administrator about warnings not sent in the last 6 hours (`platform_alert_state`, one slot per warning and level). A warning that turns critical is sent at once; a critical one sent recently covers the same warning at the lower level. The slots are claimed in the transaction that queues the email, so a failed send does not silence a warning for 6 hours, and the per-administrator emails are queued together in one transaction. The email has the messages only, no tenant data.
- **`worker_down` cannot be emailed by the worker that is down.** The warning shows in the portal; an external uptime monitor on `/api/health/worker` is required in production (see the deployment strategy).

## Consequences

- An administrator's power sits in about twenty SQL functions with one entry check, which the tests call directly as the app role to prove that nothing else works, including opening a session without a code.
- The announcement is public: `/api/platform/status` serves it to anyone, signed in or not. The settings page says so.
- Losing an authenticator needs someone with the database owner's credentials (`reset-totp`); there are no backup codes. Accepted: there are few administrators, and each has a known operator.
- The portal reads metadata only. Support work that needs a tenant's contacts or emails is out of scope; it would need the tenant's consent and a separate, time-limited design.
- Monitoring describes the host the API runs on. With several API hosts, each shows its own; the database, queues and workers are shared. A hosted metrics service can replace it later without changing the warnings.
- On macOS, Node's free memory leaves out reclaimable cache, so a development Mac shows little free memory and a critical warning; production Linux reads `MemAvailable` (AUD-277).

## Alternatives considered

- **A separate admin app or domain:** stronger isolation of the bundle, at the cost of a second deployment and auth stack. The definer functions and the second factor give the isolation that matters, on the server.
- **An `is_admin` flag on users, checked in TypeScript:** one forgotten check would expose everything, and the app role could grant itself the flag. Rejected.
- **Impersonation ("log in as"):** rejected with the owner's choice of metadata only.
- **Email or SMS codes:** weaker than TOTP and dependent on the very delivery path an incident may break.
