# ADR-0021: Contact search by prefix, and audience counts kept by triggers

- **Status:** Accepted, implemented 2026-12-27 (revised after the independent review the same day)
- **Date:** 2026-12-27
- **Brief:** §2 (modest hardware), §5 (contacts and audiences); AUD-337, AUD-338, AUD-407–AUD-414.

## Context

The load tests (slice 21b) found the two largest database costs in the user mix, both growing with
the organisation's size:

- the audience list counted every membership on each call, joined to contacts for their email
  status (about 110 ms at 120,000 contacts);
- contact search was `LIKE '%term%'` over the email and the name, which read every contact when the
  term was rare or missing (40–74 ms at 120,000; a common term stopped early).

Trigram indexes do not help: `LIKE` is not leakproof, so under `FORCE ROW LEVEL SECURITY` PostgreSQL
never uses it as an index condition (AUD-047). Neither are `lower()` or `split_part()`, so an index on
an expression is not used either. `starts_with` and the `text_pattern_ops` comparisons are leakproof.

## Decision

### Search matches the start of words (the owner's choice, 2026-12-27)

The contact search box matches when the text is the **start** of the email address, of its domain
(`gmail` or `@gmail` finds `@gmail.com`), of "first last", or of the last name. Case, surrounding
white space and runs of inner white space are ignored; the text is literal (no wildcards). The
middle of a word no longer matches (`son119` does not find `person119@…`). The list and the CSV
export share the filter; segments keep their own operators.

Migration 0034 adds three stored generated columns to `contacts` (`email_domain`, `search_name`,
`search_last_name`) and four `(organisation_id, column text_pattern_ops)` indexes, one of them on
`email`. The condition is `starts_with(column, term)` for each, ORed; the planner turns each into an
index range and combines them. The term is normalised in SQL with the stored columns' own expression
(`lower(btrim(regexp_replace(…, '[[:space:]]+', ' ', 'g')))`), so both sides always agree
(JavaScript folds some letters differently, AUD-078). These functions are immutable, so on a
parameter they are folded to a constant when the query is planned (Drizzle's unnamed statements get
custom plans). A test checks, as the application role and with the list's own condition, that all
four indexes are used as ranges on that constant.

Measured on a local copy with 120,000 contacts in one organisation (plus 30,000 in another), as the
application role, after `ANALYZE`: 0.2–1 ms for rare, missing or common terms (was 40–74 ms for rare
or missing ones); the worst case seen, "first last" matching 2,000 contacts spread through the list,
11 ms.

The alternative kept "contains" through a `SECURITY DEFINER` function using trigram indexes as the
owner: fast for search alone, but as slow as before whenever an audience, tag, status or segment
filter was added, and a privileged function per query. Not chosen.

### Audience counts are kept, as appended changes folded every minute

Migration 0035 adds two tables, readable (only) by the application role, behind forced row-level
security:

- `audience_counts`: members of each audience by **effective state** (the subscription status, or
  `bounced` / `suppressed` when the contact's address is), the folded totals;
- `audience_count_changes`: changes not yet folded, appended by triggers.

The triggers only append: they never update a counter row, so no write locks a counter and no
writers wait for, or deadlock on, each other over counts (an earlier version updated counters in
place; the review found deadlocks between bulk actions and bounces, and that every write to an
audience queued behind the others, AUD-408). `audience_count_changes` has no foreign key on the
audience, so a bounce arriving while its audience is deleted no longer fails (AUD-411).

- Statement triggers on `audience_memberships` (one append per audience and state per statement:
  an import batch of 500 adds a handful of rows). They read the contacts' email status after
  locking those contacts `FOR SHARE` in id order, so a concurrent change of status either waits for
  the membership's transaction or is waited for; each committed transaction adds exactly its own
  change (AUD-407). Their names sort after `audience_memberships_touch_*`, which lock the same
  contacts first. Removals from an audience that is being deleted are not counted (its counts go
  with it).
- Row triggers on `contacts`: after a real change of email status, the contact's memberships move
  from the old state to the new; before a contact is deleted, its memberships are taken off (the
  membership cascade that follows no longer finds the contact, so nothing is counted twice). When
  the organisation itself is being deleted, nothing is counted.
- The worker folds the changes into the totals every minute (`maintenance.audience-counts`,
  `audience_counts_compact`, in batches of 100,000, one fold at a time). The audience list adds the
  totals and any unfolded changes, so it is exact whether or not the fold has run.
- `audience_counts_rebuild(organisation or NULL)` recounts from the memberships in one statement,
  for repair and as the migration's backfill; `npm run counts:rebuild -w @mailora/api` (or
  `node dist/db/rebuild-counts.js` in the `migrate` container) runs it as the owner (AUD-410). The
  list shows a negative figure as zero and logs a warning.
- The automation step that subscribes or unsubscribes now locks the contact with the run, as the
  other membership writers do (AUD-051).

The trigger functions are `SECURITY DEFINER`, owned by `mailora_owner`, with `search_path` pinned;
the application role may execute only the fold.

Measured on the same copy: the audience list's counts 0.1 ms whatever the size (was 108 ms); a fold
of the 150,000-membership seed 15 ms; a full rebuild 150 ms. Inserting 20,000 memberships took
about 10% longer with the triggers; a 2,000-contact bounce burst cost the same within the noise.
Tests compare the counts with a full recount after every kind of change, through the API and in bulk
SQL (seeded), with two-connection interleavings of a bounce and a new membership, and check that
writers taking shared audiences in opposite orders do not wait for each other.

## Upgrade note

Migration 0034 rewrites `contacts` once (one `ALTER TABLE` for the three columns, AUD-409) and builds
four indexes; the migrator runs pending migrations in one transaction, so `contacts` is locked
(reads and writes, sending included) until it commits. On the local copy that took about 2 seconds
for 150,000 contacts: plan on roughly 15 seconds per million, during the usual update window.

## Consequences

- AUD-337 and AUD-338 are fixed; the next database costs in the mix are a few milliseconds each.
- Search finds less than before (no matches inside words). The manual and the search box say so.
- A change made around the triggers (`TRUNCATE audience_memberships`, disabled triggers, manual
  SQL on the counts tables) leaves the counts wrong until `counts:rebuild` is run.
- The stored search columns use the database collation's `lower()`. A collation library upgrade
  that changes case mapping (the usual collation-upgrade advice already applies to indexes) also
  needs them recomputed: `UPDATE contacts SET first_name = first_name` per organisation, or a
  restore into the new version.
