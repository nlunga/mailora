# Automation engine

An automation follows each contact through a workflow: a **trigger**, then steps such as send email,
wait, check a condition, change tags or fields, or call a webhook
([ADR-0013](../adr/0013-automation-workflows.md)).

Code: `apps/api/src/modules/automations/` (API, enrolment, engine), `apps/api/src/jobs/automations.ts`,
shared rules in `packages/shared/src/automations.ts`; web: `apps/web/src/features/automations/`.

## The workflow

| Triggers                                       | Steps                                                           |
| ---------------------------------------------- | --------------------------------------------------------------- |
| Subscribes to the audience                     | Send email                                                      |
| Tag added                                      | Wait (a duration, or until a time)                              |
| Field updated                                  | Condition: a segment rule, or opened / clicked an earlier email |
| A date (birthday, anniversary), once or yearly | Add tag, remove tag, update field                               |
| Opened or clicked a chosen campaign            | Subscribe to or unsubscribe from an audience                    |
| Submitted a form                               | Webhook (signed HTTPS POST)                                     |
| Placed an order, abandoned a cart              |                                                                 |

The workflow is a **tree** saved as JSON: each step has one way in, and a condition has a yes and a
no branch. `graphIssues` refuses missing steps, loops, a step reached from two places, depth over 40
and unreachable steps. Up to 60 steps per automation and 100 automations per organisation.

**Publishing** copies the draft into `published_graph` and `published_trigger`; the worker reads only
those, so editing never changes what contacts already in the automation follow. A contact on a step
that a publish removed leaves with the reason "That step was removed", and the builder warns first.

## Enrolment

```mermaid
sequenceDiagram
  participant S as Any route, import, form
  participant P as PostgreSQL
  S->>P: BEGIN
  S->>P: change the contact (subscribe, tag, field…)
  S->>P: recordContactEvents (history)
  S->>P: enrolFromEvents → startRuns: one INSERT … SELECT
  Note over P: only active automations, subscribed<br/>and emailable contacts, entry rules
  S->>P: COMMIT (a rolled-back change starts nothing)
```

- **Contact-event triggers** (subscribe, tag, field, form) enrol in the same transaction as the
  change.
- **Other triggers** (dates, campaign activity) are found by `automations.sweep` every minute; orders
  and carts by the events API, only for events from the last 24 hours.
- **Entry rules:** `once` (enter once, ever) or `repeat` (again, but not while a run is live and not
  within 24 hours of the last entry, which also stops two automations that tag each other from
  looping).
- **One live run per contact per automation** is guaranteed by a partial unique index, not by code.
- **Imports never trigger automations**, unless the subscribe trigger's "include imports" option is
  turned on.

## Running

```mermaid
flowchart TB
  T["automations.tick<br/>(every minute + nudge every 10 s,<br/>one at a time)"] --> D["app_due_automation_runs(limit)<br/>due runs of active automations,<br/>interleaved across organisations"]
  D --> C["Claim each run<br/>FOR UPDATE SKIP LOCKED<br/>in its organisation's scope"]
  C --> X{Exit checks}
  X -->|"audience deleted, not emailable,<br/>unsubscribed, step removed"| E[exited, with reason]
  X -->|ok| S[Take one step, commit it<br/>with its history row]
  S -->|wait| W[waiting until wake_at]
  S -->|next step| X
  S -->|end| F[completed]
```

- Runs are rows in `automation_runs` (status `active`, `waiting`, `completed`, `exited`, `failed`,
  `cancelled`). Each step commits on its own with a history row in `automation_run_steps`.
- `AUTOMATION_CONCURRENCY` (2) runs proceed at once; a tick stops after 45 seconds and at 100 steps
  per run.
- **Pausing** an automation stops the tick taking its runs; resuming continues where they were.
- **Counts** ("N here now · M done", runs by status) come from tables kept by triggers, so opening
  an automation never scans its history.

## Steps that send

Each send-email step owns a campaign of kind `automation`, so it reuses the builder, the checks, the
renderer, the [delivery engine](./delivery.md) with its consent re-check and suppressions, one-click
unsubscribe and tracking. These campaigns are hidden from campaign lists and totals but have their
own report. Each time a run reaches the step, one recipient row is added for that run.

Editing a live email makes a draft copy; the next publish swaps it in and retires the old one, which
finishes what it has queued.

## Steps that change contacts

Tag, field, subscribe and unsubscribe steps write the contact's history with source `automation`. A
subscribe step needs the editor to confirm consent, never re-subscribes someone who unsubscribed
from that audience, and never skips double opt-in.

## Webhook steps

A webhook step POSTs JSON about the contact to an HTTPS URL, with the server-side request forgery
guard described in [Webhooks](./webhooks.md#the-request-guard), a 5-second timeout, a
`Mailora-Signature` header and an `Idempotency-Key`. Network errors, timeouts, 408, 429 and 5xx are
retried after 1, 5 and 30 minutes and 2 hours; anything else fails the run, which can then be retried
from that step in the run history.

## Permissions

Editing needs `automations:write`; **publishing and resuming also need `campaigns:send`**, because
they start sending; run history needs `contacts:read`, because it lists people.
