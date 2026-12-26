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

## Test emails

Up to five organisation members at a time (`campaigns.test-email`), with a "[Test]" subject prefix.
Merge tags are filled with each member's own name and address, and the unsubscribe link opens a
harmless test page. At most 30 test emails an hour per organisation, recorded in
`campaign_test_sends`.

- Test emails go only to members, never to arbitrary addresses, so the feature cannot be used to
  send unsolicited mail.
- They are sent through the **platform** mail settings (`SMTP_*`, from `MAIL_FROM`), not the campaign
  provider, so they show the content but not the campaign's sender authentication.

## Reports

Each campaign has a report: sent, delivered, opens, clicks, bounces, complaints, unsubscribes, a
timeline and per-link clicks, from `campaign_stats` kept by the analytics roll-up
([Delivery](./delivery.md#tracking-and-analytics)).
