# ADR-0008: Templates as designs, copy-on-insert saved sections, version snapshots and brand kits

- **Status:** Accepted, implemented (slice 11)
- **Date:** 2026-12-18

## Context

Slice 10 delivered saved email designs and the visual builder (ADR-0007). Slice 11 covers the
rest of brief §9.5–9.7 and §10:

- a template library with categories, search, previews and duplication;
- organisation templates, with versioning;
- brand kits (logo, colours, fonts, button style), applied to emails, with consistency warnings;
- reusable, versioned content (saved sections); changes must "not unexpectedly overwrite
  previously sent campaigns";
- version history for designs.

The server is small (2 vCPU / 2 GB). Image uploads and an image library need a storage layer,
image processing within that memory budget, and their own security review. They are split into
slice 11b.

## Decisions

### 1. Templates are designs of kind `template`

`email_designs` gains `kind` (`design` | `template`), `category` (one of ten, templates only,
enforced by a check constraint) and `description`.

- The same builder, autosave, revision checks, version history and limits apply to both kinds.
  Nothing is duplicated.
- Lists are filtered by kind (`GET /api/designs?kind=template`). Limits are per kind: 500 designs
  and 200 templates per organisation, each checked under its own advisory lock.
- `POST /api/designs/:id/duplicate` takes an optional `kind` (and `category`). This gives "save
  as template", "create an email from this template" and plain duplication. A design copied into
  another kind keeps its name; a copy within a kind gets "(copy)".
- Template details (category and description) are saved by autosave with the rest of the design.
  A separate request would bump the revision and make the next autosave fail its revision check.
  Line breaks in a description become spaces (in the field and in the shared schema), so pasted
  text can never block saving.

### 2. Built-in templates ship with the API, not the web bundle

There are ten templates, one per category. They are built from small helpers in
`apps/api/src/modules/templates/library.ts` and validated against the document schema when the
module loads. A broken template therefore fails at start-up and in tests, never for a user.

- `GET /api/templates/library` (`templates:read`) returns all ten with their documents: 41 KB of
  JSON, 5.2 KB gzipped, with `Cache-Control: private, max-age=3600`.
- The templates are typographic and colour-led. Image blocks and button links are left empty for
  the organisation's own; the design checks list exactly those (and nothing else, tested).
- "Use template" copies the document into a new design in the browser, applying the brand kit
  chosen in the dialog (the default kit is preselected), and creates it with
  `POST /api/designs`.

### 3. Thumbnails are the builder canvas, read-only and scaled

Template cards show the canvas component itself, read-only, `inert`, `aria-hidden` and scaled to
260 px. Server-side screenshots would need a headless browser, which is too heavy for the target
server. Thumbnails are a close approximation; the Preview dialog shows the real rendered email in
the sandboxed preview frame. Saved templates fetch their document only when the card nears the
viewport.

### 4. Saved sections are one row, with immutable versions, inserted as copies

- `email_sections` holds the name, category and latest `version`. `email_section_versions`
  holds each version's row; there is no UPDATE policy, so versions cannot be edited.
- Inserting a saved section copies its row into the design, with fresh ids and
  `savedSection: {id, version}` on the row (a new optional field in the document schema). The
  copy is part of the design. Changing the saved section never changes an existing email, and a
  campaign (slice 12) will copy the design's document, so nothing sent can change.
- The builder shows when a newer version exists. "Update to version N" replaces the copy in
  place; it is one undoable edit, refused if it would exceed the email's block limit.
- "Publish changes as version N+1" sends the edited copy with `basedOn`, the version it came
  from. The API refuses with `409 SECTION_VERSION_CONFLICT` unless `basedOn` is still the
  latest, under a row lock, so one person's change never silently replaces another's.
  Simultaneous publishes from the same version: exactly one wins (tested).
- Stored rows never include their own link (the schema strips it) and are capped at 50 KB. An
  organisation can have 100 sections. The builder loads all of them with their latest rows; the
  worst case is 5 MB, the realistic case a few KB per section. The newest 30 versions are kept;
  copies of pruned versions keep working.
- Deleting a saved section leaves copies untouched; the builder offers "Detach".

### 5. Version history: snapshots, not a log of every save

`email_design_versions` holds immutable snapshots (no UPDATE policy) of three kinds:

- `auto`: taken when a save (or create or copy) happens and the last automatic snapshot is
  older than 10 minutes. Autosave runs every few seconds while editing; a snapshot per save
  would be thousands of near-identical rows. A document unchanged since the latest snapshot is
  not snapshotted again. The newest 25 automatic snapshots are kept.
- `named`: "Name this version" snapshots the design as saved now. The builder first saves
  pending changes (`settle()`). There are at most 25 per design; they are never pruned, and the
  oldest must be deleted to name more.
- `restore`: restoring a version first snapshots the current document. These count with
  automatic snapshots for pruning, except the newest, which is always kept. Restore names the
  current revision, so a stale tab gets `409 REVISION_CONFLICT`, and the latest restore can
  always be undone by restoring its snapshot.

Restoring replaces the design on the server; the builder reloads it (a new revision remounts the
editor). From the save before the restore until the reload, the canvas, library and shortcuts are
locked, so nothing typed meanwhile is lost. Named versions, restores and deletions of named versions are audited; automatic
snapshots are not.

Worst-case storage is 51 snapshots × 200 KB ≈ 10 MB per design, before PostgreSQL's TOAST
compression. Realistic designs (20–40 KB) need 1–2 MB each. Per-organisation storage quotas come
with plans (billing slice); until then the counts bound growth.

### 6. Brand kits: apply once, warn afterwards

`brand_kits` holds a validated `kit` (jsonb): an optional logo (an https image address, alt text
and width), six named colours, up to eight more approved colours, heading and body fonts from the
email-safe list, and a button style. An organisation can have 20 kits.

- At most one kit is the default: a partial unique index enforces it, and default changes take
  the same advisory lock as creates, so concurrent "make default" requests cannot collide
  (tested).
- New designs created without a document start from the starter document with the default kit
  applied (server side).
- `applyBrandKit` (shared, pure) sets the email's colours and fonts, every button's style, and
  the image of blocks marked `brandLogo`. It also records `settings.brandKitId`. In the builder
  it is one undoable edit.
- `brandIssues` then reports anything off-brand, per item: colours outside the kit (white and
  black are always allowed), fonts other than the kit's, and buttons styled differently (info).
  These are warnings, never changes: a designer may have chosen them deliberately.
- A design referencing a deleted kit (or one it cannot read) simply has no brand checks.

## Consequences

- One table and one editor serve emails and templates.
- Copies make sent email immutable by construction, at the cost of explicit "update this copy"
  steps. Global "update everywhere" is deliberately not offered.
- History is coarse (10-minute snapshots plus named versions). Fine-grained undo stays in the
  builder's in-memory history.
- Brand kits reference images by address; the logo is fetched from the user's host when shown in
  the builder (the existing known gap, AUD-120) until uploads arrive in slice 11b.
- Version and section storage is bounded by counts, not bytes; byte quotas come with billing.
