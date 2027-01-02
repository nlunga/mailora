# Architecture decisions

Each significant technical decision is recorded as an architecture decision record (ADR): the
context, the decision, the options considered and the consequences. They are kept as written;
a later decision that changes one says so.

| ADR                                                     | Decision                                                                                                                                       |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| [0001](./0001-modular-monolith-and-stack)               | Modular monolith and core technology stack                                                                                                     |
| [0002](./0002-background-jobs-on-postgresql)            | Background jobs on PostgreSQL before Redis                                                                                                     |
| [0003](./0003-tenant-isolation-with-rls)                | Tenant isolation with application scoping plus PostgreSQL row-level security                                                                   |
| [0004](./0004-server-side-sessions)                     | Server-side sessions in PostgreSQL, not JWTs                                                                                                   |
| [0005](./0005-segments-evaluated-at-query-time)         | Segments are filter definitions compiled to SQL at each use                                                                                    |
| [0006](./0006-email-document-model-and-renderer)        | Emails are structured documents rendered by MJML in a worker thread                                                                            |
| [0007](./0007-email-designs-and-builder)                | Saved email designs with revision checks, and a builder built on the document model                                                            |
| [0008](./0008-templates-sections-brand-kits)            | Templates as designs, copy-on-insert saved sections, version snapshots and brand kits                                                          |
| [0009](./0009-campaigns)                                | Campaigns own their email; scheduling freezes recipients; delivery comes later                                                                 |
| [0010](./0010-delivery-engine)                          | Delivery engine — time-sliced jobs, at-most-once sends, consent checked at send time                                                           |
| [0011](./0011-sending-domains-and-deliverability)       | Sending domains — Mailora-generated DKIM keys, DNS checks in the worker, send only from verified domains                                       |
| [0012](./0012-engagement-tracking-and-analytics)        | Engagement tracking and analytics: signed per-recipient links, events classified at capture, rollups every five minutes                        |
| [0013](./0013-automation-workflows)                     | Automation workflows: a tree graph published as a snapshot, runs queued in PostgreSQL, one idle campaign per email step                        |
| [0014](./0014-forms-and-landing-pages)                  | Forms and landing pages: one form definition, API-rendered pages, a small Shadow DOM embed script, double opt-in by default                    |
| [0015](./0015-public-api-and-webhooks)                  | Public API v1, API keys, outbound webhooks and e-commerce events                                                                               |
| [0016](./0016-billing-and-plan-limits)                  | Billing, plans and plan limits (Paystack, ZAR)                                                                                                 |
| [0017](./0017-super-admin-portal-and-monitoring)        | Super-admin portal and resource monitoring                                                                                                     |
| [0018](./0018-production-packaging-docker-compose)      | Production packaging with Docker Compose on one server                                                                                         |
| [0019](./0019-account-settings)                         | Account settings (name, password, email change by confirmation) and organisation rename                                                        |
| [0020](./0020-two-factor-sign-in)                       | Two-factor sign-in for ordinary accounts: authenticator app codes checked in the database, recovery codes                                      |
| [0021](./0021-contact-search-and-audience-counts)       | Contact search by prefix through leakproof indexes; audience counts kept by triggers                                                           |
| [0022](./0022-image-library)                            | Image library: uploads optimised with sharp, disk or S3 storage, per-plan storage limit, import from address                                   |
| [0023](./0023-shared-rate-limits)                       | Rate limits shared by every process (PostgreSQL), outbound limits per host, Nginx limits per session                                           |
| [0024](./0024-audit-log-viewer-and-automation-activity) | The organisation's audit log for owners and admins (staff actions shown without details); automation activity on the dashboard                 |
| [0025](./0025-background-exports)                       | Background exports of contacts, campaign activity and the audit log: built by the worker, private to the requester, kept 7 days                |
| [0026](./0026-conditional-content)                      | Conditional content: rows shown only to contacts whose fields match, decided per recipient from one render                                     |
| [0027](./0027-ab-tests)                                 | A/B tests of subject lines and sender names on a random sample; the best open or click rate goes to everyone else                              |
| [0028](./0028-transactional-emails)                     | Transactional emails: designed in Mailora, started, and sent to one address at a time through API v1 with per-request data                     |
| [0029](./0029-rss-campaigns)                            | RSS campaigns: a feed checked on a schedule; new posts become an issue sent through the normal dispatch path                                   |
| [0030](./0030-soft-bounce-limit)                        | Soft bounces counted per contact; an organisation's limit of soft bounces in a row marks an address bounced                                    |
| [0031](./0031-bounce-mailbox)                           | Bounces through an SMTP relay: signed envelope senders, reports read from a mailbox over IMAP                                                  |
| [0032](./0032-ses-mail-from)                            | With SES, each domain's MAIL FROM is set to `bounce.<domain>`, falling back to SES's own until its records are published                       |
| [0033](./0033-countries-from-db-ip)                     | Countries in campaign reports from DB-IP Lite, held in memory; only a person's country is kept, never the address                              |
| [0034](./0034-data-key-rotation)                        | `DATA_ENCRYPTION_KEY` rotation: key ids in sealed values, previous keys that only open, and a worker job that seals everything again           |
| [0035](./0035-dkim-key-rotation)                        | DKIM key rotation per sending domain: a second selector published beside the current one, switched to once found (SES given the new key first) |
| [0036](./0036-platform-email-through-ses-api)           | Platform email through the Amazon SES API (`MAIL_TRANSPORT=ses`), with its own optional configuration set                                      |
| [0037](./0037-custom-tracking-domains)                  | Custom tracking domains: a CNAME per sending domain, used for tracked links once it answers over HTTPS                                         |
| [0038](./0038-real-email-from-staging)                  | A staging server's email also sent to real recipients: turned on by an administrator with a fresh code, 24 hours at most                       |
