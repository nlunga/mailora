# Software Requirements Specification

Source: `Mailora_Master_Development_Prompt.md`. This document turns the brief into trackable
requirements and records their **verified** status.

Status key: **Done** = implemented end to end and tested · **Partial** = part implemented, gap stated · **Planned** = not started.

## Identity, organisations, access (brief §6)

| ID      | Requirement                                            | Status                            | Evidence / gap                                               |
| ------- | ------------------------------------------------------ | --------------------------------- | ------------------------------------------------------------ |
| AUTH-01 | Registration creates user + first organisation (owner) | Done                              | `test/auth.test.ts`, E2E journey                             |
| AUTH-02 | Login / logout with secure server-side sessions        | Done                              | `test/auth.test.ts`, E2E                                     |
| AUTH-03 | Password recovery                                      | Planned                           | needs email delivery slice                                   |
| AUTH-04 | Email verification                                     | Planned                           | needs email delivery slice; `users.email_verified_at` exists |
| AUTH-05 | MFA (TOTP)                                             | Planned                           |                                                              |
| AUTH-06 | User profile editing                                   | Planned                           |                                                              |
| ORG-01  | Create additional organisations                        | Done                              | `test/tenancy.test.ts`, E2E                                  |
| ORG-02  | Switch active organisation                             | Done                              | `test/tenancy.test.ts`, E2E                                  |
| ORG-03  | Team invitations                                       | Planned                           | next slice                                                   |
| ORG-04  | Change member role / remove member                     | Planned                           | `canAssignRole` rule implemented and unit-tested             |
| RBAC-01 | 7 organisation roles with backend-enforced permissions | Done (model + enforcement helper) | `permissions.test.ts`, `tenancy.test.ts` role enforcement    |
| RBAC-02 | Platform super-administrator (separate portal)         | Planned                           | phase 17                                                     |
| AUD-01  | Audit logging of security-relevant actions             | Partial                           | auth + org events logged; no audit viewer UI yet             |
| TEN-01  | Tenant isolation at backend and database level         | Done (for existing tables)        | ADR-0003, RLS tests, mutation check                          |

## Other product areas

All of the following are **Planned**, with requirements as stated in the brief section listed.
Each gets its own requirement IDs when its slice is designed.

| Area                                                                 | Brief § |
| -------------------------------------------------------------------- | ------- |
| Dashboard and analytics                                              | 7, 15   |
| Contacts, audiences, segments, consent, imports/exports              | 8       |
| Visual email builder, brand kits, reusable content, rendering (MJML) | 9       |
| Templates                                                            | 10      |
| Campaigns                                                            | 11      |
| Delivery providers, domains, deliverability dashboard                | 12      |
| Automation workflows                                                 | 13      |
| Forms and landing pages                                              | 14      |
| Super-admin portal and resource monitoring                           | 2.9, 16 |
| Integrations and public API                                          | 17      |
| Billing and plans                                                    | 18      |
| Documentation site (HTML) and user manual                            | 22      |

## Non-functional requirements

| ID     | Requirement                              | Status                                                                                                    |
| ------ | ---------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| NFR-01 | Runs on 2 vCPU / 2 GB host               | Partial: API measured at ~81 MB idle; full-stack measurement pending deployment phase                     |
| NFR-02 | Lightweight frontend with code splitting | Done for current routes (113 KB gzip entry)                                                               |
| NFR-03 | Accessible, keyboard-navigable UI        | Partial: labelled fields, skip link, focus management in drawer, E2E-verified; no automated axe audit yet |
| NFR-04 | Health checks                            | Done: `/api/health`, `/api/health/ready`                                                                  |
| NFR-05 | Structured logging without secrets       | Done: Pino with header redaction                                                                          |
