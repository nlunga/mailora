# Development Roadmap

Sequenced by dependency. Each slice is delivered end to end (schema → API → UI → tests → docs →
review) before the next begins. Phase numbers refer to brief §25.

| #   | Slice                                                                                                                                              | Phases  | Depends on | Status                                                     |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ---------- | ---------------------------------------------------------- |
| 1   | Repository baseline, architecture, ADRs, audit register                                                                                            | 1       | –          | **Done**                                                   |
| 2   | Foundation: monorepo, design tokens, UI primitives, CI                                                                                             | 2       | 1          | **Done** (CI workflow written, not yet run on GitHub)      |
| 3   | Identity + organisations + RBAC + RLS                                                                                                              | 3       | 2          | **Done** (core); invitations/verification/reset/MFA remain |
| 4   | Job runner (pg-boss) + worker process + session cleanup job                                                                                        | 2, 18   | 3          | **Done**                                                   |
| 5   | Transactional email for the platform itself (dev: Mailpit/SMTP; prod: provider adapter) → email verification, password reset, invitations          | 3, 10   | 4          | Planned                                                    |
| 6   | Contacts and audiences: CRUD, custom fields, tags, consent records, keyset lists                                                                   | 5       | 3          | Planned                                                    |
| 7   | CSV import (streamed, previewed, batched) and export                                                                                               | 5       | 4, 6       | Planned                                                    |
| 8   | Segments (filter DSL → SQL)                                                                                                                        | 5       | 6          | Planned                                                    |
| 9   | Email document model + MJML renderer package                                                                                                       | 6, 8    | 2          | Planned                                                    |
| 10  | Email builder UI (lazy module): canvas, blocks, inspector, undo/redo, autosave                                                                     | 6       | 9          | Planned                                                    |
| 11  | Templates, brand kits, reusable blocks (versioned)                                                                                                 | 7, 8    | 10         | Planned                                                    |
| 12  | Campaigns: compose, validate, test send, schedule                                                                                                  | 9       | 5, 8, 11   | Planned                                                    |
| 13  | Delivery engine: provider adapters (SES first), batching, rate limits, webhooks, bounces/complaints, suppression, unsubscribe (RFC 8058 one-click) | 10      | 4, 12      | Planned                                                    |
| 14  | Sending domains (SPF/DKIM/DMARC checks) + deliverability dashboard                                                                                 | 11      | 13         | Planned                                                    |
| 15  | Analytics aggregation + dashboard                                                                                                                  | 4, 12   | 13         | Planned                                                    |
| 16  | Automations engine + visual builder                                                                                                                | 13      | 4, 13      | Planned                                                    |
| 17  | Forms and landing pages (API-rendered, embeddable)                                                                                                 | 14      | 6          | Planned                                                    |
| 18  | Public API v1 + API keys + outbound webhooks                                                                                                       | 15      | 6, 12      | Planned                                                    |
| 19  | Billing and plan limits                                                                                                                            | 16      | 3          | Planned                                                    |
| 20  | Super-admin portal + resource monitoring                                                                                                           | 2.9, 17 | 4          | Planned                                                    |
| 21  | Hardening, load tests, documentation site, deployment guides, production verification                                                              | 18–22   | all        | Planned                                                    |

Code review and audit remediation run in every slice, not only at the end.
