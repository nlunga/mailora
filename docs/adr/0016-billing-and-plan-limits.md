# ADR-0016: Billing, plans and plan limits (Paystack, ZAR)

- **Status:** Accepted, implemented in slice 19 (items marked † still to be confirmed with Paystack test keys)
- **Date:** 2026-12-25
- **Brief:** §18 (configurable plans Free, Starter, Professional, Business and Enterprise; limits on contacts, monthly emails, users, audiences, automations, integrations and API requests; subscription management, billing history, invoices, upgrades, downgrades, cancellation, usage tracking, payment status, notifications; an appropriate payment gateway; no hard-coded limits; enforcement on the backend), §4 (billing records isolated per organisation), §14 (billing calculations tested), the review rule for payment and billing changes.

## Context

Every organisation can use everything today, without limit except the technical caps (25 API keys, 10 webhook endpoints and similar). The owner chose **Paystack** as the payment gateway and **South African rand** for prices (2026-12-25).

What Paystack offers, from its published OpenAPI description (`PaystackHQ/openapi`, `https://api.paystack.co`, Bearer secret key; its documentation site refuses automated reading, so the items marked † are from memory of the documentation and must be checked against test-mode traffic before going live):

- Plans (`POST /plan`: name, amount in cents for ZAR, interval `monthly` and others, currency `ZAR`).
- Hosted checkout: `POST /transaction/initialize` with `email`, `amount`, `plan` (overrides the amount), `reference`, `callback_url` and `metadata`; the customer pays on Paystack's page and comes back to the callback URL; `GET /transaction/verify/{reference}` confirms it. Paying for a plan this way creates the subscription.
- Subscriptions: `POST /subscription` (customer, plan, optional saved `authorization` and `start_date` for the first charge), `GET /subscription/{code}`, `POST /subscription/disable` and `/enable` (subscription `code` and the customer's email `token`), and a link to update the card (`/subscription/{code}/manage/link`; the description lists POST, the documentation GET†).
- No change of plan in place and no proration.
- Webhooks† signed with `x-paystack-signature`, an HMAC-SHA512 of the raw body keyed with the secret key; events `charge.success`, `subscription.create`, `subscription.not_renew`, `subscription.disable`, `invoice.create`, `invoice.update`, `invoice.payment_failed`, `subscription.expiring_cards`.

## Decision

### Plans are data

- A platform table `plans` (not tenant data) holds each plan: key (`free`, `starter`, `professional`, `business`, `enterprise`), name, monthly price in ZAR cents, whether it can be bought in the app (Enterprise is assigned, not bought), its Paystack plan code, and its limits. Nothing in the code names a number: every check reads the limits of the organisation's **effective plan** through one module (`modules/billing/entitlements.ts`). Editing plans in a UI is slice 20 (super-admin); until then the rows are seeded by the migration and changed by script.
- Limits (`null` means no limit):

| Limit                                              | Free  | Starter | Professional | Business  | Enterprise |
| -------------------------------------------------- | ----- | ------- | ------------ | --------- | ---------- |
| Price a month (ZAR, VAT as configured)             | 0     | 249     | 699          | 1,799     | agreed     |
| Contacts                                           | 500   | 2,500   | 10,000       | 50,000    | none       |
| Emails a month                                     | 2,500 | 25,000  | 100,000      | 500,000   | none       |
| Users (members and pending invitations)            | 1     | 3       | 10           | 25        | none       |
| Audiences                                          | 1     | 5       | 20           | none      | none       |
| Automations                                        | 1     | 5       | 25           | none      | none       |
| Integrations (active API keys + webhook endpoints) | 0     | 2       | 10           | 35        | none       |
| API requests a month                               | 0     | 50,000  | 500,000      | 2,500,000 | none       |

These are defaults to change before launch. The technical caps stay as they are (an Enterprise organisation still has at most 25 API keys).

- Monthly billing only for now (annual plans later).

### The effective plan

- `organisation_subscriptions` holds at most one row per organisation: plan, status, provider codes, the paid-up date (`current_period_end`), a downgrade waiting for that date, and a grace date. No row means Free.
- Effective plan: the subscribed plan while the status is `active` or `non_renewing` and the period has not ended, or `past_due` within the 7-day grace after a failed payment; otherwise Free. An expired cancellation or an unpaid renewal therefore falls back to Free limits **without deleting anything**.
- Being over a limit only blocks growth: nothing is deleted, hidden or stopped mid-way except as below.

### Enforcement (backend only; the web app shows the same limits)

- **Contacts:** creating a contact (app, API, forms, imports) checks the count against the limit under the organisation's limit lock. Counting is bounded (`limit + 1` rows at most), so a large organisation is never fully counted. Imports stop at the limit and report the rest as failed rows ("over your plan's contact limit"); a form gives a new visitor the same answer as for an address already on the list and drops the sign-up, so it never reveals who is a contact (AUD-255), and the owners get the 100% usage email; the API answers 402 `PLAN_LIMIT`.
- **Campaigns** cannot be scheduled or dispatched while the organisation has more contacts than its plan allows, nor when the month's remaining emails are fewer than the recipients (a pre-send check, shown in the campaign's checks).
- **Emails a month:** delivery counts sent messages into `organisation_usage` (per calendar month, UTC) in the transaction that records them. Before each batch it claims at most the remaining quota; at zero it **pauses** the campaign (regular or automation email) with a plain reason and the cause `plan_limit`. An hourly sweep resumes those campaigns once there is room again (a new month or a bigger plan). Concurrent campaigns can overshoot by at most one batch each (soft limit, documented).
- **Users:** inviting checks members plus pending invitations; accepting checks members.
- **Audiences, automations, integrations:** checked on create, next to the technical caps.
- **API requests a month:** each v1 request adds to the month's count (one upsert); over the limit the answer is 429 `PLAN_LIMIT` until the next month or an upgrade. The per-minute limit still applies.
- Errors use status 402 with code `PLAN_LIMIT`, a message naming the limit and the plan, and `details.limit`.

### Paystack flows

- **Subscribe or upgrade:** the owner chooses a plan → Mailora records a checkout (random reference, organisation, plan) and calls `POST /transaction/initialize` with the plan code, the owner's email, the reference, `metadata.organisationId` and a callback to the billing page → the browser goes to Paystack's page → back on the billing page Mailora verifies the reference with `GET /transaction/verify/{reference}` (status success, the plan's amount, ZAR, the same organisation and reference). The `charge.success` webhook does the same, idempotently, whichever comes first. The new plan applies at once. On an upgrade, the old subscription is then disabled (no proration: the page says the new plan is billed in full from today).
- **Downgrade:** scheduled for the end of the paid month. Mailora creates the lower plan's subscription with the saved card authorization and `start_date` at the period end, disables the current one (it does not renew; the higher plan lasts until the period end), and records the pending plan. The saved authorization code is sealed with `DATA_ENCRYPTION_KEY`.
- **Cancel:** disables the subscription; the plan lasts until the period end, then Free. It can be undone before then (enable).
- **Card update:** the card-update link from Paystack, opened in a new tab.
- **Payment status:** a failed renewal (`invoice.payment_failed`, or a subscription in `attention`) sets `past_due` with a 7-day grace and notifies the owners; a later successful charge clears it.
- **Webhooks:** `POST /api/webhooks/paystack` reads the raw body, checks the signature in constant time, stores the event once (unique by event and reference), queues a job in the same transaction and answers 200 at once. The job re-reads the subscription or transaction from Paystack's API and acts on that, never on the webhook body alone, so a forged or reordered event cannot change a plan. Unknown customers and events are stored and ignored. Events are kept 90 days.
- **Development and tests** use a fake provider with the same interface: its "checkout" is a page in the app that completes or declines the payment. Production refuses to start with the fake provider or without `PAYSTACK_SECRET_KEY`.

### Billing records and invoices

- `billing_invoices` per organisation: Mailora's own number (`MLR-000001`, one platform sequence), plan, period, amount in cents, VAT (rate from configuration; prices include VAT when it is above 0), status (`paid`, `failed`), the Paystack reference and the time paid. A printable invoice page in the app shows the seller details from configuration (`BILLING_SELLER_*`, including a VAT number when registered) and the organisation's billing name, address and VAT number, which owners can edit.
- Billing history lists invoices and plan changes (from the audit log).

### Notifications

- Platform emails to owners (they hold `billing:manage`): payment received (with the invoice link), payment failed, plan changed, cancellation scheduled and ended, and usage at 80% and 100% of contacts or monthly emails (once per month and limit).
- In the app: a banner for `past_due` and for any limit reached, and usage meters on the billing page.

### Access

- `billing:read` (owners and admins) sees the billing page, usage and invoices; `billing:manage` (owners) subscribes, changes plan, cancels and edits billing details. Checkout needs a verified email address.
- Tenant tables have forced RLS. The webhook reaches an organisation only through the checkout reference or a `SECURITY DEFINER` lookup by Paystack customer or subscription code.

## Consequences

- Limits change by editing rows, and every check goes through one module, so slice 20 only adds a UI.
- Paystack's lack of proration means upgrades are billed in full from the day of the upgrade; the page says so. A refund or credit, if wanted, is done in Paystack's dashboard.
- Counting emails at send time is exact for usage; the soft overshoot is small (a batch per running campaign).
- The webhook-then-re-fetch design costs one API call per event and depends on Paystack's API being reachable; failed jobs retry.
- Items marked † need checking with Paystack test keys before launch; the fake provider covers the flows in tests and E2E.

## Alternatives considered

- **Stripe:** offered, not chosen by the owner.
- **Counting emails when a campaign is queued:** simpler, but charges for messages never sent (unsubscribes, cancellations).
- **Blocking downgrades while over the lower plan's limits:** rejected; growth is blocked instead, and the page lists what is over.
- **Trusting webhook bodies:** rejected; the API is re-read for every event.

## Changes after the independent review (2026-12-26)

- **Finding the provider's subscription (AUD-252).** Paystack makes the subscription a moment after the charge and announces it by webhook, in no guaranteed order (†). Mailora no longer relies on the webhook: at checkout, and in the billing tick for any paid row without a code, it lists the customer's subscriptions and takes the earliest one on the plan paid for, made since the payment, held by no other organisation. Unique indexes stop two organisations holding one code. Cancelling waits (`BILLING_NOT_READY`) until the code is known. Events that match no organisation are deferred and retried for a day, then given up on with an error log. Renewals found by customer go to the organisation on the charged plan whose period ends nearest the charge, since one owner's organisations share a Paystack customer.
- **Plan changes (AUD-253, AUD-254).** One change at a time per organisation (`change_started_at`, stale after two minutes). A downgrade records its new subscription before stopping the current one, and undoes it if that fails; the swap at period end stops the old one first. A pending downgrade keeps the plan active when the old subscription stops; resume and cancel deal with the pending one.
- **Payments not final until success (AUD-257, AUD-258).** Abandoned and declined attempts are not stored as failures; unpaid checkouts expire after 48 hours, and a payment that still arrives is applied. Only an explicit success is applied. A payment for a cheaper plan than one bought since is not applied: its subscription is stopped and it is flagged for a refund.
- **End of grace (AUD-256).** The unpaid subscription is stopped at Paystack; if a later charge succeeds on a subscription Paystack renews again, the plan comes back; otherwise the charge is not invoiced and is flagged for a refund.
- **Other:** API requests counted in their own table (AUD-261); the tick rotates rows it could not settle (AUD-259); production refuses `sk_test_` keys unless `PAYSTACK_ALLOW_TEST_KEY=true` (AUD-260); billing emails go out one job per recipient (AUD-266).
