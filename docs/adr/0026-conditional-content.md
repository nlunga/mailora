# ADR-0026: Conditional content in emails

- **Status:** Accepted, implemented 2026-12-27
- **Date:** 2026-12-27
- **Brief:** §8, the email builder ("Conditional content where supported").

## Context

Every recipient of a campaign got the same rows, with only merge fields filled in. Showing a
section only to some people (Pro customers, people in one city, contacts without a first name)
meant a separate campaign and a separate segment for each variant.

Mailora renders an email **once** per campaign and then, for each recipient, fills only the merge
tokens recorded with the render (ADR-0006, [Rendering](../technical/rendering.md)). That is what
keeps delivery fast (181 messages a second on one core) and keeps contact data out of the markup.
Conditional content must keep both.

## Decision

### What can be conditional

A **row** (a section), not a single block. Each row can have **Show to**: one to five rules on the
contact's own fields (`contact.email`, `contact.first_name`, `contact.last_name`, or a custom field
`contact.<key>`), matched **all** or **any**. Operators: is, is not, contains, does not contain,
has a value, has no value. Values are compared as text, ignoring case and surrounding spaces
(custom yes/no fields read `Yes` or `No`; dates read as stored). A row
without rules goes to everyone.

Rows are the unit people already arrange, move and save; a block-level rule could be added later in
the same way. Tags, audiences and engagement are not offered: they are not merge values, so
offering them would mean loading more for every recipient at send time. Segments cover those.

### How it is rendered and sent

- `rowConditionSchema` (shared) validates the rules; the field must match `contact.<key>`, so a rule
  can never read `unsubscribe_url` or anything else Mailora fills in. Values are plain text, at most
  100 characters, without control characters.
- The renderer wraps each conditional row between two markers, `{{mlr-<nonce>-if<n>}}` and
  `{{mlr-<nonce>-fi<n>}}`, in the HTML (as `mj-raw` the renderer writes itself, never the author's)
  and in the plain text, and records the rule as `merge.conditions[n]` beside the merge fields.
  The nonce is random for each render.
- `fillMergeFields` first keeps or drops each region for the recipient, **before** any value is
  inserted, then fills the tokens. A contact's data therefore cannot add, close or imitate a
  region, and the existing single-pass rule for merge values is unchanged. A region whose rule is
  missing or invalid is dropped (when in doubt, not shown). Markers without a partner are removed.
- Delivery, automations and the preview all go through `fillMergeFields`, so there is one place
  that decides. Test emails go to team members, who are not contacts: they show **every** row.
- The **HTML file** export keeps every row, without markers: other tools cannot carry the rules.

### Checks

The linter reports, as errors (which stop a campaign being scheduled):

- `CONDITION_FIELD_UNKNOWN`: a rule on a field the organisation does not have (it would hide the
  row from everyone);
- `CONDITION_VALUE_MISSING`: an operator that needs a value without one.

An empty value is allowed in a saved draft, because the builder saves while you type.

### Fields and their values

- Yes/no fields are compared with **Yes** or **No** (as they are filled in), and the builder offers
  only those, with is and is not. Numbers and dates are compared as written (`42`, `2026-12-31`),
  which the builder says beside the value.
- The keys `email`, `first_name` and `last_name` are reserved for custom fields, so `contact.email`
  in a rule is always the contact's address (delivery ignores an older custom field with such a
  key).
- A custom field cannot be deleted (409 `FIELD_IN_USE`) while a campaign that is scheduled, queued,
  sending or paused, or a live automation email, has a rule on it: the rule would otherwise
  quietly read every contact as empty.

### Saved sections

A rule belongs to where a row is used, not to the section: **Save as section** leaves it out, and
updating a row from its saved section keeps the row's own rule.

### In the builder

- Row properties gain **Show to**: **Everyone** or **Only contacts who match**, with the rules and a
  sentence saying who will see the row ("Shown only to contacts where Plan is "Pro"").
- Conditional rows are marked **Shown to some contacts** on the canvas.
- When an email has conditional rows, **Preview** offers **Sections**: **Show every section** (the
  default), or **As a contact with…** and a value for each field the rules use.

## Alternatives considered

- **Render per recipient.** Rejected: hundreds of times the work per campaign, and contact data
  would reach the renderer.
- **Render one variant per combination of rules.** Rejected: the number of variants grows with
  every rule, and each needs storing.
- **A template language in text (`{% if %}`).** Rejected: easy to get wrong, hard to check, and it
  would let authors' text decide markup boundaries.
- **Rules on tags, audiences or engagement.** Deferred: segments cover them, and they would need
  extra reads per recipient.

## Consequences

- A campaign renders once as before. Filling a recipient checks for this render's markers first:
  without any (no conditional rows, or a render stored before this change) nothing more is done;
  with some, one more pass over the HTML and text, and each rule is read once per message.
- Renders stored before this change have no `conditions` and no markers, and are filled as before.
- Recipients who do not match a row's rules never receive its content, links or images; its
  links' click tracking simply never fires for them.
- The plain-text part drops the same rows.
