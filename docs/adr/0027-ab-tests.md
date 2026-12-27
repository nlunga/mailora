# ADR-0027: A/B tests of subject lines and sender names

- **Status:** Accepted, implemented 2026-12-27
- **Date:** 2026-12-27
- **Brief:** §11, campaign types ("A/B testing").

## Context

People want to know which subject line gets more of their list to open or click, and to send that
one to most of the list. The delivery engine (ADR-0010) sends one rendered email per campaign to
frozen recipients, in batches, with at-most-once claims and a sweep that keeps a job alive for
every campaign in delivery.

## Decision

### What is tested

The **subject line** and the **sender name**: up to three versions, A, B and C. Version A is the
campaign's own subject and sender name; B and C each have a subject and, optionally, a sender
name (empty means the campaign's). The email itself, the sender address and the preview text are
the same in every version, so the email is still rendered once. Testing different content would
mean several renders and designs per campaign; it is left for later.

Settings (`campaigns.ab_test`, jsonb, validated by `abTestSchema`): the versions after A, the
**test share** (10–50 % of the recipients), the **metric** (open rate or click rate) and the
**wait** (1–72 hours). Only regular campaigns; never automation emails.

### Checks

Errors that stop scheduling: a version without a subject, merge tags in a version's subject that
are malformed or unknown, two versions alike (same subject and sender name), a metric that is not
tracked (open tracking off for an open-rate test), and fewer than **25 recipients per version** in
the sample. The last is checked again when the campaign is queued, against the frozen count: if
too few are left the campaign fails with a plain reason.

### Sending

1. **Queued.** The freeze statement itself orders the recipients at random
   (`row_number() over (order by random())`), takes the first `ceil(total × share)` as the
   sample, gives them versions in turn (so each version gets the same number, give or take one)
   and marks them `ab_sample`; everyone else is inserted `held`. Each row is written once.
2. **The sample is sent.** Delivery claims only `pending` recipients, so held ones are never
   claimed. Each message takes its version's subject (personalised as before) and sender name
   (the campaign's when the version has none).
3. **The wait starts once the sample has gone**: the first run that finds nothing left to send
   now (only retries, or nothing) sets `ab_decide_at` to now plus the wait, and queues its next
   job for then. A pause, a slow provider or a backlog before that only delays the start, so the
   sample always has the full wait to be opened. Sample recipients still retrying are not waited
   for.
4. **The decision.** The first run that finishes at or after the decision time computes, for each
   version, people who opened (or clicked) of the sample sent that version, counting only opens
   and clicks that looked like a person (`human_opened_at`, `human_clicked_at`; not privacy
   proxies or link scanners, ADR-0012). The best rate wins; a tie, or no data, goes to the earlier
   version. Under the campaign's row lock the winner and those results (`ab_results`) are
   recorded and `campaign.ab_winner_chosen` is audited with the rates. Nothing else is written:
5. **The rest are sent** as delivery claims held recipients in its usual batches once a winner is
   recorded (after any still waiting), giving each the winning version as it claims it. A large
   list is never rewritten in one statement under a lock. The campaign completes when nobody is
   pending, sending or held.

A person with `campaigns:send` can **choose the winner sooner** (`POST /api/campaigns/:id/ab-winner`,
once, while the campaign is queued, sending or paused). It does the same as step 4, records that a
person chose, and wakes the delivery job (bringing forward one waiting for the decision); a paused
campaign stays paused until resumed.

Pausing, resuming and cancelling work as before. A cancelled test leaves its held recipients
unsent (shown as never sent). The five-minute sweep keeps a delivery job for every campaign that
is sending, so a decision is not missed if a job is lost.

### Reporting

The campaign shows each version's subject, sender, sent, open rate and click rate **in the sample**
(the sample's rows keep `ab_sample`, so later sends do not change it): live while the test runs,
then the figures that decided it, kept on the campaign. It shows when the winner is chosen, and
which won and how. The report covers everyone as before. Once decided, held recipients count as
waiting in the delivery progress and log.

## Alternatives considered

- **A separate job for the decision.** Rejected: delivery already runs at the right time (its next
  job is queued for the decision) and the sweep keeps it alive; one place decides.
- **Choosing by total opens or clicks.** Rejected: versions can end with slightly different sample
  sizes, so rates are fairer.
- **Statistical significance before choosing.** Not done: the brief asks for A/B tests, and small
  lists would rarely reach it. The rates and sample sizes are shown, so a person can wait or choose.
- **Content and preview-text tests.** Deferred: they need one render per version.

## Consequences

- A test campaign is `sending` for at least its wait; its delivery shows the held recipients as
  waiting for the test.
- Test emails use version A.
- Duplicating a campaign copies its test, and (since this slice) its tracking settings.
- Migration 0043 replaces the recipients' status check, which scans `campaign_recipients` under an
  exclusive lock (migrations run in one transaction, so `NOT VALID` would not help). On a very
  large table, apply it in a quiet period.
- Migration 0043 adds `campaigns.ab_test`, `ab_decide_at`, `ab_decided_at`, `ab_winner`,
  `ab_winner_by_person`, and `campaign_recipients.variant`, `ab_sample` and the `held` status;
  0044 adds `campaigns.ab_results`.
