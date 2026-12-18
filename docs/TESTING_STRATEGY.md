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

`npx vitest run --coverage` in a workspace produces a v8 report. Coverage is diagnostic only; no
percentage gate is enforced, to avoid assertion-free tests.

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

## Email in tests (slice 5)

- **API integration tests:**
  - Most tests run queued jobs through the real handler into an in-memory mailer (`deliverQueuedEmails`).
  - One test runs the real worker against an in-process SMTP server (`test/mail-catcher.ts`, built on `smtp-server`).
- **E2E:**
  - Playwright starts the worker and `e2e/mail-sink.ts`, an SMTP sink bound to 127.0.0.1 with JSON over HTTP.
  - Tests read the emailed links from the sink. Nothing is ever relayed.
- **Guard test:** `apps/api/src/shared-resolution.test.ts` fails if the API tests ever resolve `@mailora/shared` to its built `dist/` instead of its sources.
