# Project Status

_Last updated: 2026-12-26_

|                               |                                                                                                                                                       |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Canonical repository          | `https://github.com/nlunga/mailora.git`                                                                                                               |
| Local checkout                | `/Users/innocent/Development/ReactJS/mailora`, Git initialised in place                                                                               |
| Branch / last verified commit | `main` / `6b7cc1e` (slices 1–19, pushed)                                                                                                              |
| Current phase                 | Slices 1–20 delivered (… billing and plan limits, super-admin portal and resource monitoring); slice 20 uncommitted, independently reviewed and fixed |

## Implemented and verified

- Registration (user + first organisation as owner), login, logout, `/me`.
- Server-side sessions: hashed tokens, rotation on login and registration, 14-day idle and 30-day absolute expiry.
- Organisation create, list and switch; team members list.
- RBAC model (7 roles × 24 permissions) with server-side enforcement helper.
- Tenant isolation: explicit scoping + forced PostgreSQL RLS + restricted DB role + production startup guard.
- CSRF origin check, per-IP and per-account login throttling, safe trusted-proxy configuration, audit log.
- Web: design tokens and UI primitives, sign-in/registration, responsive app shell with organisation switcher, overview, team, new-organisation pages.
- Background jobs: pg-boss schema installed by migration; worker process (`npm run dev:worker`, `node apps/api/dist/worker.js`) running as the restricted DB role; hourly purge of expired sessions and used/expired one-time tokens.
- Platform email (slice 5): SMTP transport (MailHog/Mailpit locally; any SMTP provider in production, TLS required), queued through pg-boss with id-only payloads; HTML + text templates.
- Email verification (banner + resend), password reset (signs out everywhere; change notice), invitations (email link, role assignment via `canAssignRole`, resend/revoke, accept signed in or with a new account), member role changes, removal and leaving with a last-owner guarantee.
- Password hashes no longer readable by the app role (AUD-022); the startup check refuses production if that drifts.
- Contacts and audiences (slice 6): audiences with counts by subscriber state; contacts with typed custom fields, tags, per-audience subscription status and address suppression; append-only history including consent; keyset-paged list with search and filters; bulk actions (up to 500); consent attestation for manual subscribes; unsubscribes permanent for team actions; hashed per-organisation suppression list that survives deletion. Members list paginated (AUD-011).
- CSV import and export (slice 7):
  - Import: streamed upload (comma, semicolon, tab or pipe; size, row, column and cell limits) into RLS-protected staging; column mapping with suggested targets and a preview checked by the shared validator; background import in batches of 500 that can resume after a failure or be cancelled; duplicate and invalid rows reported in a downloadable problem CSV.
  - Import rules: existing memberships are never changed, listed addresses come back suppressed, and subscribed imports need consent attestation.
  - Retention: raw rows are cleared on import and purged after 7 days; stalled imports are failed hourly.
  - Export: streamed CSV of the filtered contact list, with formula neutralising, audited.
- Segments (slice 8): saved filters (groups of conditions on email, names, email status, audience and status, tags, date added and custom fields), compiled to parameterised SQL at each use (ADR-0005); builder with a live count and sample; the Contacts list and export filter by segment; segments naming deleted audiences, tags or fields are refused, never widened.
- Email document model and renderer (slice 9): versioned, validated design documents (rows, columns, ten block types, structured rich text); merge tags with fallbacks, filled per context so values cannot become markup or unsafe links; design lint (links, images, alt text, contrast, merge tags, unsubscribe link); MJML 5 rendering to responsive HTML and plain text in a single lazily started worker thread with timeouts, queue limits and caching (ADR-0006); `POST /api/email/preview`.
- Saved email designs and builder (slice 10): designs saved with revision checks so concurrent edits are refused rather than overwritten (ADR-0007); full-screen builder with a component library (10 blocks, 10 ready-made sections, 6 layouts), drag and drop with click and keyboard alternatives, inline rich-text editing (safe marks and links only), properties inspector (styles, spacing, columns, responsive visibility, email settings), undo/redo, autosave, design checks by block, a real rendered preview at desktop, tablet and mobile widths with sample data, and export (HTML with merge tags, plain text, design JSON). Not yet: image uploads, test sends, version history, brand kits and reusable sections.
- Templates, history, sections and brand kits (slice 11, ADR-0008): templates are designs of kind `template` with categories and descriptions; 10 built-in templates (search, category filter, previews, thumbnails from the canvas); save as template and create an email from one; design version history (automatic snapshots at most every 10 minutes, named versions, restore that can be undone); saved sections inserted as copies, versioned, updated only when chosen, publishing refused unless from the latest version; brand kits (logo, colours, fonts, button style; one default applied to new designs; apply in one undoable step; off-brand warnings). Image uploads and library are slice 11b.
- Campaigns (slice 12, ADR-0009): each campaign owns a private copy of its email (from a saved email, template, built-in template or blank), edited in the builder only while a draft; sender, subject, preview text, audience, optional segment and up to 5 excluded audiences and segments; pre-send checks with a live recipient count (subscribed, active, unsuppressed contacts only); test emails to up to 5 organisation members (30 per hour), personalised, sent at most once and cleared afterwards; send now or schedule (≤ 365 days) after confirming the count; unschedule, cancel, duplicate, archive and delete by status. At its time a dispatch job (enqueued in the scheduling transaction) re-checks the campaign and freezes its recipients and email (`queued`) or fails it with a reason; campaigns stuck past their time are failed hourly.
- Delivery engine (slice 13, ADR-0010): a time-sliced delivery job per campaign sends through an SMTP relay or Amazon SES at a configured rate; consent and the campaign's status are checked again just before every message; each send is recorded with the provider's message id at once; sending is at most once (uncertain outcomes are never retried); throttling and outages back off, and systemic or wholesale refusals pause the campaign with a reason; pause, resume and cancel; a shutdown puts untried recipients back. Signed unsubscribe links with RFC 8058 one-click headers and a public page that asks first. SNS-verified SES events record deliveries, bounces (hard bounces mark the address bounced) and complaints (address suppressed). Campaign page shows progress and a paged delivery log. Measured at 100,002 recipients (development Mac). No real campaign has been sent: development and tests use a local SMTP sink and an in-memory provider.
- Sending domains and deliverability (slice 14, ADR-0011): add a domain and Mailora generates its DKIM key (2048-bit RSA, sealed with AES-256-GCM under `DATA_ENCRYPTION_KEY`) and shows the one record to publish, plus a suggested DMARC record (and SPF when `SENDING_SPF_INCLUDE` is set); the worker checks DKIM, SPF and DMARC on creation, on "Check now" and hourly, keeping the last status through lookup failures, and with SES registers the domain under its own key without ever touching an identity it did not create. Under `SENDING_DOMAIN_POLICY=require` (production) campaigns send only from verified domains or their subdomains, DKIM-signed, and pause if the domain is lost. The Deliverability page shows warnings, domains, 30-day sends with a chart and table, bounce and complaint rates against thresholds, reasons recipients were not sent, suppression and automatic pauses; the domain page lists copyable records and plain-language issues. No real DNS or SES account has been used: tests use a fake resolver and a fake SES API.
- Engagement tracking and analytics (slice 15, ADR-0012): signed per-recipient open images and click redirects (no open redirect; no IP address or user agent stored or logged); opens and clicks classified as people, Apple privacy proxy or scanners, with estimates labelled; five-minute rollups into campaign and daily stats; dashboard (date ranges, comparison with the previous period, sends and engagement charts with table views, campaign performance, recent activity), Reports page (performance, side-by-side comparison, audience report), campaign report card (links, devices, mail apps, 72-hour timeline), CSV exports (report, campaign list, audited recipient activity); tracking can be turned off per campaign.
- Automations (slice 16, ADR-0013): a visual builder (a tree of steps with drag and drop plus a keyboard "Move here" alternative, a "+" menu at every insert point, a step panel, problems and warnings, draft saves with revision checks, publish as a snapshot that contacts follow); triggers: subscribed (imports only when asked), tag added, field changed, a date field (once or yearly) and campaign activity; steps: wait, condition (segment rule, or opened/clicked an earlier email), send email (each owns an automation-kind campaign, so delivery's consent, suppression, domain and tracking rules apply), add or remove tag, update field, subscribe (consent attested, never re-subscribing an unsubscribed or unconfirmed contact), unsubscribe, and signed HTTPS webhooks (SSRF guard over every resolved address, connection pinned to the checked address, no redirects, retries with back-off, at-least-once with an idempotency key). Runs queue in PostgreSQL (one live run per contact by unique index, re-entry once or repeat after 24 hours), claimed by the worker with `SKIP LOCKED`, one committed step at a time; contacts leave when they unsubscribe, bounce or are suppressed, or when a publish removes their step; pause and resume; live "here now · done" counts, run history with steps and "Try again". The form trigger arrived in slice 17; e-commerce triggers wait for slice 18.
- Forms and landing pages (slice 17, ADR-0014; independent review: approved with follow-ups): one form definition shown as an embedded form, a pop-up or a hosted landing page (`/f/{id}`), built from four templates, with email, name and custom fields validated by the contact rules; consent notice kept with each subscription; double opt-in (the audience's setting, default on) with a confirmation email whose link shows a button (a GET never confirms), expiring after 7 days; someone who unsubscribed always confirms from their inbox, and a stranger can only fill in a contact's empty fields; thank-you message, page or the organisation's own https page. Public endpoints use CORS without credentials and never read the session; abuse controls: per-IP and per-form limits, a honeypot, a signed issued-at token bound to the form, at most one confirmation email per address and organisation a day and three a day across organisations, none to suppressed or bounced addresses, and the same answer for every address. Hosted pages run no JavaScript under a strict CSP; the embed script (3.9 KB gzip) renders in a Shadow DOM with `textContent` only and sends no cookies. Optional allowed-website list (submissions and framing). Daily views, sign-ups, new contacts and confirmations per form; a "Submits a form" automation trigger. Forms use `contacts:read`/`contacts:write`.
- Public API, webhooks and e-commerce events (slice 18, ADR-0015; independent review: approved with follow-ups): Settings → Integrations. **API keys** with scopes (read contacts, write contacts, read campaigns, send events) and optional expiry, shown once, stored as a hash, revocable, audited, at most 25. **API v1** under `/api/v1` (Bearer key only, no session, no CORS): contacts (list with paging and `updatedSince`, get, create, upsert, update, delete, subscriptions, tags) under the app's consent, resubscribe and suppression rules; audiences, tags and custom fields; campaigns with results, orders and revenue; e-commerce events; 120 requests a minute per key with `RateLimit-*` headers; a request log without bodies (30 days); an OpenAPI 3.1 document at `/api/v1/openapi.json`. **Outbound webhooks**: up to 10 https endpoints choosing from 12 events (contacts, bounces and complaints, form submissions, campaign sent, orders, abandoned carts), written to an outbox in the same transaction, sent by the worker with an HMAC signature and an idempotent event id, retried for about a day, turned off after 50 failures in a row; "Send test", a delivery log with payloads (needs `contacts:read`) and resend; nothing for imports. **E-commerce**: `order_placed` and `cart_abandoned` events for known contacts (idempotent by `externalId`), orders attributed to the campaign last clicked by a person within 5 days, "places an order" and "abandons a cart" automation triggers, and orders and revenue per currency on the dashboard and campaign report.
- Billing and plan limits (slice 19, ADR-0016; independent review: changes required, all fixed or accepted): plans as database rows (Free; Starter R249, Professional R699 and Business R1,799 a month, VAT included; Enterprise by arrangement) with limits on contacts, monthly emails, users (pending invitations count), audiences, automations, integrations and monthly API requests, enforced on the server under a per-organisation lock (402 `PLAN_LIMIT`, 429 for API requests; a full public form answers as for a known address); delivery pauses at the monthly email limit and resumes when there is room. Paystack subscriptions in ZAR: checkout on Paystack's page, completed only after re-reading the transaction; upgrades at once, downgrades and cancellation at period end, resume, card update, failed payments with a 7-day grace; signed webhooks stored once and re-read from Paystack; numbered invoices with VAT, printable; receipts, payment and plan emails, 80% and 100% usage warnings. Settings → Billing with usage meters, and a banner across the app. A fake provider with a test payment page in development and tests; production refuses it.
- Super-admin portal and resource monitoring (slice 20, ADR-0017; independent review: changes required, all fixed or accepted): administrators made only by `npm run admin` with owner credentials; `/admin` entered with a TOTP code checked inside the database (the app role can only submit a code) on top of the ordinary session (30 minutes without the person acting, tied to that session); suspension stops a live Paystack renewal and does not replay what fell due; every admin action through checked `SECURITY DEFINER` functions, audited with a reason; metadata-only organisation views (each audited); suspend and reactivate (sending, forms, keys, automations and webhooks stop, data kept), assign plans, release stale domains (AUD-173), lock users and end sessions, edit plans and limits, maintenance mode, announcement, sign-ups; the audit log across organisations; monitoring of memory, disk, load, database connections, queues, workers, sending health and server errors, with warnings emailed to administrators at most every 6 hours; `/api/health/worker` for uptime monitors; platform audit rows no longer forgeable (AUD-023).
- Tooling: npm workspaces, ESLint, Prettier, Vitest, Playwright (desktop + mobile), CI workflow.

## Partially implemented

- Audit logging: written for auth and organisation events; no viewer UI.
- CI: workflow written; **not yet executed on GitHub**.

## Outstanding (see roadmap)

Slices still to build:

- 20: super-admin portal and resource monitoring (AUD-173).
- 21: hardening, load tests, documentation site, deployment guides and production verification; also automation history retention (AUD-202), a per-host webhook rate limit (AUD-203), custom tracking domains and a per-IP limit for invalid tracking tokens (AUD-193), data retention.
- 11b: image uploads, image library and optimisation (AUD-120, AUD-126).

Brief features not yet assigned to a slice: MFA; platform email through provider APIs; background exports; conditional content; A/B, transactional and RSS campaigns; DKIM key and `DATA_ENCRYPTION_KEY` rotation; custom MAIL FROM (AUD-177, AUD-178); bounce handling for plain SMTP providers and soft-bounce thresholds; geography in reports; automation activity on the dashboard; an audit log viewer; the user manual.

## Known defects / open findings

Open: AUD-002, AUD-058, AUD-126, AUD-161, AUD-250 (P3); AUD-012, AUD-037, AUD-055, AUD-131, AUD-134, AUD-177, AUD-178, AUD-183, AUD-202, AUD-203, AUD-228, AUD-229, AUD-234, AUD-235 (P4). Mitigated: AUD-010, AUD-032, AUD-166 (slice 13), AUD-193 (slice 15), AUD-303 (slice 20).
Mitigated (slice 9): AUD-092, AUD-095. Mitigated (slice 10): AUD-120. Mitigated (slice 11): AUD-125. Accepted: AUD-001, AUD-004 (kept for now by the owner, 2026-12-25), AUD-251, AUD-267, AUD-269, AUD-270, AUD-277, AUD-278, AUD-279, AUD-301, AUD-302, AUD-024, AUD-039, AUD-040, AUD-054, AUD-067, AUD-068, AUD-070, AUD-072, AUD-076, AUD-091, AUD-104, AUD-107, AUD-114, AUD-118, AUD-119, AUD-129, AUD-132, AUD-135, AUD-180, AUD-227, AUD-236. No open P0–P2. Details: [`audits/CODEBASE_AUDIT.md`](audits/CODEBASE_AUDIT.md).

## Quality gates (last run 2026-12-26)

`npm run check` passed (format, lint, typecheck, 1,017 tests, build). `npm run e2e` passed: 47 tests (the admin spec on desktop and mobile), 5 skips by design. Slice 20: 14 mutation checks, all caught once three tests were strengthened (AUD-274); after the independent review, 15 on the new guards, all caught, and 8 earlier ones rerun (7 caught, the survivor now a second layer). Slice 19: 18 mutation checks, all caught once four missing tests were added (AUD-249); 25 more on the review fixes, all caught.
dev-only advisories (AUD-001); local Node 22.12 is below ESLint's stated engine floor, but lint
runs (AUD-002).

## Resource observations

Monitoring (slice 20, test database): database size estimated from `pg_class.relpages` in 2.7 ms instead of 2.8 s with `pg_database_size` (AUD-273); settings cached for 10 s per process.

Billing (slice 19, test database): the contact limit check is a bounded count, 5.5 ms at 50,000 contacts; monthly counters are one row per organisation and month. Web entry chunk 118.2 KB gzip.

Public API (slice 18, development Mac, in-process): `POST /api/v1/contacts` p50 4.1 ms, p95 6.0 ms; list of 50 p50 2.2 ms; e-commerce event p50 4.6 ms, p95 8.9 ms; one webhook tick recorded 165 deliveries in 94 ms with an instant fake receiver. Web entry chunk 117.4 KB gzip (integrations pages load on demand).

Automations (slice 16, development Mac): enrolment 71 µs a contact; worker 1,101 steps a second at concurrency 2; builder 17 ms and list 3 ms over 20,000 runs and 100,000 history rows, flat as history grows (count tables, AUD-213); date sweep 73 ms over 100,002 contacts.

Sending domains (slice 14, development Mac): deliverability overview 197 ms over 100,002 sends; delivery engine 1,535 messages a second with the domain lookup, RSS flat; RSA-2048 signing 0.57 ms a message (SMTP relay only). Deliverability page 4.2 KB and domain page 2.3 KB gzip on demand; entry chunk 116.6 KB gzip.

Delivery (slice 13, development Mac, test database): 100,002 recipients counted in 361 ms and frozen in 1.95 s; the engine without a provider handles about 1,360 messages a second (the configured rate, 10 a second by default, is the limit); test process memory 39 → 59 MB; progress query 29 ms. Campaign page 7.0 KB gzip; entry chunk 115.1 KB gzip.

Campaigns (slice 12): campaign list and campaign page 3.3 and 5.2 KB gzip on demand; entry chunk 116.2 KB gzip.

Templates (slice 11): built-in library response 41 KB (5.2 KB gzip); thumbnails rendered in the browser; entry chunk 115.9 KB gzip; opening the builder loads about 36 KB gzip in chunks.

Email builder (slice 10, this Mac): a 493-block design re-renders only the edited block per keystroke; slowest key event 56 ms (development build). Builder chunk 27.9 KB gzip on demand; entry chunk 115.5 KB gzip.

Email rendering (slice 9, this Mac, built code): the worker adds about 100–130 MB while active and is released after 5 minutes idle (RSS back to 93 MB); first render 1.2 s, warm renders p50 22 ms. Not yet measured on the target VPS.

API RSS ~81 MB idle, ~170 MB after Argon2 login bursts (macOS, production build; measured in slice 3,
not re-measured with the API's new send-only queue client). Web entry chunk 115 KB gzip; contacts pages load on demand at 2–3.5 KB gzip each (slice 6). Contact search speed on large lists is unmeasured (AUD-058). Slice 7, measured on the dev servers on this Mac (not the target host): 100,000-row import, upload 4.5 s + 20.7 s background, worker peak about 97 MB; export of 132,500 contacts 4.6–7.4 s, API peak about 108 MB. Slice 8: segment count + sample over 232,500 contacts 54–168 ms. Worker ~22–29 MB RSS idle with 3 DB connections. See [`PERFORMANCE_STRATEGY.md`](PERFORMANCE_STRATEGY.md).

## Architectural decisions

ADR-0001 modular monolith/stack · ADR-0002 PostgreSQL job queue (pg-boss, implemented) · ADR-0003 RLS tenant
isolation · ADR-0004 server-side sessions · ADR-0005 segments at query time · ADR-0006 email document model and renderer · ADR-0007 saved designs and builder · ADR-0008 templates, sections, version history and brand kits · ADR-0009 campaigns · ADR-0010 delivery engine · ADR-0011 sending domains and deliverability · ADR-0012 engagement tracking and analytics · ADR-0013 automation workflows · ADR-0014 forms and landing pages · ADR-0015 public API, webhooks and e-commerce events · ADR-0016 billing, plans and plan limits. · ADR-0017 super-admin portal and monitoring

## Code reviews

2026-12-17 slices 1–3: self-review + independent review. Approved with follow-ups.
2026-12-17 slice 4: self-review. Approved ([log](CODE_REVIEW_LOG.md)).
2026-12-17 slice 5: self-review + independent review. Approved with follow-ups.
2026-12-17 slice 6: self-review + independent review. Approved with follow-ups.
2026-12-18 slice 7: self-review + independent review. Approved with follow-ups.
2026-12-18 slice 8: self-review + independent review. Approved with follow-ups.
2026-12-18 slice 9: self-review + independent review + independent re-review. Approved with follow-ups.
2026-12-18 slice 10: self-review + independent review (fixes verified by tests, mutation checks and measurement, not re-reviewed). Approved with follow-ups.
2026-12-18 slice 11: self-review + independent review (fixes verified by tests and mutation checks, not re-reviewed). Approved with follow-ups.
2026-12-19 slice 12: self-review + independent review (fixes verified by tests and mutation checks, not re-reviewed). Approved with follow-ups.
2026-12-19 slice 13: self-review + independent review (six P2s fixed; fixes verified by tests and mutation checks, not re-reviewed). Approved with follow-ups.
2026-12-19 slice 14: self-review + independent review (two P2s fixed; fixes verified by tests and mutation checks, not re-reviewed). Approved with follow-ups.
2026-12-19 slice 15: self-review + independent review (two P2s fixed; fixes verified by tests and mutation checks, not re-reviewed). Approved with follow-ups.
2026-12-25 slice 16: self-review + independent review (one P1, three P2s and all P3/P4 findings fixed; fixes verified by tests and mutation checks, not re-reviewed). Approved with follow-ups.
2026-12-25 slice 17: self-review + independent review (two P2s, four P3s and the P4 findings fixed; fixes verified by tests and mutation checks, not re-reviewed). Approved with follow-ups.
2026-12-26 slice 19: self-review with mutation checks (AUD-249 fixed, AUD-250 open, AUD-251 accepted). Independent review: one P1, five P2s, four P3s and ten P4s; all fixed except AUD-267, AUD-269 and AUD-270 (accepted) (AUD-252–271; fixes verified by tests and mutation checks, not re-reviewed). Approved with follow-ups.
2026-12-26 slice 20: self-review with mutation checks (AUD-273–276 fixed, AUD-272 partly fixed, AUD-277–279 accepted; AUD-023 and AUD-173 closed). Independent review: one P1, two P2s, eight P3s and thirteen P4s; all fixed except AUD-301 and AUD-302 (accepted) and AUD-303 (mitigated) (AUD-280–303; fixes verified by tests and mutation checks, not re-reviewed). Approved with follow-ups.
2026-12-25 slice 18: self-review with mutation checks (four P4s fixed, two open, one accepted). Independent review: two P2s, five P3s and five P4s, all fixed (AUD-237–248; fixes verified by tests and mutation checks, not re-reviewed). Approved with follow-ups.

## Local environment notes

- Databases `mailora_dev`, `mailora_test`, `mailora_e2e` and roles `mailora_owner`/`mailora_app` were created on the local Homebrew PostgreSQL 18 by `scripts/setup-local-db.sh`.
- `.env` (git-ignored) was created from `.env.example`.
- Docker daemon was not running; Docker is unused so far. MailHog is installed (`mailhog`: SMTP 1025, UI 8025) for local email; tests use an in-process SMTP server instead.
- Playwright Chromium headless shell installed in `~/Library/Caches/ms-playwright`.

## Next specific tasks

1. Confirm CI passes on GitHub.
2. Before any real sending: self-host social icons (AUD-092); try SES in its sandbox with verified test addresses; measure delivery on the target host.
3. Before real sending, also: set `DATA_ENCRYPTION_KEY` (backed up) and grant the worker's AWS identity the SES identity permissions; verify a real domain end to end (DNS, SES BYODKIM, a signed message checked by a receiver).
4. Slice 20 done and independently reviewed, uncommitted: commit with approval. Before launch, grant the first administrator with the CLI and point an uptime monitor at `/api/health/worker` (slice 20); fix AUD-272 (setup script re-grants). Before launch (slice 19), confirm Paystack's webhook signature and fields with test keys (AUD-250), run `billing:sync-plans`, and give any existing customer a `manual` subscription (AUD-251). Then slice 20. Soft-bounce thresholds. Automation activity on the dashboard. Slice 11b: image uploads and library (AUD-120), saved sections listed without rows (AUD-126).
5. Measure email rendering and the builder (production build) on the target VPS / modest hardware.
6. Deployment phase: Nginx `client_max_body_size` ≥ `IMPORT_MAX_BYTES`; measure import/export on the target host.
