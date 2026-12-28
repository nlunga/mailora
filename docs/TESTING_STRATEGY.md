# Testing Strategy

| Layer           | Tool                                    | Location                           | Runs against                                                 |
| --------------- | --------------------------------------- | ---------------------------------- | ------------------------------------------------------------ |
| Unit            | Vitest                                  | `packages/shared/src/**/*.test.ts` | pure functions                                               |
| API integration | Vitest + `fastify.inject`               | `apps/api/test/*.test.ts`          | real PostgreSQL `mailora_test`, as the restricted app role   |
| Component       | Vitest + Testing Library + jsdom        | `apps/web/src/**/*.test.tsx`       | rendered components; `fetch` stubbed at the network boundary |
| Jobs            | Vitest against real pg-boss             | `apps/api/test/jobs.test.ts`       | worker started as the app role; schema-drift check           |
| End-to-end      | Playwright (Chromium desktop + Pixel 7) | `e2e/tests`                        | real API + Vite dev server + `mailora_e2e`                   |
| Screenshots     | Playwright                              | `e2e/tests/screenshots.spec.ts`    | captured into `docs/screenshots/`                            |

## Principles

- **No mocked database in API tests.** Tenant isolation can only be proven against real RLS.
- Integration tests run as `mailora_app`, the same role as production, so RLS is exercised. Fixtures and assertions use the owner role.
- Every security control has a negative test (forbidden path), not just a happy path.
- Safety rails: integration tests refuse to run unless the database name ends in `_test`, and E2E resets only databases ending in `_e2e`.
- Tests are deterministic: unique emails per test, database truncated between tests, serial execution for DB suites.
- Mutation check for critical controls: disabling RLS on the test DB must make the RLS tests fail (verified 2026-12-17).

## Commands

```bash
scripts/setup-local-db.sh mailora_dev mailora_test mailora_e2e   # once
npm test                 # unit + integration + component
npm run e2e              # Playwright (starts API on :3100 and web on :5174)
npm run e2e:screenshots  # refresh docs/screenshots
npm run check            # format, lint, typecheck, tests, build
```

## Coverage

`npm run coverage` runs every workspace with V8 coverage (HTML in each workspace's `coverage/`).
Coverage is diagnostic only; no percentage gate is enforced, to avoid assertion-free tests. The
latest figures and what the gaps mean: [coverage report](quality/COVERAGE.md).

## Planned

Visual regression baselines once the design stabilises; load tests for imports and sending
(k6 or autocannon) in the performance phase; webhook signature tests with provider fixtures.

## Contacts (slice 6)

- `apps/api/test/contacts.test.ts` covers CRUD, consent rules, custom-field typing, keyset paging over rows with identical timestamps, bulk actions, permissions, and tenant isolation at three levels: the API, RLS (no context sees nothing), and composite foreign keys (even the RLS-bypassing owner cannot link two organisations' rows).
- 17 mutation checks on this slice's controls (LIKE escaping, consent and re-subscribe guards, bulk guards, cursor tie-break, deleted-field filter, ownership check, suppression list on delete/create/unsuppress, limit lock, bulk consent reset): 16 made tests fail; the cursor key pattern survives alone because a second layer catches the same input (2026-12-17).
- The limit race test fires 20 parallel creates; with 5 it did not detect a missing lock.
- `e2e/tests/contacts.spec.ts` drives audiences, fields, tags, a contact's consent and a bulk action on desktop and mobile.

## Imports and export (slice 7)

- `apps/api/test/imports.test.ts` (30 tests):
  - Upload: parsing, delimiters, limits on both declared and streamed size, broken quoting without echoing content, NUL bytes.
  - Start validation, including expired uploads.
  - Processing: fields, audience, tags and consent; existing contacts with and without updates; unsubscribers never re-subscribed; suppression list; duplicates across batches where the first valid occurrence wins; file line numbers.
  - Resume after a simulated crash, and a mid-run cancel, both driven by a `Database` wrapper that counts transactions.
  - Attempt cap, permission loss, the stalled-import sweep, a `null` job id, purge and retention.
  - Isolation, roles and export.
- `src/modules/imports/staging.test.ts` streams chunked input. Here the byte limit is cut off mid-stream: light-my-request aborts its own payload stream when the server answers early, so `inject` cannot test that path.
- `packages/shared/src/imports.test.ts` covers mapping suggestions, value parsing, the row validator and CSV output.
- 24 mutation checks, all caught (2026-12-18).
- `e2e/tests/imports.spec.ts` uploads, maps, imports through the real worker, downloads the problem report and exports, on desktop and mobile. The E2E setup runs migrations first.

## Segments (slice 8)

- `apps/api/test/segments.test.ts`:
  - Every condition kind and operator against a seeded organisation, including literal `_` and `%`, case-insensitive text, blanks with "not" operators, effective audience state, and date boundaries.
  - Group combinations and malformed definitions; type mismatches return `SEGMENT_INVALID`.
  - CRUD with audit entries and stale-count reset; the contact list and export filtered by segment.
  - Deleted tags, fields and audiences block every use; the per-organisation cap; isolation between organisations; read-only and campaign-manager permissions; mapping of the statement timeout.
- `packages/shared/src/segments.test.ts` covers the schema, limits, dates and `segmentProblems`.
- Web tests: draft round trip and error mapping, the editor (live preview, save, incomplete conditions, deleted references, read-only), the list page, and the Contacts segment filter.
- `e2e/tests/segments.spec.ts` builds, saves and applies a segment on desktop and mobile.
- Review-fix block: year-0000 dates, Unicode case folding, remaining operators, unreadable stored definitions, the segment-list rate limit, and the effective statement timeout.
- 18 mutation checks, all caught (2026-12-18).

## Email document model and renderer (slice 9)

- `packages/shared/src/email/email.test.ts`: schema defaults and limits, unsafe links, sources, colours and fonts, column widths, unique ids, merge-tag parsing and `personalise` escaping, and each lint rule (including contrast against the nearest background).
- `packages/email/src/render.test.ts`: every block type renders; every font; escaping of text and attributes; HTML-block sanitising with reported removals; merge tags kept for sending; column, group, visibility and fluid-image layout; the Gmail size warning; the exact plain-text output.
- `packages/email/src/pool.test.ts`: the real worker thread (loaded through tsx), caching, queue limit, queue deadline, timeout with worker replacement, start-up allowance, shared concurrent renders, frozen results, idle shutdown and restart, and close.
- `packages/email/src/merge.test.ts`: the independent review's injection reproductions, rendered, filled with hostile contact values and parsed with parse5 (no event handlers, no unsafe links or sources); token forgery; unvalidated documents; nesting cap, CSS newline, image bounds and plain-text decoding.
- `apps/api/test/email.test.ts`: rendering and filling merge fields, merge tags checked per organisation, error paths into the document, authentication, the body limit, one render per user, subject control characters, the 60-a-minute limit and the mapping of renderer errors.
- `e2e/tests/email-screenshots.spec.ts` renders a sample newsletter through the API and captures it at desktop and phone widths (`docs/screenshots/email/`), with placeholder images served locally.

## Email designs and builder (slice 10)

- `apps/api/test/designs.test.ts` (12 tests): a stale save refused while another connection changes the row mid-request, renames audited but not content saves, designs over the 200 KB cap refused with a 400, create from the starter, list summaries without documents, save with revision checks, four simultaneous saves of one revision (exactly one wins), validation errors keyed by path, unsafe links refused, duplicate and delete with audit rows, the 500-design limit, cross-organisation access (404 for every route, and unfiltered SQL under another tenant's RLS context sees nothing), read-only versus designer permissions, and authentication.
- `apps/web/src/features/designs/builder/model.test.ts`: every library block, layout and section passes the document schema with unique ids; move (within and across columns, drop positions counted before the move), rows, duplicate with fresh ids, update keeps id and type and shares unchanged rows, column layouts never lose blocks, limits; history (undo, redo, typing merged into one step, the 100-entry cap, selections dropped when their item disappears, refusals as notices).
- `drop.test.ts`: every drop kind (new block into a column or between rows, moving blocks and rows, sections and layouts) and where click-to-add inserts.
- `rich-text.test.tsx`: DOM to model for marks, links, lists and line breaks; hostile or pasted markup (scripts, event handlers, `javascript:` links, links with quotes or spaces) reduced to text; round trip model → React → model; text always escaped.
- `use-autosave.test.ts`: edits typed during an in-flight save are saved when the builder closes, 403/404 stop saving for good, debounce and maximum wait, only changed fields sent with the revision, one save in flight, conflict stops saving, network errors retried with backoff, invalid (400) and too-large (413) designs not retried until changed, invalid documents never sent, disabled when read-only, pending changes saved on close.
- `api.test.ts`: overlapping previews wait and retry only on `RENDER_IN_PROGRESS`.
- `EditableText.test.tsx` and `DesignsPage.test.tsx`: no edit on focus and blur alone, plain-text paste, undo handed to the builder, read-only rendering; list, duplicate, two-step delete, create and open, read-only view.
- `e2e/tests/email-builder.spec.ts` (Chromium, desktop and Pixel 7): inline heading editing, dragging a block and a section from the library into place, undo and redo, an unsafe link rejected in the inspector, duplicate and delete, autosave then reload, the real rendered preview with sample data, the mobile preview width, plain text and checks; a save from an out-of-date copy refused with "save my version as a copy"; adding by tapping on any screen size; selecting, moving, duplicating and deleting with the keyboard alone (and Delete ignored from inspector controls). Drag and drop is skipped on the mobile project (no native drag on touch; tapping is covered).
- `e2e/tests/email-screenshots.spec.ts` also captures the designs list and builder (`docs/screenshots/builder/`).

## Templates, sections, history and brand kits (slice 11)

- `apps/api/test/templates.test.ts` (11 tests): every built-in template is valid, renders through the real renderer under Gmail's clipping size, and has no design-check findings other than images and links left to fill in; templates and designs listed apart with categories only on templates; designs from templates and templates from designs; per-kind limits; snapshots on create and at most once per interval, never on rename; pruning keeps named versions; named-version limit and deleting only named versions; restore snapshots the current state first, is revision-checked and cannot cross designs; versions are isolated by organisation and immutable even for their owner (no UPDATE policy); viewers read history but cannot change it.
- `apps/api/test/sections-brand.test.ts` (13 tests): saved rows stored without their link; publishing only from the latest version, with four simultaneous publishes giving exactly one success; version pruning; rename, delete and audit; unsafe links and oversized rows refused with paths; limits; isolation by organisation (including RLS on both tables); viewers cannot change sections. Brand kits: the first is the default and exactly one default survives concurrent "make default" requests; new designs get the default kit; validation paths for bad colours and `javascript:` logos; audit; limit; isolation (another organisation's default kit is never applied); viewer permissions.
- `packages/shared/src/email/brand.test.ts`: applying a kit (settings, buttons, logo; input unchanged; result valid), off-brand colours, fonts and buttons reported per item, kit validation (hex, safe https logos, known fonts, palette size), saved rows lose their link and respect the size cap.
- Web: `drop.test.ts` (saved-section copies get fresh ids and the version link; updating in place; refused past the block limit), `use-autosave.test.ts` (template details saved with the design only when changed; `settle()` resolves with the saved revision and rejects when saving is stopped), `TemplatesPage.test.tsx` (search and category filters, "use template" applies the default kit, keeping the template's style, saved templates, viewer restrictions), `BrandKitsPage.test.tsx` (unsafe logo refused before saving, create body, make default, viewer restrictions).
- `e2e/tests/templates.spec.ts` (desktop and Pixel 7): create a brand kit, search, filter and preview the library, use a template with the kit applied, see an off-brand warning, save as template and find it; save a section, use it in another email, publish version 2, and update the first email's copy only when chosen; name a version, change the design, restore it and find the "before a restore" snapshot. The section and history flows run on desktop only.
- `e2e/tests/email-screenshots.spec.ts` captures the template library, brand kit editor, a saved-section copy and version history (`docs/screenshots/templates/`).

## Campaigns (slice 12)

- `apps/api/test/campaigns.test.ts`: create from each source, list and archive; settings saved with preheader and name synced into the email; checks (sender, free-mail domain, subject merge tags, missing audience, unsubscribe link); recipient counting leaves out pending, unsubscribed and suppressed contacts and applies exclusions; scheduling locks the email for every design write path; dispatch freezes recipients, fails with a reason when no longer sendable, and ignores stale jobs after unschedule, cancel or delete; a rolled-back schedule leaves no job; test emails reach members only, are personalised, cleared and rate-limited; isolation between organisations; role permissions (campaign managers send, designers and analysts cannot change campaigns or their emails). Review fixes: stalled scheduled campaigns failed with an audit entry; test sends at most once with content cleared on failure; stalled test sends cleared and old ones purged; organisation deletion with campaigns; a rescheduled campaign's earlier job does nothing; excluded segments keep contacts for whom they are unknown; free-mail subdomains.
- `packages/shared/src/campaigns.test.ts`: settings, schedule and test schemas; which statuses can be edited, deleted and archived.
- Web: `CampaignsPage.test.tsx` (list, status lines, delete only where allowed, create from a template, read-only members), `CampaignPage.test.tsx` (only changed settings saved, field errors, checks, confirmation with the recipient count, a changed count confirmed again, send blocked by errors, test sends, read-only when scheduled and for analysts, duplicate to try again), `use-autosave.test.ts` (`CAMPAIGN_LOCKED` stops saving).
- `e2e/tests/campaigns.spec.ts` (desktop and Pixel 7): create from a saved email, fix the checks, send a test and read it in the SMTP sink, schedule (email becomes view only), unschedule, send now (slice 13 extends this to delivery).
- `e2e/tests/email-screenshots.spec.ts` captures the campaign list and campaign page (`docs/screenshots/campaigns/`).

## Delivery (slice 13)

- `apps/api/test/delivery.test.ts` (real database, real renderer, in-memory provider):
  - sends to every recipient, personalised, with a signed one-click unsubscribe link in the
    headers and the footer, then completes, clears the rendered copy and audits;
  - consent re-checked at send time (unsubscribed, bounced, suppressed list, deleted contact all
    skipped with their reason);
  - temporary errors retried after a delay and given up after 3 attempts; refused messages fail;
  - an outage backs off without using attempts and pauses after the last back-off; a systemic
    refusal and a batch refused in full pause with recipients put back; resume queues a job;
  - time slices hand over to a continuation; pause and cancel stop the next run; a stale claim
    becomes `unknown_outcome` and is never resent; a campaign that started cannot be deleted;
  - a document that cannot render fails the campaign before sending;
  - unsubscribe: the GET changes nothing; one-click (form and multipart) and the page's POST
    unsubscribe once, with one history entry and the campaign's count; forged and altered tokens
    are refused; a deleted contact is handled;
  - SES events with real SNS signatures (throwaway certificate made by openssl at test time):
    deliveries, soft then hard bounces, complaints, matching by the quoted Message-ID, repeats
    applied once; altered messages, other topics, off-host certificates, malformed bodies and
    off-host subscription URLs refused; the endpoint is off without an allowed topic;
  - the delivery log pages by keyset and filters by status; other organisations get 404;
    read-only members cannot pause, resume or cancel; the hourly sweep finds campaigns in
    delivery across organisations; every table with `organisation_id` has forced RLS.
- Review fixes (`delivery safeguards` block): each send recorded before the next message (an
  immediate bounce finds it, id without angle brackets); consent and the campaign's status checked
  before every message (unsubscribes and a pause during a batch); throttling backs off without
  counting and pauses only if nothing gets through; unknown outcomes never retried; a shutdown puts
  back everyone not yet tried; refusal and outage rules on small batches; resume brings a
  backed-off job forward and the sweep only restores lost jobs; cancelling drops the rendered
  copy; a render failure leaves the campaign deletable; unsubscribe limited per link; an
  unmatched event for very recent mail gets a 503 so SNS retries. **Mutation-checked** (8
  deliberate breaks, each caught): the per-message subscription check, unknown outcomes not
  retried, the stop signal, resume bringing the job forward, the per-link limit, the recent-event
  retry, the small-batch refusal rule and message id normalising.
- Volume: `test/delivery-volume.test.ts`, opt-in with `MAILORA_VOLUME` (see PERFORMANCE_STRATEGY).
- Unit tests: `unsubscribe-token.test.ts` (round trip, every altered character, other secret),
  `providers.test.ts` (error classes, including which failures are safe to retry, throttling and
  unknown outcomes, and message id normalising; the SMTP adapter against a real local SMTP server, checking
  the one-click headers on the wire), `sns.test.ts` (both signature versions, SNS host rules,
  certificate cache), `jobs/delivery.test.ts` (rate limiter), and the worker and API config tests.
- Web: `CampaignPage.test.tsx` (progress, the log with paging and filter, pause, an automatic
  pause's reason and resume, read-only members), `CampaignsPage.test.tsx` (sending and sent status
  lines), `UnsubscribePage.test.tsx` (asks first, then one click; already unsubscribed; bad link).
- `e2e/tests/campaigns.spec.ts` (desktop and Pixel 7) now sends the campaign for real through the
  local SMTP sink, checks the delivered email's subject and `List-Unsubscribe` headers, opens the
  footer link, unsubscribes, posts one-click as a mail client would, and sees the result counted.

## Sending domains and deliverability (slice 14)

- API: `test/domains.test.ts` covers adding (a fresh key, the private key sealed for that row
  and never returned, a check queued, audited), input rules and duplicates, the per-organisation
  limit, the cross-organisation "taken" refusal, isolation (another organisation gets 404s),
  permissions (members read, owners and admins change), "Check now", and refusing to remove a
  domain that sending campaigns use. It also covers the check job against a fake DNS resolver:
  not found, verified, a timeout keeping the last status, loss audited, a mismatched key, and the
  sweep's due list. With a fake SES API it checks registration only after DKIM, the PKCS#1 key,
  the pending/ready states, never taking over or deleting a foreign identity, and refusals versus
  outages. `test/delivery.test.ts` checks that messages carry the domain's DKIM key, that a lost
  domain pauses the campaign (and `warn` sends unsigned), the check error and subdomain coverage,
  and the overview's figures, isolation and bounce warning. `providers.test.ts` checks a real
  DKIM-Signature header (domain, selector, rsa-sha256) on the wire.
- `test/domain-fixtures.ts` inserts a ready domain (one shared key per run). Campaign fixtures
  send from `alice.example`, which is verified.
- Mutation checks (10 of 10 caught): foreign SES identity, removing only Mailora's identity, a
  failed lookup keeping the status, provider registration only after DKIM, the taken check, the
  limit, the in-use refusal, the delivery pause, the check error under `require`, and SMTP
  signing.
- `npx vitest run src/delivery/dns-check.test.ts src/lib/secret-box.test.ts` cover SPF lookup
  counting, DMARC parent lookup, multi-string TXT records and the sealed format.
- Web: `DeliverabilityPage.test.tsx` (warnings, domains, rates, chart and table, pauses, adding,
  errors, read-only) and `DomainPage.test.tsx` (records with copy, check now, removal refused,
  read-only).
- `e2e/tests/domains.spec.ts` adds a `.example` domain, sees its DKIM record, waits for the real
  worker's check (not found, or could not check without a network), checks again and removes it.
  E2E runs with `SENDING_DOMAIN_POLICY=warn` because it has no real DNS.

## Engagement tracking and analytics (slice 15)

- `test/tracking.test.ts`:
  - token round trip; tampering, other secrets and junk are refused;
  - link numbering: distinct links once; merge-token, `mailto:` and anchor links left alone; the
    500-link cap; nothing when tracking is off;
  - per-recipient filling;
  - user-agent classification: Apple Mail, MPP, the Gmail proxy, browsers, Outlook, scanners,
    `HEAD`.
- `test/analytics.test.ts`, through the real delivery job and HTTP routes:
  - links are rewritten and the open image added, and none of it happens when tracking is off;
  - links that don't parse are left untracked; older stored non-ASCII addresses redirect encoded;
  - a failed rollup keeps its marks; period rates come from the campaigns that started in it;
  - opens recorded as people or privacy proxies; forged tokens get the image and record nothing;
  - clicks redirect only to the stored address; unknown numbers, tampered tokens and stored
    non-web addresses get a 404;
  - scanners: `HEAD`, and clicks within 10 seconds;
  - the per-recipient caps; other organisations' ids match nothing;
  - dirty marking and the rollup's campaign and daily figures;
  - the report, both before the first rollup and refreshed when stale;
  - the dashboard: comparison period, campaigns, activity, range validation, impossible dates;
  - comparison and audience reports, with isolation;
  - the three CSV exports; the activity export's permission and audit;
  - the rate formulas.
- `test/delivery.test.ts` checks that SES events and unsubscribes mark the campaign for the
  rollup.
- Mutation checks, 17 of 17 caught. Four cover the review fixes: normalised links, the safe
  `Location`, period rates from campaigns, and marks kept on a failed rollup. The other 13:
  - token MAC;
  - skipping personalised links;
  - the link cap;
  - `HEAD` counted as a scanner;
  - privacy proxy detection;
  - http(s)-only redirects;
  - tracking settings applied at send;
  - report refresh when stale;
  - the export audit;
  - bounces excluded from rates;
  - "delivered" hidden without SES;
  - SES events marking dirty;
  - unsubscribes marking dirty.
- `MAILORA_VOLUME=100000 npx vitest run test/delivery-volume.test.ts` also measures recording,
  the rollup, reports, the dashboard and the activity CSV at 100,002 recipients.
- Shared: `analytics.test.ts` (range defaults, limits, impossible dates, previous period, safe
  division, comparison ids).
- Web:
  - `AnalyticsPage.test.tsx`: dashboard figures with changes coloured by meaning, both charts
    with table views, campaigns and activity, range change, the empty state, the reports page
    comparison (including ties) and the audience table.
  - `CampaignPage.test.tsx`: the report card (estimates labelled, delivered unknown with SMTP,
    links, devices, the timeline, exports hidden without `contacts:export`) and saving the
    tracking settings.
- `e2e/tests/campaigns.spec.ts`:
  1. Sends a campaign.
  2. Fetches the open image and follows the tracked link from the sunk HTML.
  3. Reloads the campaign until the report shows the open as a person. The click, seconds after
     delivery, shows as measured but not a person.
  4. Opens the dashboard.

  The mail sink now also keeps each message's HTML.

## Automations (slice 16)

- Shared `automations.test.ts` (13): trigger and step schemas, update rules, graph problems (missing start or step, loops, shared and duplicate steps, depth, unreachable steps, a check on an email that comes after it), the too-soon warning, references, slots.
- `src/modules/automations/webhook.test.ts` (71):
  - refused addresses for every blocked IPv4 and IPv6 range, including IPv4 inside mapped, compatible, SIIT and NAT64 addresses in every spelling (AUD-211); allowed public ones; IPv6 group parsing;
  - URL rules (https, port 443, no credentials, local names);
  - a name with any private answer is refused without connecting; DNS failures are retried;
  - DNS within the deadline (AUD-212), against a local UDP name server: c-ares resolution, a silent server given up on at the deadline with the lookup cancelled, and any lookup bounded by the deadline;
  - through a fake `https.request`: the connection's `lookup` returns only the checked address (a rebinding resolver is asked once), the TLS name is the host, the signature and idempotency key are sent; 3xx is not followed; which statuses are retried; a large reply stops being read;
  - the signature format.
- `test/automations.test.ts` (29), through HTTP routes, `recordContactEvents`, the worker's tick and sweep, and the real delivery job:
  - create, list, save with revisions, validation, permissions, isolation between organisations;
  - automation emails hidden from campaign lists and routes; publish refused with problems, then emails frozen;
  - enrolment: subscribers of the audience only, never before publishing, imports only when asked; tag and field triggers; re-entry once and repeat (24 hours); unsubscribed, pending and bounced contacts never enter; nobody enters while paused;
  - running: send, wait, branch on opens, step history; webhook signing, back-off and failure after the last attempt, then "Try again"; a refused webhook fails at once; contacts leave when they unsubscribe or bounce; paused automations keep still and resume;
  - actions: subscribe with attested consent, never re-subscribing someone who unsubscribed or is still to confirm; field updates; history source `automation`;
  - exit when a newer version removed the step; revising a live email as a copy (and not again once replaced, AUD-210); deleting;
  - the yearly date sweep (once a day; "once" re-entry means once a year) and the campaign-activity sweep (only activity after publishing);
  - review fixes: the sweep carries on past a failing automation and a stored year-0000 date (AUD-205); "opened" checks still find the send after the email is revised and republished (AUD-207); each batch of due runs is shared between organisations (AUD-208); the campaign-activity watermark never moves back, resets on resume and re-reads ties at a full batch (AUD-209, 3 tests); the sweep pages through every automation and skips those already swept today (AUD-214); "Try again" racing a new entry is a 409, and a webhook step removed during its call exits the contact (AUD-215).
- After every test in `test/automations.test.ts`, the trigger-kept counts are compared with a full recount of runs and history (AUD-213).
- Shared `permissions.test.ts`: every role that can edit automations can also send campaigns, and every role that can read them can read contacts. The routes check both, so a role that breaks this pairing needs route tests.
- Mutation checks, 21 of 24 caught before the independent review (`mutate16.py` in the slice's scratch work), and 4 of 4 for its fixes (AUD-205 to 208: rethrowing in the sweep, the old re-entry clause, matching on the step's current campaign, the old due-runs function). The 3 that survive are guards no test can reach today:
  - the enrolment INSERT's "automation is active" join (the trigger lookup in the same transaction already filters active automations; the join only matters if a pause commits between them);
  - the `campaigns:send` check on publish and the `contacts:read` check on run history (no role has `automations:write` without `campaigns:send`, or `automations:read` without `contacts:read`; the permissions test above guards that).
- The webhook connection pinning was also checked outside the tests by intercepting the socket: one DNS lookup, the socket connects to the checked address while a second lookup would have answered 127.0.0.1, and the TLS name stays the host.
- `MAILORA_VOLUME=100000 npx vitest run test/automation-volume.test.ts` measures enrolment, the worker, delivery of an automation email, the builder's counts, history and the date sweep (PERFORMANCE_STRATEGY).
- Web:
  - `graph.test.ts` (5): inserting (a condition takes the displaced step on Yes), removing (with branches), moving (never into its own place; a condition with its branches, never into them), emails before a step.
  - `AutomationsPage.test.tsx` (3): the list with triggers and counts; creating with an audience and trigger; creation hidden from roles without `automations:write`.
  - `AutomationPage.test.tsx` (7): trigger and steps with "here now · done"; adding a step from the + menu, saving with the revision, publishing; adding "Send email" creates its email and saves; moving with the keyboard alternative and by dragging; problems shown and publishing blocked; history with "Try again"; no editing for read-only roles.
- `e2e/tests/automations.spec.ts` (desktop and mobile): creates an automation in the UI, adds a "Send email" step and a tag step, saves and publishes. A new subscriber then receives the email from the worker (through the local sink) with one-click unsubscribe headers. History shows the completed run and its steps, and campaign lists don't show the email.

## Forms and landing pages (slice 17)

- Shared `forms.test.ts` (15): form schema defaults and refinements (one email field, no repeats, redirect address, paragraphs, hex colours), every template valid, https-only URLs, domain list syntax, `originAllowed` (exact, wildcard, look-alike hosts), public field naming, submission validation with the contact rules.
- `test/forms.test.ts` (24), through HTTP routes, the platform email handler and the hourly purge:
  - team API: create, list, revision conflicts, publish needs an audience, a live form keeps one, unpublish, delete, audit (saves with the changed field names); other organisations' audiences, tags, fields and forms refused or hidden; read-only members can only look;
  - public definition: published only, no internal ids, CORS `*` without credentials, `cross-origin` resource policy, views counted (not on refresh); the embed script under 5 KB gzip, no `innerHTML`, ETag;
  - double opt-in: pending, one confirmation email with only the token's hash stored, a GET changes nothing, POST confirms (idempotent), consent text in the history, stats; one email a day per address, none for suppressed addresses (no confirmation row at all), identical answers; one per address per organisation across audiences, and three a day across organisations (the counter holds a hash and is closed to the app); known contacts never overwritten; confirmation after the form is deleted; expired and unknown links; purge;
  - without double opt-in: subscribed at once and a "submits a form" automation starts, but not for someone already subscribed; someone who unsubscribed stays unsubscribed until they confirm;
  - abuse: missing, early, expired, forged and other forms' tokens; honeypot (answered exactly like a real sign-up); allowed websites; the per-IP limit, IPv6 by /64; validation and body size;
  - pop-up views counted when shown (`POST /api/f/{id}/view`);
  - hosted pages: escaping, CSP and framing, no-JavaScript errors and success, thank-you page and redirect.
- Web `forms.test.tsx` (8): list with conversion, create from a template, read-only members, editing with live preview and revision, client-side validation of addresses and domains, adding, moving and removing fields, embed codes and figures, publishing.
- E2E `forms.spec.ts` (desktop and mobile): a form created and published in the UI, a sign-up on the hosted page, the confirmation email from the SMTP sink and the confirm page; and the embed script on a separate-origin website served by a local server (Shadow DOM, the site's CSS kept out, cross-origin submit, confirmation).
- Mutation checks: 12 protections broken one at a time (overwriting known contacts, the unsubscribed rule, the email cooldown, honeypot, token check, token bound to the form, origin check, per-IP limit, expiry, escaping, framing, suppressed addresses): all caught once the submit-level suppression check got its own assertion (it was covered only by the worker's second check before, AUD-226). After the independent review: 8 more (per-organisation cooldown, platform cap, resubmission trigger, save audit, IPv6 /64, honeypot answer, pop-up views, the unsubscribed rule's two checks together), all caught once the cooldown test checked one organisation before the others (the platform cap had hidden it); either unsubscribed check alone is covered by the other. Not covered by an automated test: the embed script's pop-up path (AUD-223) and the confirmation lock order (AUD-220).

## Public API, webhooks and e-commerce events (slice 18)

- `test/api-v1.test.ts` (14), through HTTP: every route refused to a key without its scope and allowed with it, with every registered route required in the table; keys shown once with only the hash stored, revoked, audited; only owners and admins manage keys, analysts read; expired keys, revoked keys, suspended organisations and session cookies refused; each scope enforced; contacts through v1 with the app's rules (consent on create and on subscribe, 409 on duplicates, upsert never moving a subscription backwards, tags, the unsubscribe-then-resubscribe refusal also through upsert, history source `api` with no actor, a re-created contact comes back suppressed); paging and `updatedSince` (including subscription and tag changes from the app and the API, and not audience deletions); an email change keeps the old address suppressed; two concurrent upserts of one new address both succeed; a valid key works from an address over the bad-key limit; one 429 logged per window; isolation between organisations; 120 requests per key and the 31st bad-key request refused, with `RateLimit-*` headers; the request log keeps no query values; the OpenAPI document names every registered route.
- `test/webhooks.test.ts` (18), through HTTP and the worker's tick with a fake sender: endpoints (secret shown once and sealed, http and private literals refused, rotation, audit, permissions); deliveries written with the change and only for subscribed events and the right organisation, none for imports; signing inputs and `Mailora-Webhook-Id`; retry schedule, the last attempt, an address that can never work, 50 failures turning the endpoint off (pending deliveries failed, audited, back on from zero); test ping; resend with the same event id; delivery detail; retention (request logs and deliveries purged after 30 days, recent pending ones kept); turning an endpoint off fails what waits and refuses test and resend; a secret that cannot be read, and a row out of attempts, fail instead of retrying; bulk deletion sends `contact.deleted`; backdated orders start no automations; attribution only for keys with `contacts:read`; commerce events (unknown contacts not stored, idempotent `externalId`, attribution to the newest human click within 5 days and not to an older one, revenue per currency in v1 campaigns, the "places an order" trigger, validation).
- Web `IntegrationsPage.test.tsx` (4): keys, webhooks and requests listed; a new key shown once with the chosen scopes; analysts see no controls; webhook addresses checked before sending.
- E2E `integrations.spec.ts` (desktop and mobile): a key created in the UI creates a contact through v1 without a session, shows in the request log, and stops working when revoked; a webhook to a name that resolves to loopback is refused by the worker at send time and the delivery log says so.
- Mutation checks (16): the scope check, per-key limit, revoked, expired and suspended-organisation conditions in `app_api_key_by_hash` (replaced in the test database and restored), consent on create and on subscribe, the resubscribe refusal, the import filter, the retry limit, the never-retry failure, auto-disable and the attribution window. All caught once three missing tests were added (AUD-230, AUD-231, AUD-232). After the independent review: 17 more (the bad-key check order, 429 logging, the email-change suppression, four trigger checks in the test database, disable and test-while-off, backdated enrolment, bulk-deletion webhooks, two worker guards, the upsert lock, attribution visibility, a swapped route scope), all caught; a second out-of-attempts guard in the claim was redundant and removed. Not covered by an automated test: the 10,000 cap on endpoint counts (checked with `EXPLAIN`).

## Billing and plan limits (slice 19)

- `test/billing.test.ts` (42), through HTTP and the worker's jobs with the fake provider (which, like Paystack, makes the subscription when a plan payment succeeds and can hold it back to simulate the delay): plans read from the database; every limit refused with `PLAN_LIMIT` and the right details (contacts from the app, imports and the API; users, pending and renewed invitations; audiences; automations; integrations; monthly API requests in their own table); a full form answers exactly as for a known address; parallel creates never overshoot, and a second check waits for the first transaction's lock; monthly emails checked at dispatch and in delivery, which pauses and later resumes, with paused campaigns rotated; checkout completed only on an explicit success that matches (amount, organisation, plan, customer), idempotent, declined and abandoned attempts not final, expired checkouts still applied, a superseded cheaper payment stopped; the provider's subscription found after the checkout (with decoys from another customer and plan), a webhook before its checkout deferred and applied, one customer's two organisations kept apart; upgrades, downgrades (undone when they fail part-way, kept active when the old plan stops, one change at a time), cancellation and resume; webhooks with a bad signature or a non-object body refused, stored once, re-read from the provider (renewal and invoice, old-price renewal, failed payment and grace, the grace end stopping the subscription, a later charge restoring or flagged), unmatched events given up after a day; due subscriptions rotated; usage warnings sent once a period; one email job per recipient; another organisation's invoices and checkouts unreachable.
- Shared `billing.test.ts` (12): effective plan at each status and boundary, meters, remaining, VAT, rand formatting, usage periods. `provider.test.ts` (7): Paystack requests and response handling against a stubbed `fetch`, the signature check.
- Web `AppShell.test.tsx` (2): the Billing nav only with `billing:read`; the failed-payment banner. `BillingPage.test.tsx` (7): plan, meters and invoices; checkout sends the owner to the payment page; a return with a reference is confirmed; past-due warning; admins see no controls; downgrade confirmation; analysts are told whom to ask.
- E2E `billing.spec.ts` (desktop and mobile): a Free organisation verifies its email, subscribes to Starter through the test payment page, gets a receipt email and opens its invoice, cancels and keeps the plan.
- Mutation checks (18): the contact reservation, the limit lock, the amount and organisation checks at checkout, the fake page's organisation check, the webhook signature, the monthly API guard, delivery's quota claim and dispatch's check, disabling the old subscription on upgrade, the warn-once condition, re-reading the provider, the cancel status check, adoption by customer and by plan, the form, invitation and acceptance limits. Four were missed at first and got tests (AUD-249). After the independent review, 25 more on its fixes (adoption filters, holder check, cancel guard, event deferral, downgrade undo and lock, pending downgrade, resume, grace end, reactivation, unapplied charges, abandoned and expired checkouts, explicit success, supersede, old-price renewal, sync and campaign rotation, the form answer, invitation renewal, webhook bodies, email fan-out, checkout expiry, test keys), all caught once four tests were strengthened.

## Super-admin portal and monitoring (slice 20)

- `test/admin.test.ts` (20), through HTTP, the definer functions and the worker's jobs: entry with a code, refusal of a reused code, throttling, the session tie (another person's session, the same person's other session, the cookie alone), idle and absolute ends; the app role refused everything but the checked functions; listing, metadata-only views audited; suspension (members, forms, delivery, then resume) and the automation and webhook ticks; plan assignment; domain release (AUD-173); locks (including a session that survived); plans and settings with maintenance and sign-ups; the audit log; monitoring, the worker health endpoint and alert emails with the 6-hour repeat.
- After the independent review, `admin.test.ts` (34) adds: the app role submitting guessed codes for a chosen user and session (refused and counted, nothing opened), the internal functions refused, the SQL HOTP against the RFC 4226 vectors and the TypeScript reference, eight parallel wrong codes counted as exactly five, failed and replayed codes audited as platform actions, idle time kept by checks and background requests, the 8-hour end, the ordinary session's end, a stolen cookie touching nothing, the request's address in audit rows, a missing reason refused on all seven change routes, wildcard searches, the 30-day domain rule (SMTP, DNS error, abandoned), plan assignment refused over `non_renewing` and `past_due`, suspension stopping a Paystack renewal, webhooks due in a suspension not sent late, the date sweep skipping a suspended organisation (with a control), warning to critical, and the error log's limit and swallowed failures.
- `lib/totp.test.ts` (4): RFC 6238 vectors, base32 (the code is checked in the database). `admin/monitoring.test.ts` (6): each threshold. `account.test.ts`: the role check flags admin drift, `organisations.status` and EXECUTE on the internal admin functions.
- Web `AdminLayout.test.tsx` (7): non-admins see "Page not found", code entry and a wrong code, a lapsed admin session asks again, saving a plan and a setting (each needs a reason), the suspend answer's billing message. `AppShell.test.tsx`: the banner and the admin link.
- E2E `admin.spec.ts` (desktop and mobile): an administrator granted as the CLI does enters a computed code, opens monitoring, suspends an organisation (its member sees the notice), finds it in the audit log, reactivates and leaves; customers find no portal. `admin-screenshots.spec.ts` writes `docs/screenshots/admin/`.
- Mutation checks (14): session tie, replay step, AUD-023 policy, delivery, form and both tick filters, maintenance gate and exemption, alert repeat window, the lock filter; all caught (AUD-274).

## Account settings (slice 22a)

- `test/settings.test.ts` (11), through HTTP: a name with a header injection refused; a password
  change needs the current password, keeps the session it was made in, ends the others, voids an
  earlier reset link and emails a notice; wrong current passwords count towards the sign-in limit
  (429 for the right password and for sign-in too); an email change takes effect only when the
  link in the new inbox is opened, only the newest link works, a cancelled change has none, links
  sent to the old address die with it, the previous address is told; an address another account
  uses gets a notice (no link, naming no one) and the request is answered the same; an address
  taken after the link was sent is refused with 409; a rename keeps the slug, is audited with both
  names, and is refused to a marketing manager.
- Seven mutation checks, each caught: the session kept by a password change, the password needed
  for an email change, wrong passwords counted, the rename permission, the taken-address notice,
  and reset links voided by an email change and by a password change.
- After the independent review, `settings.test.ts` (14) adds: a pending change cancelled by a
  password reset and by a change (the link already sent fails), a link refused for a locked
  account, an expired request (and no longer shown) and an address no longer pending; the current
  address warned at request time; addresses in the audit rows and a cancelled change audited; a
  taken address left pending like any other; verification links voided too; a rename refused for
  an organisation that is no longer active. The context lowers the sign-in failure limit to 3, so
  the shared-throttle test's 429 can only come from that throttle. `admin.test.ts`: a lock cancels
  a pending change and its link. Ten more mutation checks, each caught (one on the lock function in
  the test database).
- `tenancy.test.ts` pins the new column's grants; the security matrix lists the account routes as
  self-service and the confirmation as public by token.
- Web: `AccountPage.test.tsx` (3), `OrganisationSettingsPage.test.tsx` (3),
  `ConfirmEmailPage.test.tsx` (2, nothing is sent until **Confirm new address**). E2E `account.spec.ts`: rename, name, password and an email
  change through the real inbox, then sign-in with the new address and password, on desktop and
  mobile.

### Two-factor sign-in (slice 22b)

- `test/mfa.test.ts` (10): setup needs the password and returns the secret `no-store`; a wrong
  code does not turn it on; a right one gives ten distinct codes, ends other sessions, emails and
  audits; only hashes are stored; a restarted setup forgets the old secret and a new setup is
  refused while on. Sign-in: no session and a strict `HttpOnly` challenge cookie after the
  password; a wrong code, a replayed step, a used, missing or expired challenge and a locked
  account are refused; five wrong codes refuse a right one; a recovery code (spaces, dashes and
  case ignored) works once, is emailed and counted; an account without it signs in with the
  password. Managing: new recovery codes void the old; turning off needs the password and a code.
  Database guards: the app role cannot read the secret, call the internal checker or write
  `mfa_enabled_at`, and a short secret is refused.
- `admin.test.ts`: an administrator's reset needs a reason, clears everything, is audited as a
  platform action and emails the user. `tenancy.test.ts`: no app-role privileges on the two secret
  tables; `mfa_enabled_at` readable, not writable. Security matrix: the code step is public by
  challenge cookie, the four account routes are self-service. Template test for the five notices.
- Web: `TwoFactorCard.test.tsx` (2), and two more `LoginPage.test.tsx` cases (the code step, and a
  timed-out challenge going back to the password).
- E2E `two-factor.spec.ts` (desktop and mobile): set up with the key shown, sign in with a code,
  then with a recovery code once.
- Eleven mutation checks, each caught: the code step skipped at sign-in, the challenge used twice,
  its expiry, the lock between the steps, the password for setup and for turning off, other
  sessions kept, the recovery-code notice; and in the test database's checker, replay allowed, the
  wrong-code limit removed, and a recovery code reused.
- After the independent review: `mfa.test.ts` (13) builds codes from an explicit time step (no
  30-second boundary flake) and adds: the fifth wrong code pauses checks with the real
  `Retry-After`, audits and emails the owner, while a recovery code still works; the hour-long
  pause from the third in a day, cleared (with the sign-in in progress) by a password reset; a
  sign-in in progress ended by a password change and by turning it off; the `none` outcome.
  `src/modules/auth/mfa.test.ts` (3): the production cookie (`__Host-`, `Secure`), recovery-code
  hashing and the wait wording. `admin.test.ts`: administrators and oneself refused, a user without
  it refused with no audit or email, a waiting sign-in ended by the reset. `LoginPage.test.tsx`: the
  email kept after going back. Nine more mutation checks, each caught (four on the database
  functions in the test database). The mutation scripts ran from a scratch folder and are not kept
  in the repository.

## Security test pass (slice 21d)

`apps/api/test/security-matrix.test.ts` checks every registered route (218): 401 without
credentials (also with an empty body, so the session comes before the input), 403 without an Origin
on browser writes (`ORIGIN_REJECTED`), the super-admin portal closed to organisation owners, the
permission check's 403 for a read-only member on every write (valid bodies) and on exports,
billing, audit and integrations, on the signed-in routes another organisation's ids in paths
answered 404 and in the bodies of the attacker's own resources refused exactly as ids that do not
exist, with the victim's data unchanged, and no server error or prototype pollution from hostile
input sent with real ids. A new public route must be named in the test with
its reason. `tenancy.test.ts` pins the application role's database privileges, and CI re-runs the
setup script before running that file again (AUD-272). E2E adds suppression: a suppressed contact is
left out of a campaign and receives nothing. Results: [security tests](quality/SECURITY_TESTS.md).

## Production packaging (slice 21a)

- CI job `deploy`: ShellCheck on every deployment script, hadolint on the `Dockerfile`, both images
  built, `nginx -t` on the web image with its start script, the app image loading its compiled
  code, and `docker compose config` with the example env files.
- Manual verification on a workstation (`deploy/compose.local.yaml`, ADR-0018 lists every check):
  the full stack with production settings, HTTPS and STARTTLS through a throwaway CA; registration,
  email verification and the admin portal through Nginx; Chromium over 14 pages with no CSP
  violations; a backup restored into a recreated volume with row counts, grants, RLS, passwords
  and TOTP secrets checked; `update.sh` and `rollback.sh`; a worker crash and restart.
- Not yet verified: Let's Encrypt issuance and renewal, a real VPS, delivery through a real provider.

## Open-findings pass (2026-12-27)

- `retention-purges.test.ts`: finished invitations purged after 30 days, pending and recent ones kept (AUD-037); the shared counter: two counters with one scope share a window, a refused hit is not stored, keys are stored only as 32-byte hashes, the application role cannot read the table, old windows are purged (AUD-228).
- `webhooks.test.ts` and `automations.test.ts`: a call over the per-host limit is held 30 seconds without spending an attempt or counting against the endpoint, then sent as attempt 1; the database limit per organisation and host and per host, host compared lower-cased (AUD-203).
- `mfa.test.ts`: the setup QR code is an SVG with no script or links (AUD-399); requiring two-factor sign-in needs it on the caller, refuses members without it with `MFA_REQUIRED` while account routes still answer, and is changed only by those who may update the organisation (AUD-400). `admin.test.ts`: the users list shows who has it on.
- `settings.test.ts`: the undo link restores the address, ends every session, sends a reset link, is used once, is not a confirm token, and is refused once another account took the address (AUD-387).
- `contacts.test.ts` history paging (AUD-055); `sections-brand.test.ts` default promotion and unreadable kits (AUD-131); `dns-check.test.ts` and `domains.test.ts` SPF lookups, `sp=`, strict alignment (AUD-177, AUD-178); `providers.test.ts` SES without Mailora's DKIM signature (AUD-183); `migration-0038.test.ts` (AUD-451).
- Web: `Tabs.test.tsx` (tab and menu keyboard, AUD-134), `UsersPage.test.tsx` (AUD-373), `AppShell.test.tsx` gate, `OrganisationSettingsPage.test.tsx`, `UndoEmailChangePage.test.tsx`, `TwoFactorCard.test.tsx`, contact history and brand kit pages.
- E2E: the embed pop-up keeps Tab inside until closed (AUD-229); the domain test reads the record values only.
- Mutation checks: the two-factor requirement turned off, the undo token accepted as a confirm token, SES signing as well; each caught.
- After the independent review: `settings.test.ts` A→B→C with the attacker undoing first, a late notice sending no link, two-factor turned off only when set up around the change, the old password refused, locked accounts refused, `app_mfa_clear_for_undo` refused outside an undo; `webhooks.test.ts` held calls not spending the organisation's allowance and showing "Waiting"; `sections-brand.test.ts` no unreadable default; `mfa.test.ts` an owner without two-factor refused, two-factor status hidden from analysts; `Tabs.test.tsx` menu items out of the tab order. Mutation checks, all caught: password kept, newer undo links kept, late link sent, locked account allowed, ceiling read skipped.

## Slice A: audit log and automation activity (2026-12-27)

- `audit.test.ts`:
  - entries in words, with their actor, newest first;
  - paging through rows that share a time, without skips or repeats;
  - filters by category (`_` taken literally), member and dates;
  - UTC days in sessions at UTC+14 and UTC−11, and impossible days refused;
  - each actor kind, including a former member whose email never appears;
  - staff rows without the administrator, reason, details or address, also when not named
    `admin.*`;
  - `audit:read` required, no other organisation's rows, tampered cursors refused.
- `analytics.test.ts`: automation runs entered and finished in the period and the one before,
  contacts in a run now, the busiest automations, and no other organisation's runs.
- `security-matrix.test.ts`: the cross-organisation snapshot includes the audit log, less the
  victim's own export rows.
- Web:
  - `AuditLogPage.test.tsx`: rows, details (nested values dropped), each actor kind, older
    entries, filters through the address, every page of members, a former member chosen in the
    address, and members without the permission;
  - `AnalyticsPage.test.tsx`: the automation card's figures, changes, table and quiet state, and
    failures of older runs;
  - `AppShell.test.tsx`: the Audit log link only for those who may read it.

## Slice B: background exports (2026-12-27)

- `exports.test.ts` (the real worker handler, a real store in a temporary folder):
  - a contacts export asked for (202), built, listed with its rows and size, downloaded with its
    headers, formula cells neutralised, files 0600 in 0700 folders, no work files left, the ready
    email linking to **Exports** without the data, and both audit entries;
  - other members of the organisation and other organisations see nothing, through the routes and
    in the database (RLS with another person's id);
  - permissions when asking, when building (a demoted member gets a failed export in words and no
    file) and when downloading (403);
  - foreign audiences, unknown campaigns, unknown filters and kinds refused; the fourth unfinished
    export refused (429) and allowed again once built;
  - the campaign activity file, and the audit file without staff reasons or addresses;
  - not ready (409), past its time (410), expiry deleting the file, removal deleting it, strays and
    crashed builds' work folders swept, old rows purged;
  - an export deleted while it is built keeps no file;
  - after the independent review: builds that fail for a locked account, a suspended
    organisation or a missing two-factor sign-in; a three-page export checked again on each page
    (demoted, deleted or aborted at page two: it stops there); a job run twice, also after its
    export was built; too large, no free space, a work folder that cannot be made, and a store
    that fails (failed, never left running, nothing left behind); the search text dropped after
    the build; six asks at once letting exactly three through, and the cap of ten kept; no update
    or delete through the database for another person; builds cut off by a crash failed by the
    cleanup, a running one left alone; a 7.5-day-old file kept; no download recorded when the
    file is gone.
- `export-store.test.ts`: random keys of the checked shape and paths refused; the S3 store writes
  without an ACL and reads back; the configuration refuses an S3 export store without a bucket or
  with the image bucket.
- `security-matrix.test.ts`: the new routes in every matrix (an export of the victim's in the
  cross-organisation check; removing one's own export counted as self-service).
- Web: `ExportsPage.test.tsx` (each state, download link, remove after confirming, empty state);
  `ContactsPage.test.tsx` and `AuditLogPage.test.tsx` ask for exports with the filters shown.
- E2E `exports.spec.ts`: export contacts, wait for the worker, download the file and read it.

## Slice D2: transactional emails (2026-12-27)

- API `transactional.test.ts`: the checks (no audience, no unsubscribe link needed, the data tags
  known and an undeclared one still unknown); settings of the other kind refused; started, never
  scheduled; both kinds listed. Sending: refused before it starts, unknown fields and long values
  refused, a new address made a contact in no audience, an unsubscribed person still sent to, two
  messages to one person, an idempotency key returning the first message, the data in the subject
  and email with a fallback, no list headers, the status route, data deleted once sent, still
  open afterwards, usage counted. Suppressed addresses skipped; locked while live, changeable while
  paused with requests kept and no delivery queued, a broken change refused on resume, the changed
  email sent after it; stopped emails refusing requests and their waiting data deleted. Another
  organisation's email and message, a regular recipient not a message, `campaigns:send` to start,
  the monthly email limit. The scope table in `api-v1.test.ts` and the route matrix cover both
  routes.
- Web `CampaignPage.test.tsx`: data fields instead of recipients, adding a field (invalid and
  repeated keys refused), the example request, starting; locked while live, changeable while
  paused. `CampaignsPage.test.tsx`: the kind sent on create.
- Mutation checks, caught (17 of 17): the unsubscribed exemption, list headers, data kept after
  sending, completing instead of staying open, no idempotency, undeclared fields, a regular
  recipient read as a message, delivery queued while paused, the monthly limit, no new check and
  render on resume, data kept on cancel, the unsubscribe rule, settings of the other kind,
  scheduling a transactional email.
- After the review: ten concurrent requests; a request bringing a delayed delivery run forward;
  data kept through a temporary failure and escaped in the email; waiting data deleted with its
  contact (the trigger dropped in the test database made it fail); the 32 KB limit as 400; a key
  reused for another address refused and a retry replayed after a stop; waiting messages counted
  against the month's emails; no change while Mailora resumes it by itself (API, design lock and
  web); link numbers kept across versions, with an old URL reused in the new one; a render failure
  pausing, never failing or deletable; a render of a replaced version not stored, a run stopping
  when its render is replaced, a render stored first by another run used; the preview knowing the
  data tags (and not another organisation's design). Web: start disabled while the checks fail.
- Mutation checks of the fixes, caught (13 of 13): link numbers not kept, a replaced render stored,
  a stored render not reused, no stop on a replaced render, failing instead of pausing, key reuse,
  waiting messages not counted, no wake, the preview's unsubscribe filter, the contact trigger
  (dropped in the test database), and the three strengthened earlier ones (delivery queued while
  paused, the unsubscribe rule, scheduling refused for its own reason).

## Slice D1: A/B tests (2026-12-27)

- API `ab-tests.test.ts`: the checks (subject missing, versions alike, a different sender name
  making a version, unknown merge tags named by version, untracked metric, too few people), the
  settings' limits, back to a plain campaign; the winner by rate with ties and no data going to A;
  a 200-recipient test (random sample split 50/50, the rest held, each version's subject and
  sender name, the next run at the decision time, nothing sent early, the decision by human
  clicks, everyone else sent the winner, results kept to the sample, the audit with rates); a
  person choosing early (permission, once, an unknown version, a paused campaign staying paused);
  failing at queue time when too few are left; duplicates keeping the test.
- After the review: the sample random by contact; the wait starting once the sample has gone
  (also after a long pause); scanner clicks not counted; a version without a sender name using
  the campaign's; held recipients claimed in batches with the winner (nothing rewritten at
  once) and counted as waiting; results kept as decided; a waiting delivery job brought forward
  by a person's choice; a cancelled test leaving held recipients unsent; the person's audit.
- Web `CampaignPage.test.tsx`: setting up versions B and C and saving the whole test, the check's
  issue shown with it, the results table and choosing a winner, a decided test without choices.
- Mutation checks, caught (21 of 23): nobody held, no version subject or sender, a tie to the
  later version, deciding early, waiting a minute instead of until the decision, choosing twice,
  no too-few check at scheduling or queue time, results not of the sample, a paused campaign
  restarted by a choice, versions alike, the wait from queue time, scanner clicks counted, no
  sender fallback, a sample not random, no wake on a choice, held claimed without the winner,
  results not kept, held never claimed. Not caught: the route needing `campaigns:write` instead
  of `campaigns:send` (no role has one without the other), and the hand-over after a decision
  when a run ends with only held recipients (reached only when a person chooses during a run).

## Slice C: conditional content (2026-12-27)

- Shared `conditions.test.ts`: every operator, ignoring case and spaces; all and any; rules on
  anything but contact fields refused; regions kept or dropped per recipient, dropped when the rule
  is missing, kept for previews and exports; markers of another render left alone and stray ones
  removed; a contact value that imitates a marker stays text; blank lines collapsed in plain text;
  rules described in words; the linter's two checks.
- `render.test.ts`: one render, markers surviving MJML's minify, and each contact's HTML and text
  holding only their rows; an unknown field reported; documents without rules unchanged.
- API: `delivery.test.ts` sends two contacts with different custom-field values different rows (and
  neither gets the other's); scheduling refused for a rule on a missing field;
  `campaigns.test.ts`: test emails show every row.
- Web `ShowToSection.test.tsx`: only contact fields offered, with labels; rules added, changed and
  removed; the sentence; back to everyone; the preview's **Sections** control.
- After the review: the unsubscribe link counted only outside conditional rows, the warning when
  every row is conditional, spaces-only values, rules left out of saved sections and kept on
  update, reserved field keys, a yes/no rule delivered, a field used by a sending campaign refused
  deletion (and allowed once sent), tags/divs/cells/Outlook comments balanced for every
  recipient, and the builder's yes/no, date and missing-field controls.
- Mutation checks, all caught (8): an invalid rule kept, `is not` inverted, case-sensitive
  comparison, all treated as any, no resolution before filling, no markers in HTML, none in text,
  test emails without every row.

## Email in tests (slice 5)

- **API integration tests:**
  - Most tests run queued jobs through the real handler into an in-memory mailer (`deliverQueuedEmails`).
  - One test runs the real worker against an in-process SMTP server (`test/mail-catcher.ts`, built on `smtp-server`).
- **E2E:**
  - Playwright starts the worker and `e2e/mail-sink.ts`, an SMTP sink bound to 127.0.0.1 with JSON over HTTP.
  - Tests read the emailed links from the sink. Nothing is ever relayed.
- **Guard test:** `apps/api/src/shared-resolution.test.ts` fails if the API tests ever resolve `@mailora/shared` to its built `dist/` instead of its sources.

## Slice D3: RSS campaigns (2026-12-27)

- Shared `rss.test.ts`: the next check in a time zone, strictly after now, across a daylight-saving
  change and on a skipped hour; settings (https feed, known time zone, at most 10 posts); feed text
  made plain with no merge tag possible; long text cut at a word; only plain http(s) links; the
  block added once after the first row; expansion into heading, summary, button and dividers with
  unique ids, and without summary or button when turned off.
- API `rss.test.ts`: RSS and Atom parsing with markup, merge tags and bad links removed, non-feeds
  refused; new posts chosen (dated after the start, not seen, newest first, at most the limit,
  undated posts at the first check only remembered); the feed fetch refusing http and local
  addresses. Created with the block and the creator's time zone; checks for the feed; settings of
  other kinds refused both ways; never scheduled; listed with its kind; the block refused in a
  regular campaign. Started, locked while active, not read before due, an issue made with the
  parent's audience and the posts newest first, its dispatch queued and then freezing two
  recipients, the parent's state and issue list, issues off the main list, the issue linking back,
  no second issue for the same posts, the audit entry. A feed that cannot be read, or is not a
  feed, recorded and cleared once readable. No issue when paused while the feed is read; a leased
  campaign not checked twice. Resume skipping missed checks and queuing no delivery; delivery
  skipping the kind; stopped campaigns never checked; issues kept when their RSS campaign is
  deleted.
- Web: `CampaignPage.test.tsx` (feed and schedule instead of an A/B test, saving the schedule,
  starting; the active banner, last error and issue list; an issue linking to its RSS campaign),
  `CampaignsPage.test.tsx` (created in the browser's time zone; marked in the list),
  `Library.test.tsx` (the block offered only in an RSS campaign's email).
- Mutation checks, caught (19 of 19, after two weak assertions were strengthened: the resume test
  looked for the wrong queue name, and the old-post assertion was hidden by the post limit):
  delivery skipping the kind, resume waking delivery or keeping a missed slot, issues on the main
  list, the block allowed elsewhere, the size check, old posts sent, the undated past sent, no
  status recheck, no lease, errors forgetting posts, the email name limit, a failed read counted as
  checked, no catch-all, no entity decoding, no relative links, a feed on a regular campaign,
  scheduling an RSS campaign, the campaign limit ignoring RSS campaigns.
- After the review: entities, CDATA, escaped HTML, a relative Atom link and a declared encoding;
  a failed first read then an undated feed sending nothing; a 120-character name; an unexpected
  error recorded with the next slot; the campaign limit keeping the posts for the next check; a
  suspended organisation's feeds not read; an email too large with the most posts; the block in an
  automation email; brace runs, character-safe cutting, undotted link hosts, a weekly slot across
  a daylight-saving change and the largest posts fitting (shared).

## Slice E1: soft-bounce limit (2026-12-27)

- API `delivery.test.ts` (SES events): soft bounces counted once per message and marking the
  address bounced at the limit with a history entry; a delivery to the same address resetting the
  count; the setting validated (2–10 or never), applied, returned and audited; only
  `deliverability:manage` may change it; a changed address resetting the count; the default of 3;
  refusals of the message not counting; a hard bounce after a soft one; nothing counted for a
  deleted contact or a changed address; nothing reset by a delivery to an old address, a repeated
  delivery or several destinations; the cap at 100; reactivation resetting the count.
  `tenancy.test.ts` asserts the column grant. Mutation checks: 10 of 10 caught.
- Web: `DeliverabilityPage.test.tsx` (the setting saved, read-only for analysts),
  `ContactDetailPage.test.tsx` (the note about temporary bounces).

## Slice E2: bounce mailbox (2026-12-27)

- Unit: `bounce-address.test.ts` (signed addresses: verified only for their row and address,
  look-alike addresses ignored), `dsn.test.ts` (report fields, folded lines, delays, several
  recipients, future dates, status codes mapped, the status part found only in a
  multipart/report), `config.test.ts` (both settings together, SMTP only, TLS in production, the
  mailbox address read), `providers.test.ts` (the envelope sender sent to the SMTP server).
- API `delivery.test.ts` (bounce mailbox): signed envelope senders per recipient; a fake mailbox
  with a hard bounce, a repeat, a soft bounce, a report that fails verification, an auto-reply, a
  delay, an oversized message and a read failure, each applied, deleted or left as designed; a
  changed address suppressed; the time budget.
- After the independent review: the status-code table (sender, routing and protocol codes soft);
  forwarded mail verified against its original recipient; unreadable reports kept; a failing
  message retried once then kept; a report about an unsent recipient kept; presumed delivery
  starting the soft-bounce count again (and not for a message too recent to judge); the shutdown
  signal; config errors never repeating the password, upper-case `IMAP://` refused in production,
  the local-part limit; the adapter's header and stream helpers. Mutation checks: see the review
  log.
- The IMAP adapter (`imapBounceMailbox`) was checked by hand against a local GreenMail server
  (reading, keywords, deletion); it is not in the automated suite.

## Slice E3: SES MAIL FROM (2026-12-27)

- API `domains.test.ts` (with Amazon SES): the MAIL FROM domain set and stored, its records (MX
  with its priority apart) and note shown, readiness unaffected; the MX marked by SES's answer and
  the TXT by Mailora's own lookup (a record not allowing SES does not count, a failed lookup keeps
  the answer); not set again once verified; set again once SES has given up, or when its behaviour
  on a missing MX was changed; an SES refusal keeping a verified state and the domain's own status,
  with the error's name in the outcome; never set on, and no records shown for, an identity
  Mailora did not create; none for a domain too long for the label; none with an SMTP relay (left
  values cleared).
- API `dns-check.test.ts`: the MAIL FROM SPF lookup (case, other terms, look-alike domains, a
  `-include`, no record, a failed lookup).
- Web `DomainPage.test.tsx`: the MX and TXT records, the Priority row, only the host copied, the
  Published state per record, and the card's wording.

## Slice E4: countries in reports (2026-12-27)

- API `geoip.test.ts`: IPv4 and IPv6 ranges at their edges, gaps, `ZZ`, reversed and malformed
  ranges, any line order, mapped IPv4, non-addresses, exact address parsing, plain and gzipped
  files; refused files (the city file's columns, too few columns, a long line, overlaps, too many
  ranges, missing, empty, corrupt or cut short).
- API `analytics.test.ts`: a person's country stored and the proxy's not; IPv4, IPv6 and mapped
  addresses; none for an address not in the database, a scanner or without a database; the
  function dropping a proxy's, a scanner's or a malformed country, and still taking the previous
  release's eight-argument call; the check refusing a country on a scanner's event or a non-code; the report's countries and the CSV section
  with the attribution.
- Web `ReportCard.test.tsx`: the 10 largest countries by name, the rest summed and listed last
  even when largest, DB-IP credited (the new tab announced);
  nothing about countries without any.
- Checked by hand: the real DB-IP Lite file (711 225 ranges) loads in 1.6 s under the API's 192 MB
  heap (60 MB peak, about 20 MB kept) and answers well-known addresses correctly.

## Slice F1: data key rotation (2026-12-28)

- API `secret-box.test.ts`: key ids (stable, distinct, revealing nothing); values under previous
  keys opened, v1 and v2; sealing only under the current key; a value whose key is gone refused
  with a message naming no key; a forged key id; malformed values; bad previous keys.
- API `config.test.ts` and `jobs/config.test.ts`: previous keys parsed (spaces, trailing comma),
  at most three, each a valid key; production refusing a repeat of the current key or the
  development key, without echoing it.
- API `reseal.test.ts`: every sealed column in two organisations sealed again (v1 and v2), each
  opening under the new key alone with its row's context; a second run doing nothing; every
  `_enc` column in the schema listed; an unreadable value named by table and id and kept as
  remaining; a value changed meanwhile left alone; the time budget; the listing function giving
  ids only, and the app role seeing no rows without a tenant.
- Review fixes (AUD-569 to AUD-578): a value sealed outside a rotation opened the way the previous
  release does (`v1`, four parts); paging past organisations whose values no key opens, with one
  organisation a page; running out of time partway through an organisation, and a stopping
  worker; the listing function refusing anything but a key prefix; the worker's log line (the
  previous key reported removable only with nothing remaining or unreadable); scheduling only
  while a previous key is set, with one start job (pg-boss's singleton slot checked by hand to
  drop a second send).

## Slice F2: DKIM key rotation (2026-12-28)

- API `dkim-rotation.test.ts`: a rotation from start to switch with an SMTP relay (new key not
  found, then found; the sealed key moved and still opening under the row's context; the old
  record kept, then removable after a week, then no longer mentioned after 30 days); refusals
  (twice, unverified domain, a campaign manager, another organisation) and cancelling, audited;
  a rotation cancelled, or replaced, while a check runs left alone; a wrong new record warned
  about; removal of a domain deleted mid-rotation naming every selector. With SES: the new key
  given at the switch, a refusal leaving the rotation for the next check, the domain kept in
  service for 72 hours while SES confirms and not after, removal under a previous selector, a
  switch SES took but the database did not record finished without sending again, an identity
  under the next selector given back the key in use, and an identity not Mailora's never
  switched.
- Web `DomainPage.test.tsx`: starting and cancelling a rotation, the new record shown and
  copyable; no rotation offered for an unverified domain or to members who cannot manage domains.
- Mutation checks: 17 of 17 caught after four tests were added for first-pass survivors.
- Review fixes (AUD-580 to AUD-589): a found but unswitched record shown as such and no longer
  cancellable; the new record needed; one rotation a week; a date and time for the old record and
  the exposure advice; a 409 rather than a wait while a check holds the row; hourly checks in a
  rotation's first week and not after; a check that lost a race carrying on with the switched
  domain; data key rotation of a pending next key; the web page hiding cancelling once found.
  Mutation checks of the fixes: 7 of 7 caught.

## Slice F3: platform email through the SES API (2026-12-28)

- API `mail/mailer.test.ts`: the whole message sent to SES as raw MIME (from, to, subject,
  `Auto-Submitted`, the link), SES's message id returned, no configuration set unless named, the
  named one used, and a refusal failing the send.
- API `jobs/config.test.ts`: `MAIL_TRANSPORT=ses` mapped to the SES transport; `SES_REGION`
  required; the configuration set only with `ses`, and only a valid name; production needing no
  SMTP server with SES.
- Mutation checks: 7 of 7 caught.
- Review fixes (AUD-593 to AUD-600): the shipped empty env lines accepted; the campaigns'
  configuration set refused for platform email; set names checked; the development sender
  refused with SES in production; the SES input's addresses; a failed load tried again; SES's
  error name recorded without its message. Mutation checks of the fixes: 7 of 7 caught.
- Follow-up fixes (AUD-579, AUD-591, AUD-600): key ids differ between installations sharing a key,
  values from another scope still open and a recognised id opens with its own key only; no DKIM
  key is generated for a member without the permission (a pass-through spy on the generator); the
  worker's start check of SES configuration sets (missing refused, other failures only warned, each
  name asked once). Mutation checks: 8 of 8 caught.
