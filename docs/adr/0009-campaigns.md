# ADR-0009: Campaigns own their email; scheduling freezes recipients; delivery comes later

- **Status:** Accepted, implemented (slice 12). Delivery from `queued` onwards: ADR-0010.
- **Date:** 2026-12-19

## Context

Brief §11 asks for campaigns: compose (sender, subject, preview text, audience, segment,
exclusions), pre-send checks, test emails, send now or schedule, and campaign states. Brief §12
asks for a delivery engine with provider adapters, throttling, retries, bounces and complaints.
That engine is large and sending-critical, so it is slice 13. Slice 12 delivers everything up to
the moment a campaign hands its frozen recipients to delivery, and nothing is sent to contacts.

Constraints: never send to unsubscribed or suppressed contacts; a campaign that is scheduled or
sent must not change underneath its recipients (brief §10: sent emails must not be overwritten);
2 vCPU / 2 GB, so no long-lived per-campaign processes.

## Decisions

### 1. Each campaign owns a private copy of its email

Creating a campaign copies its source (a saved email or template, a built-in template with the
default brand kit, or the blank starter) into a new `email_designs` row of kind `campaign`. The
campaign references it with a unique foreign key (`ON DELETE RESTRICT`).

- The existing builder, autosave, revision checks, version history and preview all work on it
  unchanged. Editing the original never changes the campaign, and the reverse.
- Campaign emails are hidden from the designs and templates lists. Their name follows the
  campaign's (rename refused in the builder, `CAMPAIGN_NAME`), and they cannot be deleted on
  their own (`CAMPAIGN_EMAIL`): deleting the campaign deletes its email.
- Preview text lives in the document (`settings.preheader`), where the renderer reads it. The
  campaign form edits it and bumps the document revision, so an open builder sees a revision
  conflict instead of overwriting it.

### 2. Only drafts change, enforced by row locks

`requireDesignEditable` runs on every write to a campaign email (save, rename, restore, version
name and delete). It needs `campaigns:write` (as well as the design permission) and locks the
campaign row `FOR UPDATE`, refusing with `CAMPAIGN_LOCKED` unless the campaign is a draft.

- Lock order is always the design row, then the campaign row, in the API and the dispatch job,
  so edits and scheduling cannot deadlock.
- Scheduling locks the campaign, so an autosave either finishes first (and the check sees it) or
  is refused afterwards. The builder treats `CAMPAIGN_LOCKED` as final and offers to save the
  user's version as a new design.

### 3. Statuses

`draft → scheduled → queued → (sending → completed)`, with `cancelled`, `failed` and `paused`
reserved. Slice 12 reaches `queued` at most; `sending`, `completed` and `paused` belong to
slice 13.

| Status    | Editable | Deletable | Archivable |
| --------- | -------- | --------- | ---------- |
| draft     | yes      | yes       | yes        |
| scheduled | no       | no        | no         |
| queued    | no       | no        | no         |
| cancelled | no       | yes       | yes        |
| failed    | no       | yes       | yes        |
| completed | no       | no        | yes        |

Unschedule returns a scheduled campaign to draft. Cancel ends a scheduled or queued campaign for
good. Duplicate copies settings and email into a new draft from any status.

### 4. Recipients are counted live and frozen once

A recipient is a contact with a `subscribed` membership in the campaign's audience,
`email_status = 'active'`, and no entry in the organisation's suppression list (matched by
`sha256` of the address in SQL, the same hash as the API's). An optional segment narrows the
audience. Excluded audiences (any membership status) and excluded segments remove contacts.
Unsubscribed, pending, bounced and suppressed contacts can never be included.

- Checks count recipients with the segment's statement timeout inside a savepoint; a slow
  segment becomes a `SEGMENT_TOO_SLOW` issue instead of an error.
- Scheduling sends the count the user confirmed (`confirmRecipients`). If it no longer matches,
  the request is refused with `RECIPIENTS_CHANGED` and the dialog shows the new count.
- At the scheduled time a single `INSERT … SELECT` freezes the recipients into
  `campaign_recipients` (status `pending`) with a 120 s statement timeout. The rendered email is
  not stored yet; slice 13 decides how it renders per recipient.

### 5. Dispatch jobs are enqueued in the same transaction

Scheduling inserts the pg-boss job through the request's own transaction (pg-boss's `db`
option, adapted by `transactionExecutor`), with `startAfter` set to the send time. If the
transaction rolls back, no job exists; if it commits, the job does. Jobs carry ids and the
scheduled time only.

The dispatch handler locks the design and the campaign, then acts only if the campaign is still
`scheduled` for that same time. A job from an earlier schedule (after unschedule and
reschedule, cancel or delete) does nothing. It re-runs every check: if the campaign is no longer
sendable (for example, the audience was deleted or everyone unsubscribed), it becomes `failed`
with a plain reason. Otherwise it freezes recipients and becomes `queued`.

`queued` campaigns wait for slice 13. The UI says so plainly: nothing has been sent.

### 6. Pre-send checks

Errors block scheduling: missing sender name or address, a free-mail sender domain (it fails
DMARC when sent from Mailora's servers), missing subject, malformed or unknown merge tags in the
subject, missing or deleted audience or segment, no recipients, and any error in the email
checks. A missing unsubscribe link is an error for campaigns (a warning in the builder).

Warnings: sender domain not verified (domain verification is slice 14, so this is always shown
for now), subject over 80 characters, sender address missing from the footer.

### 7. Test emails go only to members

`POST /api/campaigns/:id/test` takes up to five user ids, which must be members of the
organisation, so test sends cannot be used to mail arbitrary addresses.

- The API renders the email once per request (in the render pool, one render per user at a
  time) and stores the HTML, text and merge data in `campaign_test_sends` with a job holding ids
  only. The worker fills in each member's own details, prefixes the subject with `[Test]`,
  points the unsubscribe link at `/unsubscribe/test` (a page that explains it does nothing), and
  sends through the platform mailer.
- Stored content is cleared after sending, and rows older than 7 days are purged by
  `app_purge_old_campaign_test_sends` (`SECURITY DEFINER`, fixed `search_path`, executable only
  by the app role) from the hourly cleanup job.
- Limit: 30 test emails per organisation per hour, counted under the organisation's limit lock.
- Added 2027-01-02: `POST /api/designs/:id/test` sends a saved design or template in the same way,
  under the same rules and limit, with `templates:write` and the design's name as the subject. The limit is counted from `test_send_usage`, because test
  sends are deleted with their campaign or design (AUD-614).

### 8. Limits

2,000 campaigns per organisation (archived included), 5 excluded audiences and 5 excluded
segments, 5 test recipients, scheduling at most 365 days ahead. Every change is audited
(`campaign.*`), with the names of the changed fields only.

## Not in this slice

- Delivery, throttling, retries, provider adapters, bounces and complaints (slice 13).
- Sender domain verification (slice 14).
- Sending quotas and plan limits (billing slice).
- A/B tests, automated, transactional and RSS campaigns (later slices; brief §11 lists them as
  campaign types, and each needs the delivery engine first).
- Time-zone-aware delivery per recipient and send-time optimisation.

## Consequences

- Slice 13 starts from `queued` campaigns with frozen `campaign_recipients` rows and a document
  that can no longer change.
- A campaign's email costs one design row and its snapshots; the design limits do not count
  campaign emails (the campaign limit does).
- Counting recipients runs the segment query on each check. With the timeout and savepoint, a
  slow segment degrades to a warning rather than a failure.
