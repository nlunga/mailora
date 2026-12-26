# Technical documentation

How Mailora is built and why. These pages describe the code as it is; each links to the
architecture decision record (ADR) that holds the full reasoning, and to the code that implements
it.

| Page                                                  | What it covers                                                                     |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------- |
| [Architecture](./architecture.md)                     | Processes, how a request flows, how the parts depend on each other                 |
| [Technology stack](./technology-stack.md)             | Languages, frameworks and libraries, with versions and the reason for each         |
| [Project structure](./project-structure.md)           | The repository: workspaces, folders and conventions                                |
| [Database](./database.md)                             | Schema, entity relationships, roles, migrations                                    |
| [API](./api.md)                                       | Conventions: errors, sessions, CSRF, pagination, rate limits, the public API       |
| [API reference](./api-reference.md)                   | Every route, the public API in full, and the roles table (generated from the code) |
| [Authentication](./authentication.md)                 | Accounts, passwords, sessions, verification and password reset                     |
| [Authorisation](./authorisation.md)                   | Roles and permissions, and where they are enforced                                 |
| [Multi-tenancy](./multi-tenancy.md)                   | Organisation scoping and PostgreSQL row-level security                             |
| [Email builder](./email-builder.md)                   | The document model, the builder, autosave, templates, sections and brand kits      |
| [Rendering pipeline](./rendering.md)                  | From a design to safe, responsive HTML and plain text                              |
| [Campaign engine](./campaigns.md)                     | Statuses, checks, recipients, scheduling and dispatch                              |
| [Queues and jobs](./queues.md)                        | pg-boss in PostgreSQL: every queue, its trigger and policy                         |
| [Automation engine](./automations.md)                 | Workflows, enrolment, runs, steps and webhooks                                     |
| [Delivery infrastructure](./delivery.md)              | Sending through SMTP or SES, rate limits, bounces, complaints, tracking            |
| [Webhooks](./webhooks.md)                             | Outbound webhooks to customers, and inbound provider webhooks                      |
| [Security](./security.md)                             | The controls, in one place                                                         |
| [Performance](./performance.md)                       | Budgets, what was measured and the practices that keep it fast                     |
| [Logging and monitoring](./logging-and-monitoring.md) | Logs, error records, health checks and the monitoring page                         |
| [Backup and recovery](./backup-and-recovery.md)       | What is backed up, how to restore, and what a restore cannot bring back            |
| [Troubleshooting](./troubleshooting.md)               | Symptoms, causes and fixes for developers and operators                            |
| [Design system](./DESIGN_SYSTEM.md)                   | Tokens and UI components of the web app                                            |

For running Mailora on a server, see [Deployment](../deployment/README.md). For using it, see the
[user manual](../user-manual/index.md).
