# ADR-0013: Automation workflows: a tree graph published as a snapshot, runs queued in PostgreSQL, one idle campaign per email step

- **Status:** Accepted, implemented (slice 16)
- **Date:** 2026-12-19

## Context

Brief §13 asks for a visual workflow builder:

- **Triggers:** subscription, tag added, field updated, date, campaign activity, form submission and e-commerce events.
- **Steps:** waits, conditions, sending email, adding and removing tags, updating fields, subscribing and unsubscribing, webhooks.
- **Builder:** drag and drop, with a keyboard alternative.
- **Operations:** live progress, execution history, retries, failure handling and duplicate protection.

The constraints:

- 2 vCPU / 2 GB.
- One PostgreSQL database with row-level security.
- pg-boss is already the job system (ADR-0002).
- Delivery already enforces consent, suppression and sending-domain rules for each message (ADR-0010, ADR-0011).
- "Never send marketing campaigns to unsubscribed or suppressed contacts."

Form submissions arrive in slice 17 and e-commerce events in slice 18. The trigger list is designed so they can be added without a migration of existing automations.

## Decisions

### 1. The workflow is a tree, saved as JSON and published as a snapshot

`automations.graph` is `{start, nodes[]}`:

- each node has `next`;
- a condition has `yes` and `no` instead of `next`.

The shared `graphIssues` refuses any of these:

- a missing step;
- a loop;
- a step reached from two places;
- duplicate ids;
- depth over 40;
- steps that cannot be reached.

It also warns about a check placed too soon after the email it checks. Limits: 60 steps and 100 automations per organisation.

A tree rather than a general graph keeps three things simple:

- each step has one path in, so "N here now · M done" is unambiguous;
- removing a step has one obvious meaning;
- moving a step is a cut and paste. A condition moves with its branches.

Merging branches is not supported. Two branches that need the same ending repeat its steps.

Editing never changes what contacts follow:

- **Publish** copies `graph` and `trigger` into `published_graph` and `published_trigger`, and the worker reads only those.
- A contact on a step that a publish removed leaves with the reason "That step was removed". The builder warns about this before publishing.
- The audience is fixed at the first publish, because changing it would silently change who receives the emails already queued.

Saves use a `revision` (409 REVISION_CONFLICT), as designs and campaigns do.

### 2. Each "Send email" step owns a campaign of kind `automation`

A send-email step points to a `campaigns` row with `kind = 'automation'` and `automation_id`. This reuses, unchanged:

- the design and builder;
- the checks (sender, domain, content);
- the renderer;
- delivery's consent re-check and suppressions;
- one-click unsubscribe headers;
- tracking and reports.

Isolation from ordinary campaigns:

- These campaigns are hidden from every campaign route and list by a `regularCampaign()` scope and `kind = 'regular'` filters. Only the test send uses `anyCampaign()`, so an automation email can be tested.
- Analytics lists and totals filter to `regular`. An automation email's own report still works.
- `campaigns_automation_kind` (check) ties the kind to `automation_id`.

**Publish freezes drafts.** It sets status `sending`, stores `sent_document`, sets the audience to the automation's, and records `queued_at` and `started_at`.

**Revising a live email** makes a draft copy that replaces it in the draft graph; at the next publish the copy goes live and the original is retired (it finishes what it has queued). An email can be revised only while the draft still names it, and copies count against the automation's limit of 60 emails, so revising cannot pile up drafts (AUD-210).

**Recipients.** Each time a run reaches the step, the worker inserts one `campaign_recipients` row with `run_id`. The unique indexes allow one row per run, not per contact, so re-entry can send again. Ordinary campaigns keep `(campaign_id, contact_id)` unique where `run_id` is null. The step then queues delivery in the same transaction.

**Idle state.** When its queue is empty, delivery returns `idle` instead of completing the campaign, and marks it for the analytics rollup. Once `automation_retired_at` is set, the next empty queue completes it.

**Editing a live email** makes a draft copy ("Edit a copy"), swaps it into the graph, and on publish retires the old email. People already sent the old email keep its report.

Deleting an automation:

- deletes unsent emails with their designs;
- cancels and retires sent ones, keeping their history.

Deletion is refused while the automation is active.

### 3. Runs are a queue table, claimed with SKIP LOCKED, one committed step at a time

`automation_runs` has one row per contact per entry, with:

- `status`: active, waiting, completed, exited, failed or cancelled;
- `node_id`, `wake_at`, `attempts` and `reason`.

A partial unique index `(automation_id, contact_id) WHERE status IN ('active','waiting')` makes a second live run impossible. Duplicate protection is enforced by the database, not by careful code.

The worker's tick:

1. Runs on a pg-boss cron every minute and on a nudge every `AUTOMATION_POLL_SECONDS` (10 s). The queue's policy is `stately` with one singleton key, so ticks never overlap.
2. Asks the SECURITY DEFINER `app_due_automation_runs(limit)` for due runs of **active** automations only. A paused automation's runs stay due but do not take up the batch, and are not scanned: the function probes an index on `(automation_id, wake_at)` once per active automation. Each batch is shared fairly: at most 25 runs per organisation, interleaved, so every organisation's oldest due run comes before any organisation's second (migration 0020, AUD-208). A short batch does not end the tick; it looks again until nothing is due or the budget is spent.
3. Claims each run with `FOR UPDATE SKIP LOCKED` inside its organisation's RLS scope.
4. Takes steps until a wait, the end or 100 steps. Each step commits on its own with its history row in `automation_run_steps`.

Settings:

- `AUTOMATION_CONCURRENCY` (default 2) runs proceed at once.
- A tick stops after 45 s.

Exit checks before every step:

- the audience was deleted;
- the address is no longer emailable (bounced, complained, suppressed);
- the contact is no longer subscribed to the audience;
- the step was removed.

Re-subscribing does not bring a contact back into a run they left.

Step behaviour:

- **Waits** set `wake_at`. Run history shows "next step at".
- **Conditions** are evaluated when reached. They use either a segment rule (the segment engine, ADR-0005) or "opened/clicked email step X", which looks at this run's recipient row for step X and counts people only, not proxies or scanners, as in ADR-0012. The recipient row records the step that queued it (`campaign_recipients.node_id`), so the check still works after step X's email is revised and republished (AUD-207).
- **Counts** ("N here now · M done", and runs by status on the list) come from two tables kept by database triggers on runs and step history, so viewing an automation never scans its history (migration 0021, AUD-213).
- **Pausing** stops the tick from taking the automation's runs. Resuming continues them where they were. Waits that ended during the pause proceed at once.

### 4. Enrolment happens in the transaction that records the contact's history

Every change that can trigger an automation already goes through `recordContactEvents`:

- subscribe and unsubscribe from any route, import, form or confirmation;
- tags added through the contact, bulk and import routes;
- field updates.

An optional `trigger` (tags added, fields changed) is passed to it. It is not stored. `enrolFromEvents` then calls `startRuns` in the same transaction, so a rolled-back change starts nothing.

`startRuns` is one INSERT … SELECT. Its rows come from a `jsonb_to_recordset` parameter, and it joins:

- the automation, which must be active;
- a subscribed membership of its audience;
- a contact whose `email_status` is active.

Re-entry:

- **`once`:** a contact enters once, ever.
- **`repeat`:** a contact may enter again, but not while a run is live and not within 24 hours of the last entry. This also stops two automations that tag each other from looping.

Imports never trigger automations. The exception is the subscribed trigger with `includeImports`, which is off by default: a welcome series sent to a whole imported list surprises people.

Triggers that are not contact events run in a sweep every minute, through the SECURITY DEFINER `app_swept_automations(after, limit)`, paged by id through every due automation; date automations already swept today are left out (AUD-214). One sweep runs at a time, so a long one delays the next rather than overlapping it:

- **Date** (a date field plus an offset, once or every year). Evaluated once a day per automation in UTC, in batches of 5,000. Dates are compared as text, never cast, so a stored value PostgreSQL cannot read (year 0000) cannot fail the sweep; each automation is swept in its own transaction and a failure is logged and skipped (AUD-205). February 29 birthdays fall on February 28 in other years. With a yearly trigger, re-entry "once" means once a year: a contact enters again 300 days or more after their last entry (AUD-206).
- **Campaign activity** (opened or clicked a chosen campaign, people only). Read from the campaign's recipients (`human_opened_at` / `human_clicked_at`) after a watermark, up to one minute ago. The watermark resets to the publish time whenever the trigger changes or a paused automation is published or resumed, and it never moves back, so neither publishing nor resuming enrols contacts for past activity. A full batch of 5,000 stops just before its last timestamp, so rows tied on it are read again rather than skipped (AUD-209).

### 5. Actions keep the consent rules

**Tags, field updates, subscribe and unsubscribe:**

- They write the contact's history with source `automation` (a new `consent_source` value).
- The metadata records the automation's id and name.
- Field updates use the same validation and merge as the contact form.

**Subscribe** is stricter than a manual subscribe:

- It needs `consentAttested: true` on the step. The builder asks for this, as the contact form does.
- It never re-subscribes someone who unsubscribed from that audience.
- It never subscribes someone still to confirm double opt-in.

**Unsubscribe** removes the contact from the automation's own audience or another one. Unsubscribing from the automation's own audience also ends the run at the next exit check.

**Permissions:**

- Editing needs `automations:write` (marketing manager and above).
- **Publish** and **Resume** also need `campaigns:send`, because they start sending email.
- Run history needs `contacts:read`, because it lists people.
- Automation emails are editable in the builder only with `automations:write`, and only while they are drafts.

### 6. Webhooks: SSRF guard, connection pinning, signing, retries

A webhook step POSTs JSON about the contact and the automation to an HTTPS URL. Running a request to a URL a tenant chose, from inside the network, is server-side request forgery (SSRF) unless guarded.

**Address rules:**

- HTTPS on port 443 only.
- No user name or password in the URL.
- `localhost`, `*.localhost`, `*.local` and `*.internal` are refused.

**Resolution:**

- The host is resolved once. **Every** answer must be public, checked against a `BlockList` of IPv4 and IPv6 private, loopback, link-local (including cloud metadata at 169.254.169.254), shared, documentation, benchmark, multicast and reserved ranges.
- IPv6 addresses are parsed into their eight groups and judged by prefix, so spelling (`::`, hex or dotted tails, case) cannot change the answer. IPv4-mapped and well-known NAT64 (`64:ff9b::/96`) addresses are checked as IPv4. The rest of `::/64` (IPv4-compatible, SIIT) and of `64:ff9b::/16` (local NAT64) is refused, as are site-local `fec0::/10`, `5f00::/16` and `3fff::/20` (AUD-211).
- The connection is **pinned** to the checked address through the request's `lookup`, so a second DNS answer (rebinding) cannot redirect it.
- TLS still verifies the certificate for the host name.

**Limits:** redirects are not followed, the timeout is 5 s for the whole exchange including DNS, and the reply is read to at most 64 KB and discarded. Names are resolved with c-ares (`dns.promises.Resolver`: 1.5 s a try, 2 tries, cancelled at the deadline) rather than `getaddrinfo`, so a slow name server holds no libuv threadpool thread (AUD-212). It reads DNS only, not `/etc/hosts`.

**Signing:** `Mailora-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>`, plus `Idempotency-Key` (unique per run step). The secret:

- is one per automation, generated at the first publish or when an editor first opens it;
- is sealed with `DATA_ENCRYPTION_KEY` (context `automation-webhook:<id>`, ADR-0011);
- is shown only to editors, and can be rotated.

**Execution:**

- The request runs outside any transaction, under a 60 s lease on the run, so it does not hold a connection or locks.
- Delivery is at least once. Receivers drop repeats by the idempotency key.
- These failures are retried, after 1 min, 5 min, 30 min and 2 h, for 5 attempts: network errors, timeouts, DNS failures, 408, 429 and 5xx.
- Any other result fails the run at once: 3xx, other 4xx, or a private address.
- A failed run keeps its step. **Try again** in the history resumes it from that step. A retry that races a new entry for the same contact is refused (409).
- If a publish removes the webhook step while its call is out, the call's outcome is recorded and the contact leaves ("step removed"), as anywhere else a step is removed (AUD-215).

## Deferred (with reasons)

- **Form-submission trigger:** slice 17. Forms do not exist yet.
- **E-commerce triggers:** slice 18. Store events do not exist yet.
- **Retention of `automation_run_steps`:** a finished run's step details are kept for 90 days (`AUTOMATION_LIMITS.stepHistoryDays`). The hourly cleanup, last in its job and with its failure only logged, calls `app_purge_automation_steps` (migration 0038) in batches of 2,000 runs, up to 50 a run: it walks runs that finished more than 90 days ago in `(finished_at, id)` order (index `automation_runs_finished_idx`) from a stored position (`automation_step_retention`), deletes their steps through `automation_run_steps_run_idx`, and never looks at a run again. Runs still waiting keep all their steps; the runs themselves stay. The function never uses a period under 90 days, whatever it is asked. Steps removed this way do not lower the per-step totals: the count trigger skips them through a transaction-local setting, `mailora.step_retention`. Any role can set such a setting, so the application could in principle delete its own organisation's steps without lowering its totals; that would only overstate its own figures, so it is accepted. The "done" figures count every step ever done, minus the kept steps of contacts deleted later (AUD-202, 2026-12-27). The History tab says why an old run shows no steps.
- **A per-host webhook rate limit:** each step is one request per contact. Since ADR-0023 a step is held 30 seconds, without spending an attempt, once its organisation has called that host 60 times in a minute or all organisations 600 times (AUD-203).
- **Webhook ports other than 443:** refused by design for now. Many internal services listen on other ports.
- **Merging branches and A/B splits:** not in the brief's list. The tree keeps counts and editing simple (decision 1).

## Consequences

- Automation emails get the same consent, suppression, domain and tracking guarantees as campaigns, because they go through the same delivery code. They need care in campaign and analytics queries: every new query must decide whether automation emails belong in it.
- Contacts follow a published snapshot, so editing never surprises people already in an automation. Removing a step takes people out of it, and the builder says so before publishing.
- One live run per contact per automation is a database guarantee.
- The worker is bounded: one tick at a time, 2 runs at once, and a 45 s budget per tick. Throughput figures are in PERFORMANCE_STRATEGY.md.
- Webhooks are the first time Mailora sends requests to tenant-chosen addresses. The guard is unit-tested against each range, against private DNS answers and against mixed answers. The pinning was checked by intercepting the socket.
- The worker needs outbound HTTPS (port 443) to arbitrary public hosts. This is documented in DEPLOYMENT_STRATEGY.md.
