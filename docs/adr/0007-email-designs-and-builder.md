# ADR-0007: Saved email designs with revision checks, and a builder built on the document model

- **Status:** Accepted, implemented (slice 10)
- **Date:** 2026-12-18

## Context

Slice 9 created the validated email document model and the MJML renderer (ADR-0006). Slice 10
is the visual builder (brief §9.1–9.5): a component library, canvas, properties inspector,
drag and drop, inline editing, undo/redo, autosave, device previews, issues and export. Autosave
needs somewhere to save. Several people in an organisation can open the same design, and one
person can open it in two tabs.

Templates, brand kits, reusable sections and version history (brief §9.6–9.7, §10) are slice 11.
Campaigns (slice 12) will copy a design's document when a campaign is created, so later edits
never change what was sent.

## Decisions

### 1. An `email_designs` table, with a revision number for optimistic concurrency

- Columns: `id`, `organisation_id`, `name`, `document` (jsonb), `revision`, created and updated
  by and at. Row-level security is forced, with all four policies (ADR-0003).
- Every write validates the document with the shared `emailDocumentSchema`, so only valid
  documents are stored. Validation errors keep their full path (for example
  `document.rows.0.columns.0.blocks.2.href`), so the builder can point at the problem.
- `PUT /api/designs/:id` must name the revision it was made from. The row is locked
  (`SELECT … FOR UPDATE`) and the save applies only if the revision is still current; otherwise
  the API returns `409 REVISION_CONFLICT` and nothing changes. The UPDATE is also conditional on
  the revision, so correctness does not rest on the lock alone. When several saves of one revision
  arrive at once, exactly one wins; a deterministic test changes the row from another connection
  mid-request.
- **Rejected alternative: last write wins.** It is simpler, but autosave from a second tab would
  silently overwrite the first tab's work.
- **Rejected alternative: real-time collaborative editing (CRDT/OT).** It is far more complex and
  memory-hungry than the 2 GB target warrants. Revision checks make conflicts visible, and the
  builder offers to save the user's version as a copy.
- Limits: 500 designs per organisation, checked under an advisory lock. The list returns only
  summaries (the row count comes from `jsonb_array_length`), never documents.
- Audit: `design.created`, `design.duplicated`, `design.renamed` and `design.deleted`.
  **Content autosaves are not audited:** they happen every few seconds while editing, and the
  revision number and `updated_by` already record who saved last. Version history (slice 11) will
  keep the content itself.

### 2. The builder edits the document directly, through a pure model

- `builder/model.ts` holds pure, immutable operations: insert, move, duplicate, remove, update,
  and set a row's column layout. A reducer adds selection and undo/redo history.
  - Unchanged rows and blocks are shared between versions, so 100 history entries cost little.
  - Edits to one field in quick succession (typing) merge into one undo step.
- Drag and drop uses native HTML5 events, with no library. Drag-and-drop libraries add 10–30 KB
  gzip, and native events cover the canvas's needs.
  - One pure function (`drop.ts`) decides what every drop does, and clicking a library item uses
    the same function.
  - Every drag has a keyboard or click alternative: click to add after the selection; move up or
    down, duplicate and delete in the item toolbar or with shortcuts (Alt+↑/↓, Ctrl+D, Del).
- Inline editing uses `contentEditable`. While an element is focused, React renders the content
  as it was at focus time, so the browser owns the DOM and the caret is never disturbed.
  - Each input is read back through a converter. It keeps only text, bold, italic, underline,
    strike, lists and links that pass `isSafeHref`; anything else, including pasted content,
    becomes plain text.
  - User text is always rendered as escaped React text, never as HTML.
- The canvas is a close approximation of the email, not the rendered output.
  - HTML blocks are never injected into the app; they show as an excerpt.
  - The **preview** shows the real rendered email from `POST /api/email/preview` in a fully
    sandboxed iframe (`sandbox=""`: no scripts, no same-origin access), with sample merge values.
- Inspector inputs that need a valid value (links, colours, numbers, image addresses) keep a
  local draft, and write to the document only once it is valid. Autosave also checks the whole
  document against the schema before sending, so an invalid document never leaves the browser.
- The builder is a separate lazy chunk (about 27 KB gzip) and full screen, outside the app shell.

### 3. Autosave

- Saves run 1.5 s after the last change, or at most 10 s after the first unsaved change while
  editing continues. One save is in flight at a time; changes made during it are saved straight
  after.
- On a revision conflict, autosave stops. The builder offers "save my version as a copy" or
  "discard my changes and load the latest".
- Network or server errors are retried with backoff (2, 5, 15, then 30 s). Invalid or too-large
  designs are not retried until the design changes. A deleted design (404) or lost edit rights
  (403) stop saving, with an offer to save the user's version as a new design.
- Pending changes are saved when leaving the builder within the app, including edits typed while a
  save was in flight. Leaving while changes cannot be saved (error, invalid, conflict, failed) asks
  first; closing the tab with unsaved changes asks too.
- The design name is checked with the shared schema before it is sent, so a bad name never blocks
  saving the document.

## Consequences

- One design has one current version. Version history, templates and reusable sections are
  slice 11 work, and will reference designs or copy them.
- **Images are linked by https address.** Uploads, an image library and optimisation need object
  storage and an image pipeline, which are planned with slice 11. The editor loads images from
  their hosts with `referrerPolicy="no-referrer"`. The rendered email loads them the same way an
  inbox would.
- **Test sends are not in the builder yet.** They need the delivery engine and suppression checks
  (slices 12–13); the brief forbids sending real email until then.
- Documents are capped at 200 KB of JSON by the shared schema (added after the independent review
  showed valid documents could exceed the API's 256 KiB body limit). The builder reports it before
  sending; realistic designs are far smaller (the largest generated in testing, 496 blocks, was
  110 KB).
- Canvas rows and blocks read a stable context and receive the selection, drop target and issues
  as props, so typing re-renders only the edited block (measured).
- Every row, column and block is a focusable group that is selected on focus, so the keyboard
  alternatives to drag and drop work without a mouse.
- Conditional content is not supported yet. The document model has no conditions; that needs a
  model change and will be considered with automations.
