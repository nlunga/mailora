# Campaign engine

A campaign is one email sent once to an audience, optionally narrowed by a segment
([ADR-0009](../adr/0009-campaigns.md)). Sending itself is the
[delivery engine](./delivery.md)'s job; this page covers everything up to it.

Code: `apps/api/src/modules/campaigns/`, `apps/api/src/jobs/campaigns.ts`, shared rules in
`packages/shared/src/campaigns.ts`; web: `apps/web/src/features/campaigns/`.

## Lifecycle

```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> scheduled: schedule or send now<br/>(checks pass, count confirmed)
  scheduled --> draft: unschedule
  scheduled --> queued: dispatch job at send time<br/>(checks again, recipients frozen)
  scheduled --> failed: no longer sendable
  queued --> sending: first delivery run
  sending --> paused: paused by a person,<br/>a provider problem or the plan
  paused --> sending: resume
  sending --> completed: everyone tried
  scheduled --> cancelled
  queued --> cancelled
  sending --> cancelled
  paused --> cancelled
  queued --> failed: email cannot render
```

| Status                             | Email editable | Can delete | Can archive |
| ---------------------------------- | -------------- | ---------- | ----------- |
| draft                              | yes            | yes        | yes         |
| scheduled, queued, sending, paused | no             | no         | no          |
| completed                          | no             | no         | yes         |
| cancelled, failed                  | no             | yes        | yes         |

Duplicate copies a campaign's settings and email into a new draft from any status.

## The campaign's own email

Creating a campaign copies its source (a saved email, a template, a built-in template or the blank
starter) into a private design of kind `campaign`. The builder, autosave, history and preview work on
it unchanged; editing the original never changes the campaign. Every write to it locks the campaign
row and is refused with `CAMPAIGN_LOCKED` unless the campaign is a draft, so an autosave cannot slip
in after scheduling.

## Checks before sending

The campaign page shows the checks live; scheduling refuses while any error remains.

| Errors (block sending)                                                                                    | Warnings                                      |
| --------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| No sender name or address; a free-mail sender domain (fails DMARC)                                        | Sender domain not ready (policy `warn`)       |
| No subject, or unknown or malformed merge tags in it                                                      | Subject over 80 characters                    |
| Audience or segment missing or deleted; no recipients                                                     | Sender address missing from the footer        |
| No unsubscribe link; any error in the email's design checks                                               |                                               |
| Sender domain not ready, when `SENDING_DOMAIN_POLICY=require` ([Delivery](./delivery.md#sending-domains)) | (with `warn`, an unready domain is a warning) |
| Plan limit reached ([ADR-0016](../adr/0016-billing-and-plan-limits.md))                                   |                                               |

## Recipients

A recipient is a contact who is **subscribed** to the campaign's audience, whose address is
**active**, and who is **not on the suppression list** (matched by a hash of the address). A segment
narrows that; excluded audiences and segments remove people. Unsubscribed, pending, bounced and
suppressed contacts can never be included.

- The count is computed live, with the segment statement timeout; a slow segment becomes an issue,
  not an error.
- Scheduling sends the count the person confirmed. If it changed meanwhile, the request is refused
  with `RECIPIENTS_CHANGED` and the dialog shows the new number.
- At send time one `INSERT … SELECT` **freezes** the list into `campaign_recipients`. Just before
  each message the delivery engine checks the person is still subscribed, active and unsuppressed.

## Scheduling and dispatch

```mermaid
sequenceDiagram
  participant U as Person
  participant A as API
  participant P as PostgreSQL
  participant W as Worker
  U->>A: schedule (time, confirmed count)
  A->>P: BEGIN, lock design, then campaign
  A->>P: run checks, status = scheduled
  A->>P: insert campaigns.dispatch job (startAfter = time)<br/>in the same transaction
  A->>P: COMMIT
  Note over P,W: at the send time
  W->>P: lock design, then campaign
  W->>W: still scheduled for this time? checks still pass?
  W->>P: freeze recipients, status = queued
  W->>P: enqueue campaigns.deliver (same transaction)
```

- The job is created inside the request's transaction, so a rolled-back schedule has no job.
- The dispatch job acts only if the campaign is still scheduled **for that same time**; a job left
  over from an earlier schedule does nothing.
- If the campaign is no longer sendable at that moment, it becomes `failed` with a plain reason.
- Times are stored in UTC and shown in the browser's local time zone.

## A/B tests

ADR-0027. When a campaign with `ab_test` is queued, the freeze statement picks a random sample (the
test share), splits it evenly between the versions (`campaign_recipients.variant`, `ab_sample`)
and inserts everyone else `held`. Delivery sends the sample with each version's subject and sender
name; once only retries are left it sets `ab_decide_at` (now plus the wait) and queues its next run
for then. The first run finishing at or after that time records the version with the best human
open or click rate in the sample (ties to the earlier version) and the results
(`modules/campaigns/ab.ts`, in `finishOrWait` under the campaign's row lock); `claimBatch` then
claims held recipients in batches, giving each the winning version.
`POST /api/campaigns/:id/ab-winner` does the same for a person with `campaigns:send`.

## Transactional emails

ADR-0028. A campaign of kind `transactional` has `data_fields` instead of an audience; its merge
tags add `data.<key>` (`transactionalMergeTags`), and its checks skip the recipient count and the
unsubscribe link (`check.ts`). `POST /api/campaigns/:id/start` checks it, stores `sent_document`
and sets `sending`; resuming it after a pause does the same again (`publishTransactional`), and
drops the stored render, because a paused transactional email can be changed
(`isCampaignChangeable`, also used by the design lock; not while paused for `plan_limit` or
`suspended`, which resume by themselves). `PATCH` refuses settings of the other kind
(`requireSettingsForKind`).

Delivery stores a render only under the campaign's row lock and while `sent_document` is still the
one rendered, and reuses a render stored first by another run. Each run keeps the stored render's
`created_at` and `claimBatch` stops it if a newer one replaced it. `prepareTracking` takes the
links already numbered (`known`), so a URL keeps its `campaign_links.idx` across versions. A render
failure pauses a transactional email (`pause_cause = 'content'`) instead of failing it.

API v1 (`modules/api-v1/transactional.ts`) adds one `campaign_recipients` row per request with
`transactional = true`, the request's `data` and `idempotency_key`, after the checks (live email,
declared fields, a repeated key, the month's emails less waiting messages, the address as a
contact), and wakes delivery while sending (`jobs/wake.ts`). Delivery treats the kind as an automation email does (goes idle, rolls up
stats when marked) but skips the subscription check and the list headers, and clears `data`
when the message is settled.

## RSS campaigns

ADR-0029. A campaign of kind `rss` has `campaigns.rss` (feed, schedule, time zone, posts per
email) and state columns `rss_since`, `rss_next_check_at`, `rss_last_checked_at`,
`rss_last_error` and `rss_seen`. `POST /api/campaigns/:id/start` checks it (`rssIssues` in
`check.ts`: a feed, valid settings, the `rss` block), stores `sent_document` (`publishLive`) and
sets the first check with `nextRssSlot`; resume does the same and skips missed slots. Schedule is
refused; delivery skips the kind, and resume queues no delivery job for it.

`jobs/rss.ts` runs on `campaigns.rss-tick` every 5 minutes: `app_due_rss_campaigns` lists due
campaigns of active organisations, checked 8 at a time for up to 4 minutes; each is leased (`rss_next_check_at` + 10 minutes), its feed read outside a transaction
by `protectedFeedFetch` (`fetchImage` with XML headers and a 2 MB limit), parsed by
`parseFeedItems` (`htmlparser2.parseFeed` in the declared encoding, entities decoded by
`entities.decodeHTML`, plain text through `cleanFeedText`, links resolved against the feed's
address and checked by `cleanFeedLink`), and the new posts chosen by `selectNewItems`. Then, under the campaign's row lock
and only if it is still `sending` with the same settings, `createIssue` inserts a regular campaign
(`rss_parent_id`, the parent's settings, `expandRssBlocks(sent_document, posts)`), scheduled now,
and queues its `campaigns.dispatch` job in the same transaction. An exception there is caught:
`recordFailure` notes an error and sets the next slot. `rss_last_checked_at` is set only by a
successful read, which is what makes the first one the baseline for undated posts. The list leaves issues out
(`rss_parent_id is null`); the detail returns `rss` (state and the latest 20 issues) for an RSS
campaign and `rssParent` for an issue.

The block type `rss` exists only in the document model: the renderer replaces it with
`SAMPLE_RSS_ITEMS` (`renderEmailDocument`), so previews and test emails show sample posts, and
`to-mjml`, `plain-text` and `merge` treat it as empty.

## Test emails

Up to five organisation members at a time (`campaigns.test-email`), with a "[Test]" subject prefix.
Merge tags are filled with each member's own name and address, and the unsubscribe link opens a
harmless test page. At most 30 test emails an hour per organisation; each request is
kept in `campaign_test_sends` until sent.

- `POST /api/campaigns/:id/test` (`campaigns:write`) tests a campaign's or automation's email.
  `POST /api/designs/:id/test` (`templates:write`) tests a saved design or template, with its name
  as the subject, and refuses a campaign's email. Both use `sendTestEmail`
  (`modules/email/test-sends.ts`) and share the hourly limit, counted
  from `test_send_usage`, which deleting a campaign or design leaves alone.
- Test emails go only to members, never to arbitrary addresses, so the feature cannot be used to
  send unsolicited mail.
- They are sent through the **platform** mail settings (`SMTP_*`, from `MAIL_FROM`), not the campaign
  provider, so they show the content but not the campaign's sender authentication.

## Reports

Each campaign has a report: sent, delivered, opens, clicks, bounces, complaints, unsubscribes, a
timeline and per-link clicks, from `campaign_stats` kept by the analytics roll-up
([Delivery](./delivery.md#tracking-and-analytics)).
