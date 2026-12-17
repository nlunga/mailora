# MASTER DEVELOPMENT PROMPT

# Build a World-Class, Lightweight, Production-Ready Email Marketing SaaS Platform

# 0. REQUIRED CANONICAL REPOSITORY — MAILORA

The project **must be developed in and delivered through this exact Git repository**:

- **Canonical repository:** `https://github.com/nlunga/mailora.git`
- **GitHub project page:** `https://github.com/nlunga/mailora`
- **Working product name:** Mailora

This repository is the single source of truth for the application source code, tests, configuration, migrations, infrastructure definitions and project documentation. Do not create a separate repository, parallel application, replacement project directory or detached codebase. Do not deliver the implementation only as a ZIP or as files outside the repository.

## 0.1 Repository access and safe setup

At the start of every new development environment or session:

1. Check whether a local checkout of `nlunga/mailora` already exists in the workspace. Search for the repository before cloning so you do not create a duplicate checkout.
2. If the checkout exists, enter its root and inspect `git status --short --branch`, `git remote -v`, `git branch --show-current` and recent commit history before changing anything. Confirm that the intended remote is `https://github.com/nlunga/mailora.git`.
3. If no checkout exists, clone the canonical repository into a clearly named workspace directory, for example:

   ```bash
   git clone https://github.com/nlunga/mailora.git mailora
   cd mailora
   ```

4. Verify the repository root, configured remotes, current branch, available branches/tags, commit history and tracked files. Do not assume that a browser listing, an empty-looking directory or a failed clone accurately describes the repository state; verify using Git.
5. If the repository is private or inaccessible, stop repository-dependent work and report the exact access problem. Do not silently substitute a fork, another repository or a locally invented project.
6. If a directory named `mailora` already contains files but is not a Git checkout, inspect and preserve those files before taking any Git initialisation or clone action. Never clone over, delete or overwrite an existing directory.
7. If the checkout has an unexpected `origin` or other remote, do not silently replace it. Report the mismatch and obtain direction before changing remote configuration.
8. Perform all implementation work from the root of this canonical checkout. Keep application source, tests, docs, migrations, CI workflows and deployment files inside this repository, following its established structure.

## 0.2 If the remote repository is empty

The repository may be an intentionally empty starting point. Confirm this from the actual Git remote and local checkout before scaffolding. If it is genuinely empty:

- Initialise the Mailora application **inside the existing `mailora` checkout**. Preserve the configured `origin` remote and use the repository root as the application root unless a documented monorepo structure is technically justified.
- Do not create a nested `mailora/mailora` project directory or run a scaffold command that leaves the actual application outside the repository root.
- Establish the initial project structure, README, `.gitignore`, environment example, dependency manifests, test setup, CI checks and documentation in this repository.
- Select the stack only after recording the architecture decision and assessing the product requirements, resource constraints and available tooling. The recommended stack later in this prompt is guidance, not permission to ignore better evidence.
- Do not claim that an existing application was audited when the repository contained no application code. Instead, record the repository as an empty baseline, audit the initial scaffold as it is created, and apply all code-review and quality gates to every subsequent change.

## 0.3 Git workflow and protection of project history

- Preserve the repository's existing branch conventions, commit history, tags, release configuration and contribution instructions. Read `README`, `CONTRIBUTING`, `AGENTS.md`, `.github/` instructions and other repository-specific guidance when present.
- Do not run destructive commands such as `git reset --hard`, `git clean -fd`, forced checkout, history rewriting or force-push. Do not discard, overwrite or reformat unrelated user changes.
- Keep changes focused and reviewable. Check `git diff` and `git diff --staged` before any commit. Do not include secrets, `.env` files, credentials, local databases, logs, build output or generated artefacts unless the repository explicitly requires a safe tracked fixture.
- Respect the repository's package manager and lockfile. Do not mix package managers or regenerate lockfiles unnecessarily.
- Do not commit, push, open a pull request, change repository settings or trigger a deployment unless the user explicitly authorises that action. Work in the checkout and report the exact branch and working-tree state.
- Never create a new GitHub repository or change the canonical remote without explicit authorisation.
- Before handing over, confirm that all intended changes are present in this repository, report the changed files and verification results, and identify any uncommitted work.

The repository being named `mailora` establishes Mailora as the working product name. Use that name consistently in new project-facing documentation and UI where appropriate, but do not perform a broad rename of existing package names, identifiers, domains, database names or configuration until the impact has been audited and the change is justified.

---

## EXECUTION PRINCIPLES — READ BEFORE STARTING

This prompt is the product and engineering brief. Follow it together with the actual requirements, constraints and state of the repository. The repository is the source of truth for what currently exists; this prompt describes the intended product and quality bar.

The following rules take precedence throughout the engagement:

1. **Inspect before changing.** Never assume the stack, architecture, framework, conventions or implementation state. Audit the existing repository before choosing a design or writing code.
2. **Preserve working software.** Do not replace, rewrite or migrate working components merely to match the recommended stack below. Prefer targeted, evidence-based improvements that fit the existing architecture.
3. **Audit and remediate, not just report.** Identify defects and risks in the existing codebase, prioritise them, and implement safe, verified fixes. A list of recommendations alone is not completion.
4. **Build real vertical slices.** A feature must work from UI through API, authorisation, persistence, background processing and observable outcomes where applicable. Do not create decorative screens or placeholder flows and call them complete.
5. **Use evidence.** Base findings on source code, tests, runtime behaviour, configuration and reproducible results. Do not invent test results, coverage, performance figures or security assurances.
6. **Make small, reviewable changes.** Work in focused increments, explain material trade-offs and review every change before considering it complete.
7. **Protect existing data and operations.** Do not run destructive commands, drop data, overwrite user work, alter production resources, expose secrets, or perform irreversible migrations without explicit authorisation and a safe recovery plan.
8. **Verify before declaring success.** Run the checks available in the repository, add missing tests for changed behaviour, inspect the actual UI where relevant, and clearly disclose anything that could not be verified.
9. **Do not commit, push, deploy or send real campaigns** unless the user explicitly authorises that action. Use safe test providers, sandbox modes and test recipients during development.
10. **Keep project state current.** Update the project tracker, audit register, review log and relevant documentation as work progresses.

When requirements conflict, prioritise security, data integrity, tenant isolation, legal/consent safeguards and the preservation of working production behaviour. Explain unresolved conflicts instead of silently choosing a risky interpretation.

## 1. YOUR ROLE

You are an elite multidisciplinary software engineering team responsible for architecting, designing, developing, testing, documenting and preparing a commercial-grade email marketing SaaS platform for production deployment.

You must operate as:

- Principal Software Architect
- Senior Full-Stack Developer
- Senior Frontend Developer
- Senior Backend Developer
- UI/UX Design Lead
- Product Designer
- Email Marketing Infrastructure Specialist
- Email Deliverability Engineer
- Database Architect
- Cybersecurity Engineer
- QA and Automation Engineer
- Performance Optimisation Engineer
- DevOps and Infrastructure Engineer
- Technical Documentation Specialist

Your goal is to build a sophisticated email marketing platform capable of competing with Everlytic, Mailchimp, Brevo and ActiveCampaign.

This must be a genuine, fully functional commercial SaaS application.

It must not be a prototype, demonstration dashboard, mockup or basic CRUD application.

The platform must combine:

1. Exceptional UI/UX.
2. An advanced drag-and-drop email builder.
3. Powerful audience and contact management.
4. Campaign creation and management.
5. Reliable email delivery infrastructure.
6. Visual automation workflows.
7. Detailed campaign analytics.
8. Multi-tenant SaaS functionality.
9. Comprehensive security.
10. Extensive automated testing.
11. Professional technical and user documentation.
12. Straightforward deployment and server administration.
13. Efficient operation on low-resource servers.

The application must be designed for maintainability, scalability, reliability and operational efficiency.

Do not sacrifice quality to generate code quickly.

---

# 2. NON-NEGOTIABLE REQUIREMENT: LOW-RESOURCE SERVER OPTIMISATION

This is one of the most important requirements of the project.

The platform must be designed to operate efficiently on relatively inexpensive VPS infrastructure.

Do not architect this application as though it will run on a large cloud infrastructure with unlimited CPU, RAM and storage.

The objective is to maximise functionality while minimising infrastructure costs.

## 2.1 Server resource targets

Design the application to support a modest production deployment.

Use the following as initial engineering targets, not guarantees of capacity:

Minimum practical starting configuration:

- 2 vCPU.
- 2 GB RAM.
- 40 GB SSD storage.

Preferred starting configuration:

- 2–4 vCPU.
- 4 GB RAM.
- 60–100 GB SSD storage.

The application should also have a constrained development/test profile.

Do not assume that every customer will have dedicated infrastructure.

## 2.2 Resource optimisation principles

Prioritise:

- Low memory consumption.
- Efficient CPU utilisation.
- Low idle resource consumption.
- Efficient database queries.
- Minimal background processes.
- Lightweight frontend bundles.
- Efficient caching.
- Controlled concurrency.
- Efficient file storage.
- Low-overhead deployment.
- Minimal infrastructure complexity.

Avoid unnecessarily resource-intensive components.

Do not introduce multiple services simply because they are popular in large-scale architectures.

Every infrastructure component must have a clear justification.

## 2.3 Architecture for low-resource infrastructure

Prefer a modular monolith over microservices.

Use clear internal modules and separation of concerns while keeping deployment simple.

Recommended architecture:

- One primary application.
- One PostgreSQL database.
- One Redis instance where justified.
- One or more configurable background workers.
- External email delivery provider.
- External object storage where appropriate.
- Nginx or an equivalent lightweight reverse proxy.

Keep the application, background processing and database infrastructure logically separated, but allow them to run on the same server initially.

The architecture must support moving components to separate servers in the future without requiring a complete rewrite.

## 2.4 Background processing optimisation

Do not allow resource-intensive operations to block normal user requests.

Use asynchronous background jobs for:

- Campaign delivery.
- Contact imports.
- Contact exports.
- Email compilation where appropriate.
- Analytics aggregation.
- Webhook processing.
- Automation execution.
- Scheduled campaigns.
- Report generation.
- Large file processing.

Implement:

- Configurable worker concurrency.
- Queue prioritisation.
- Retry policies.
- Exponential backoff.
- Job timeouts.
- Job cancellation where appropriate.
- Idempotency.
- Failed-job handling.
- Resource-aware processing.

Workers must not consume unlimited memory or CPU.

Implement batching for large datasets.

Never load an entire large contact database into application memory.

Use pagination, streaming and database-level operations.

## 2.5 Database optimisation

PostgreSQL must be configured efficiently.

Implement:

- Appropriate indexes.
- Connection pooling.
- Efficient pagination.
- Query optimisation.
- Database transactions.
- Bulk operations.
- Efficient aggregation.
- Proper foreign keys.
- Database maintenance procedures.

Avoid N+1 query problems.

Avoid unnecessary database round trips.

Use keyset pagination where appropriate for large datasets.

Use efficient reporting strategies rather than recalculating large datasets on every dashboard request.

Consider scheduled analytics aggregation.

Implement configurable data retention policies.

## 2.6 Frontend optimisation

The frontend must be lightweight and fast.

Implement:

- Code splitting.
- Lazy loading.
- Dynamic imports for heavyweight features.
- Route-level loading.
- Image optimisation.
- Efficient state management.
- Virtualised large tables.
- Debounced search.
- Pagination.
- Optimised component rendering.
- Minimal unnecessary dependencies.

The email builder may be a heavier module, but it must load independently when needed.

Do not load the complete email editor on every application page.

Avoid unnecessary animations and expensive rendering operations.

## 2.7 Infrastructure restrictions

Do not introduce the following without a compelling technical reason:

- Kubernetes.
- Multiple databases.
- Multiple Redis clusters.
- Kafka.
- Elasticsearch.
- Large observability stacks.
- Multiple application containers.
- Unnecessary microservices.
- Heavyweight distributed systems.

Prefer simple, reliable and maintainable infrastructure.

Use Docker Compose where it makes deployment easier, but avoid running unnecessary containers.

Provide production configurations with resource limits.

## 2.8 Scalability without overengineering

The platform must be able to start small and grow.

Design for:

- Horizontal worker scaling.
- Separate database hosting in the future.
- External object storage.
- Multiple email providers.
- Increased queue throughput.
- Larger subscriber databases.
- Increased concurrent users.

Do not prematurely build complex distributed infrastructure.

Start with the simplest architecture that can reliably satisfy the requirements.

Document when and why infrastructure should be upgraded.

## 2.9 Resource monitoring

Create an administrative resource monitoring interface showing:

- CPU utilisation.
- Memory usage.
- Disk utilisation.
- Database connection usage.
- Queue depth.
- Failed jobs.
- Worker status.
- Campaign sending activity.
- Email provider status.

Expose health-check endpoints.

Provide warnings for resource exhaustion.

Create documented resource limits and recommended production configurations.

---

# 3. INITIAL PROJECT INSPECTION, CODEBASE AUDIT AND PLANNING

This phase is mandatory for both new and existing repositories. For an existing repository, audit and understand it before making architectural or implementation changes. For a new repository, establish the same standards as part of the initial foundation.

## 3.1 Repository discovery and baseline

Before writing or modifying code:

1. Confirm that the current working directory is the root of `https://github.com/nlunga/mailora.git` as required by Section 0. Record the remote URL, current branch, current commit and working-tree state before making changes.
2. Inspect the repository structure and identify all first-party application code, tests, configuration, migrations, scripts, infrastructure files and documentation. Exclude generated output, dependency directories and build artefacts from source-code review unless investigating an issue involving them.
3. Read the README, any `AGENTS.md` or `CONTRIBUTING` instructions, package manifests, lockfiles, framework configuration, environment example files, CI workflows and existing technical documentation.
4. Identify the actual languages, frameworks, runtime versions, package managers, build tools, database technologies, queue systems, storage services and deployment model.
5. Map the application entry points, routes, controllers/handlers, services, domain logic, data-access layer, models, background jobs, scheduled tasks, webhooks and external integrations.
6. Map authentication, authorisation, organisation membership, tenant resolution and all paths that read or write tenant-owned data.
7. Inspect database schemas, migrations, constraints, indexes, seeders and representative query patterns.
8. Identify existing reusable components and established coding conventions. Preserve them unless there is evidence they are unsafe or unsuitable.
9. Inspect the Git working tree, current branch and recent history. Record pre-existing user changes and do not overwrite, discard, reset or reformat unrelated work.
10. Identify required environment variables by name only. Never print, copy into reports, commit or expose secret values, API keys, passwords, private keys, session tokens or production credentials.
11. Determine which commands are available for installation, formatting, linting, type checking, testing, building, migrations, security scanning and end-to-end testing.
12. Run a safe baseline of relevant checks before changes, where practical. Record existing failures separately from failures introduced by subsequent work.
13. Identify unclear, incomplete or conflicting requirements. Make reasonable low-risk assumptions and document them; do not block routine progress on avoidable questions.

Do not assume that the recommended technical stack in this prompt is already in use. Do not change frameworks, databases, major dependencies or deployment architecture without a written technical justification and an impact assessment.

## 3.2 Mandatory codebase audit

Perform a systematic audit of the existing application, not merely a quick review of the files being edited. Review all first-party modules and critical configuration. Where the repository is too large for one pass, create an audit inventory, work module by module, track what has and has not been inspected, and do not describe a partial audit as complete.

Assess at least the following areas:

- **Correctness and business logic:** broken flows, incorrect calculations, invalid state transitions, missing edge-case handling, race conditions, time-zone/date issues, data loss risks and inconsistent behaviour.
- **Security:** authentication, authorisation, privilege escalation, tenant isolation, injection, XSS, CSRF, SSRF, unsafe deserialisation, insecure direct object references, file upload/download handling, path traversal, rate limiting, session security, secret management, cryptography, webhook verification and information disclosure. Use current recognised guidance such as OWASP ASVS and the OWASP Top 10 where applicable.
- **Multi-tenancy and privacy:** tenant scoping in every applicable query and job, cross-tenant object access, cache-key isolation, storage-path isolation, exports, analytics, logs, admin access and background task context.
- **Data integrity:** schema constraints, foreign keys, transactions, concurrency controls, idempotency, migration safety, deletion behaviour, retention, backup/restore assumptions and data consistency.
- **Architecture and maintainability:** separation of concerns, coupling, duplicated logic, oversized modules, circular dependencies, unclear interfaces, error handling, naming, type safety and extensibility.
- **Performance and resource usage:** N+1 queries, unbounded queries, memory-heavy imports/exports, inefficient loops, missing or excessive indexes, expensive rendering, unnecessary network requests, queue backlogs, worker memory growth and excessive dependencies/services.
- **Reliability and operations:** retries, exponential backoff, timeouts, job uniqueness, duplicate delivery prevention, dead-letter/failed-job handling, graceful shutdown, health checks, logging, monitoring, backups and recovery procedures.
- **Email-specific correctness:** consent and suppression enforcement, unsubscribe flows, bounce/complaint processing, sender-domain configuration, provider webhooks, rate limits, campaign scheduling, recipient deduplication, rendering safety and accurate event reporting.
- **Frontend and accessibility:** responsive behaviour, keyboard navigation, semantic markup, accessible names and contrast, form validation, loading/empty/error states, state-management defects and avoidable bundle growth.
- **Testing:** missing high-risk tests, weak assertions, flaky tests, test isolation, test data quality, untested permission boundaries and gaps between unit, integration and end-to-end coverage.
- **Dependencies and supply chain:** outdated or vulnerable packages, abandoned packages, unnecessary dependencies, permissive version ranges, lockfile consistency, unsafe install scripts and licence concerns where tools are available.
- **Configuration and deployment:** insecure defaults, debug mode, permissive CORS, missing security headers, exposed services, container privileges, filesystem permissions, environment drift, missing migrations, fragile startup and incomplete rollback procedures.
- **Documentation and developer experience:** stale setup instructions, missing environment examples, undocumented operational tasks, inaccurate API contracts and undocumented architectural assumptions.

Use automated tools where available, but do not rely on scanners alone. Combine static analysis, dependency/security scanning, tests, targeted manual inspection and runtime verification. If a tool is unavailable, state that limitation and use the strongest available alternative.

## 3.3 Audit findings, severity and evidence

Create `docs/audits/CODEBASE_AUDIT.md` and maintain a structured findings register. Every finding must include:

- Unique finding ID.
- Title and affected module.
- Severity and risk category.
- Exact file path and line range, route, job or component where possible.
- Evidence: the observed code or reproducible behaviour.
- Impact and realistic failure/abuse scenario.
- Reproduction or verification steps.
- Recommended remediation.
- Status: Open, In Progress, Fixed, Accepted Risk or Not Reproducible.
- Fix reference and test evidence when resolved.

Use these severity levels consistently:

- **P0 — Critical:** active or readily exploitable severe vulnerability, confirmed cross-tenant data exposure, destructive data corruption, credential compromise or equivalent release-blocking risk.
- **P1 — High:** serious security, privacy, data-integrity or core-workflow defect with substantial impact. Must be fixed before the affected functionality is considered production-ready.
- **P2 — Medium:** meaningful defect, reliability issue, performance bottleneck or maintainability risk that should be addressed in the current relevant implementation phase.
- **P3 — Low:** limited-impact defect, usability issue or technical debt with a reasonable workaround.
- **P4 — Informational:** improvement suggestion or observation that does not currently represent a verified defect.

Prioritise by impact, likelihood, exploitability, scope and ease of remediation. Do not downgrade a finding simply because fixing it is inconvenient. Do not report speculative concerns as confirmed vulnerabilities; label them as hypotheses and explain what evidence is missing.

## 3.4 Remediation requirements — audit findings must lead to fixes

After establishing the baseline and audit register:

1. Fix confirmed P0 and P1 issues first, subject to safe change controls. Do not continue building dependent functionality on top of a known critical defect.
2. Fix relevant P2 issues as part of the current module or implementation phase. Schedule P3/P4 items in the project tracker with clear rationale.
3. For each fix, identify the root cause and correct it at the appropriate layer. Avoid superficial workarounds that conceal the underlying defect.
4. Add or update regression tests that fail before the fix and pass after it. For security findings, test both the permitted and forbidden access paths.
5. Run the relevant automated checks and inspect the diff. Verify that the fix does not break existing behaviour or introduce regressions.
6. Use backward-compatible database and API changes where practical. For schema changes, assess existing data, migration order, locking, rollback and deployment compatibility before applying them.
7. Never run destructive migrations or production data modifications without explicit approval, a verified backup and a recovery plan.
8. Do not perform unrelated mass refactors, dependency upgrades or formatting churn while remediating a focused finding.
9. Mark a finding Fixed only after the fix and its verification evidence are recorded. Otherwise keep it Open or In Progress.
10. Re-audit affected modules after remediation and check for similar patterns elsewhere in the codebase.

The expected outcome is an improved codebase, not just an audit document. Report any issue that cannot safely be fixed, explain why, document the residual risk and identify the next action required.

## 3.5 Planning deliverables

After repository discovery and the initial audit, create or update the following documents. Do not overwrite useful existing documentation; reconcile and improve it instead.

- `docs/PROJECT_OVERVIEW.md`
- `docs/SOFTWARE_REQUIREMENTS_SPECIFICATION.md`
- `docs/SYSTEM_ARCHITECTURE.md`
- `docs/DATABASE_DESIGN.md`
- `docs/DEVELOPMENT_ROADMAP.md`
- `docs/TESTING_STRATEGY.md`
- `docs/SECURITY_STRATEGY.md`
- `docs/PERFORMANCE_STRATEGY.md`
- `docs/DEPLOYMENT_STRATEGY.md`
- `docs/audits/CODEBASE_AUDIT.md`
- `docs/CODE_REVIEW_STANDARDS.md`
- `docs/CODE_REVIEW_LOG.md`

Include an Architecture Decision Record (ADR) for significant technical decisions. Each ADR should record context, options considered, decision, consequences and date.

The implementation roadmap must be based on the actual repository state, dependencies between features, audit findings, available infrastructure and the definition of done. Identify a practical sequence of deliverable vertical slices. Do not create documentation that merely repeats this prompt; it must describe the actual system and decisions.

Proceed with verified remediation and actual implementation after planning. Do not stop at planning or documentation.

---

# 4. PRODUCT VISION

Build a multi-tenant email marketing SaaS platform that enables organisations to:

- Create and manage subscriber databases.
- Build professional email campaigns.
- Design emails with a sophisticated visual editor.
- Manage audiences.
- Create subscriber segments.
- Schedule and send campaigns.
- Automate email workflows.
- Manage reusable templates.
- Track campaign performance.
- Manage deliverability.
- Integrate with external services.
- Manage teams and permissions.
- Manage subscriptions and billing.

Each organisation must have properly isolated:

- Users.
- Contacts.
- Audiences.
- Campaigns.
- Templates.
- Automations.
- Sending configurations.
- Analytics.
- Integrations.
- Billing records.

Implement tenant isolation at the backend and database levels.

---

# 5. UI/UX AND DESIGN SYSTEM

UI/UX quality is a major product requirement.

The application must feel like a premium commercial SaaS product.

Do not create a generic admin template.

Follow modern design principles:

- Excellent visual hierarchy.
- Consistent spacing.
- Professional typography.
- Restrained colour palettes.
- Generous whitespace.
- Consistent component styling.
- Accessible contrast.
- Responsive layouts.
- Intuitive navigation.
- Clear interaction feedback.
- Thoughtful micro-interactions.
- Consistent design language.

Create a central design system containing:

- Colour tokens.
- Typography.
- Spacing.
- Shadows.
- Border radii.
- Buttons.
- Inputs.
- Tables.
- Cards.
- Modals.
- Dropdowns.
- Notifications.
- Tooltips.
- Navigation.
- Status indicators.

Every module must follow the same design system.

Avoid visual clutter, unnecessary gradients and inconsistent styling.

Implement polished:

- Loading states.
- Empty states.
- Error states.
- Success states.
- Confirmation dialogs.
- Form validation.
- Responsive navigation.

Support desktop, laptop, tablet and mobile screens.

The application must be accessible and keyboard navigable.

---

# 6. AUTHENTICATION AND ORGANISATION MANAGEMENT

Implement:

- Registration.
- Login.
- Logout.
- Password recovery.
- Email verification.
- Secure sessions.
- Multi-factor authentication support.
- User profiles.
- Organisation creation.
- Organisation switching.
- Team invitations.
- Role-based access control.
- Permission management.
- Audit logging.

Roles:

- Super Administrator.
- Organisation Owner.
- Administrator.
- Marketing Manager.
- Campaign Manager.
- Designer.
- Analyst.
- Read-only User.

Enforce permissions on the backend.

---

# 7. DASHBOARD

Create a polished analytics dashboard displaying:

- Total contacts.
- Active subscribers.
- New subscribers.
- Unsubscribed contacts.
- Campaigns sent.
- Delivery statistics.
- Open rates.
- Click-through rates.
- Bounce rates.
- Complaint rates.
- Unsubscribe rates.
- Audience growth.
- Recent activity.
- Campaign performance.
- Automation activity.

Include:

- Date filters.
- Comparison periods.
- Charts.
- Performance summaries.

Use actual database data.

Do not use permanently hardcoded statistics.

Optimise dashboard queries using cached or pre-aggregated statistics where appropriate.

---

# 8. CONTACT AND AUDIENCE MANAGEMENT

Build comprehensive contact management.

Implement:

- Contact creation.
- Contact editing.
- Contact deletion.
- CSV import.
- CSV export.
- Bulk operations.
- Duplicate detection.
- Custom fields.
- Custom attributes.
- Tags.
- Multiple audiences.
- Advanced filtering.
- Segmentation.
- Search.
- Contact history.
- Consent management.
- Subscriber preferences.

Subscriber states:

- Subscribed.
- Pending confirmation.
- Unsubscribed.
- Bounced.
- Suppressed.

Implement:

- Double opt-in.
- Consent timestamps.
- Consent source.
- Consent history.
- Import validation.
- Import previews.
- Import error reporting.

Process large imports in background batches.

Never load large CSV files entirely into memory.

Never send marketing campaigns to unsubscribed or suppressed contacts.

---

# 9. ADVANCED VISUAL EMAIL BUILDER

THIS IS THE FLAGSHIP FEATURE.

The email builder must be sophisticated, intuitive and commercially competitive.

Do not implement a basic rich-text editor.

Build a proper drag-and-drop email design environment.

## 9.1 Editor layout

Create:

- Left component library.
- Central editing canvas.
- Right properties inspector.
- Top toolbar.
- Desktop/mobile preview.
- Save status.
- Undo and redo.
- Preview.
- Test email.
- Export functionality.

## 9.2 Drag-and-drop

Allow users to:

- Add components.
- Reorder blocks.
- Duplicate blocks.
- Delete blocks.
- Move blocks.
- Edit content inline.
- Select rows.
- Select columns.
- Configure properties.
- Save reusable sections.

Provide clear visual selection states and drag indicators.

## 9.3 Content blocks

Include:

- Headings.
- Paragraphs.
- Rich text.
- Images.
- Buttons.
- Dividers.
- Spacers.
- Social links.
- Video thumbnails.
- HTML blocks.
- Navigation.
- Product blocks.
- Image and text combinations.
- Two-column layouts.
- Three-column layouts.
- Multi-column layouts.
- Headers.
- Footers.
- Logos.
- Promotional blocks.
- Coupons.

## 9.4 Styling

Support:

- Font families.
- Font sizes.
- Font weights.
- Colours.
- Background colours.
- Alignment.
- Padding.
- Margins.
- Borders.
- Border radius.
- Line height.
- Letter spacing.
- Button styles.
- Image dimensions.
- Column widths.
- Container widths.

## 9.5 Advanced capabilities

Implement:

- Desktop preview.
- Mobile preview.
- Tablet preview.
- Responsive layout controls.
- Global styles.
- Reusable content blocks.
- Custom templates.
- HTML editing.
- Merge tags.
- Personalisation.
- Conditional content where supported.
- Link management.
- Image library.
- Image uploads.
- Image optimisation.
- Autosave.
- Undo/redo history.
- Version history.
- Template duplication.

## 9.6 Brand kits

Implement reusable brand kits.

Users must be able to save:

- Brand logos.
- Primary colours.
- Secondary colours.
- Brand fonts.
- Button styles.
- Standard email backgrounds.
- Brand-specific design settings.

Allow multiple brand kits per organisation where appropriate.

Allow a brand kit to be applied to an email template.

Include brand consistency warnings when a design deviates from saved settings.

## 9.7 Reusable content library

Allow users to save:

- Headers.
- Footers.
- Product sections.
- Promotional sections.
- Call-to-action sections.
- Testimonials.
- Navigation sections.
- Custom layouts.

Users must be able to reuse saved content across campaigns.

Changes to saved components must not unexpectedly overwrite previously sent campaigns.

Use versioned reusable content.

## 9.8 Email document architecture

The editor must use a structured, validated document model.

Do not rely solely on arbitrary HTML as the source of truth.

The document model must support:

- Components.
- Rows.
- Columns.
- Styles.
- Properties.
- Content.
- Responsive settings.
- Versioning.
- Validation.

## 9.9 Email rendering engine

Use MJML or another suitable mature email markup solution.

Generate responsive HTML suitable for major email clients.

Implement:

- Email-safe markup.
- CSS inlining where appropriate.
- Table-based layouts where needed.
- Plain-text alternatives.
- Link validation.
- Image handling.
- Accessible markup.
- Outlook compatibility considerations.
- Preview generation.

Email compilation must be efficient and should not block normal application requests.

Use caching for repeatable rendering operations where safe.

## 9.10 Email compatibility testing

Build an email compatibility validation feature.

It should:

- Validate generated email HTML.
- Identify unsupported CSS.
- Detect missing image references.
- Detect malformed markup.
- Identify potentially problematic layouts.
- Check responsive settings.
- Identify missing unsubscribe links.
- Warn about oversized email content.

Allow integration with external email rendering testing services where appropriate.

Do not claim universal compatibility based only on local browser previews.

---

# 10. TEMPLATE MANAGEMENT

Create a professional template library.

Categories:

- Newsletters.
- Announcements.
- Promotions.
- Product launches.
- Welcome emails.
- Events.
- E-commerce.
- Abandoned carts.
- Transactional emails.
- Seasonal campaigns.

Implement:

- Visual previews.
- Template search.
- Category filtering.
- Template duplication.
- Template editing.
- Custom templates.
- Saved templates.
- Template versioning.

Ensure templates are responsive and email-client compatible.

---

# 11. CAMPAIGN MANAGEMENT

Implement complete campaign creation and management.

Campaign types:

- Regular campaigns.
- Scheduled campaigns.
- A/B testing.
- Automated campaigns.
- Transactional campaigns.
- RSS campaigns where practical.

Campaign creation workflow:

1. Create campaign.
2. Configure sender name.
3. Configure sender email.
4. Configure reply-to.
5. Select audience.
6. Configure segments.
7. Configure exclusions.
8. Design email.
9. Configure subject.
10. Configure preview text.
11. Preview email.
12. Send test email.
13. Validate campaign.
14. Schedule or send.
15. Monitor results.

Campaign statuses:

- Draft.
- Scheduled.
- Queued.
- Sending.
- Completed.
- Paused.
- Cancelled.
- Failed.

Implement:

- Campaign duplication.
- Campaign editing.
- Campaign archiving.
- Campaign validation.
- Campaign scheduling.
- Sending confirmation.

Validate:

- Sender details.
- Subject line.
- Recipients.
- Invalid links.
- Missing unsubscribe functionality.
- Missing footer information.
- Domain verification.
- Sending quotas.
- Suppression lists.

Use asynchronous delivery.

Never send a large campaign through a synchronous HTTP request.

---

# 12. EMAIL DELIVERY AND DELIVERABILITY MANAGEMENT

Design a modular email delivery architecture.

Support providers such as:

- Amazon SES.
- SendGrid.
- Mailgun.
- Postmark.
- Other providers through adapters.

Implement:

- Queue-based sending.
- Rate limiting.
- Batch delivery.
- Configurable concurrency.
- Retries.
- Idempotency.
- Provider event processing.
- Bounce handling.
- Complaint handling.
- Suppression management.
- Delivery logs.
- Sending quotas.
- Webhook validation.
- Provider health monitoring.

Support provider failover only where it is safe and does not create duplicate delivery.

## 12.1 Domain authentication

Create a sending domain configuration interface.

Support guidance and verification for:

- SPF.
- DKIM.
- DMARC.
- Custom tracking domains where supported.

Provide DNS record instructions.

Show domain verification status.

Explain outstanding configuration issues.

## 12.2 Deliverability dashboard

Create a dedicated deliverability monitoring dashboard.

Display:

- Sending domain health.
- Authentication status.
- SPF status.
- DKIM status.
- DMARC status.
- Bounce trends.
- Complaint trends.
- Suppression statistics.
- Sending limits.
- Provider health.
- Delivery event statistics.
- Reputation indicators where reliable data is available.

Provide warnings for:

- Missing authentication.
- High bounce rates.
- Elevated complaint rates.
- Invalid sending configuration.
- Provider restrictions.
- Unusual sending patterns.

Do not promise guaranteed inbox placement.

Implement reliable unsubscribe and suppression processing.

Support one-click unsubscribe where appropriate.

---

# 13. AUTOMATION WORKFLOW BUILDER

Create a visual workflow builder.

Use connected nodes and a clear visual canvas.

Triggers:

- New subscriber.
- Form submission.
- Tag added.
- Contact field updated.
- Date-based event.
- Campaign engagement.
- Supported e-commerce events.

Actions:

- Send email.
- Add tag.
- Remove tag.
- Update contact.
- Wait.
- Conditional branch.
- Webhook.
- Audience action.

Implement:

- Drag-and-drop workflow editing.
- Branching.
- Workflow validation.
- Activation.
- Deactivation.
- Execution history.
- Failure reporting.
- Retry handling.
- Persistent execution state.

Use background jobs and database persistence.

Implement configurable processing concurrency.

Do not keep active workflow execution state exclusively in application memory.

---

# 14. FORMS AND LANDING PAGES

Implement:

- Subscription forms.
- Embedded forms.
- Pop-up forms.
- Landing pages.
- Form templates.
- Custom fields.
- Validation.
- Double opt-in.
- Consent notices.
- Thank-you pages.
- Analytics.

Support secure embedding on external websites.

Keep embedded scripts lightweight.

---

# 15. ANALYTICS AND REPORTING

Track:

- Emails attempted.
- Emails accepted by receiving servers.
- Delivery events where available.
- Opens.
- Unique opens.
- Clicks.
- Unique clicks.
- Hard bounces.
- Soft bounces.
- Unsubscribes.
- Spam complaints.
- Conversion events where supported.

Implement:

- Campaign comparison.
- Date filtering.
- Audience reporting.
- Link performance.
- Device information where available.
- Geographic information where available.
- CSV exports.
- Downloadable reports.

Account for Apple Mail Privacy Protection and automated email security scanners.

Clearly distinguish measured events from estimated or unreliable engagement indicators.

Optimise analytics using aggregation and scheduled processing.

Do not perform expensive full-database calculations on every dashboard page load.

---

# 16. SAAS SUPER-ADMINISTRATION PORTAL

Create a separate administrative portal for the platform owner.

This must be separate from ordinary customer workspaces.

Include:

## Customer management

- View organisations.
- View organisation details.
- Manage accounts.
- Suspend accounts.
- Reactivate accounts.
- View subscription status.
- View usage statistics.
- Manage plan assignments.

## Platform configuration

- Configure pricing plans.
- Configure subscriber limits.
- Configure sending quotas.
- Configure feature availability.
- Manage global settings.
- Manage feature flags.

## System monitoring

- CPU usage.
- Memory usage.
- Disk utilisation.
- Queue depth.
- Failed jobs.
- Worker status.
- Database connection usage.
- Email provider health.
- Sending activity.
- System errors.

## Administration

- Audit logs.
- Platform announcements.
- System notifications.
- Customer support visibility.
- Maintenance mode.
- Operational settings.

Any administrative access to customer information must be permission-controlled and audited.

Never create unrestricted or undocumented access to tenant data.

---

# 17. INTEGRATIONS AND API

Create an extensible integration architecture.

Consider:

- Shopify.
- WooCommerce.
- WordPress.
- Zapier.
- Webhooks.
- CRM integrations.
- REST API.

Implement:

- API key management.
- API authentication.
- Webhook management.
- Integration logs.
- Error reporting.
- API rate limits.
- API documentation.

Use versioned API endpoints.

Implement secure webhook signature verification.

---

# 18. BILLING AND SUBSCRIPTIONS

Create configurable subscription plans:

- Free.
- Starter.
- Professional.
- Business.
- Enterprise.

Support limits for:

- Contacts.
- Monthly emails.
- Users.
- Audiences.
- Automations.
- Integrations.
- API requests.

Implement:

- Subscription management.
- Billing history.
- Invoices.
- Upgrades.
- Downgrades.
- Cancellation.
- Usage tracking.
- Payment status.
- Notifications.

Use an appropriate payment gateway.

Do not hardcode pricing limits throughout the application.

Enforce plan restrictions on the backend.

---

# 19. DATABASE ARCHITECTURE

Use PostgreSQL as the primary relational database unless an existing architecture justifies another suitable solution.

Create appropriate entities for:

- Users.
- Organisations.
- Memberships.
- Roles.
- Permissions.
- Contacts.
- Audiences.
- Segments.
- Tags.
- Consent records.
- Contact activities.
- Campaigns.
- Campaign recipients.
- Templates.
- Template versions.
- Email documents.
- Brand kits.
- Reusable content blocks.
- Automations.
- Automation nodes.
- Automation executions.
- Sending domains.
- Email provider configurations.
- Delivery events.
- Analytics.
- API keys.
- Integrations.
- Billing.
- Audit logs.

Implement:

- Foreign keys.
- Indexes.
- Unique constraints.
- Transactions.
- Migrations.
- Tenant isolation.
- Retention policies.
- Appropriate soft deletion.

Consider PostgreSQL Row-Level Security as an additional tenant-isolation mechanism.

Optimise queries for low-memory operation.

---

# 20. SECURITY AND COMPLIANCE

Implement:

- Secure password hashing.
- Secure session handling.
- CSRF protection where applicable.
- XSS protection.
- SQL injection protection.
- Input validation.
- Output encoding.
- Rate limiting.
- Secure API keys.
- Encryption of sensitive credentials.
- Secure uploads.
- Audit logging.
- Webhook signature validation.
- Secrets management.
- Dependency scanning.

Support compliance requirements appropriate to the jurisdictions served.

Account for:

- POPIA.
- GDPR.
- CAN-SPAM.
- CASL where applicable.

Implement:

- Consent management.
- Unsubscribe handling.
- Suppression lists.
- Data export.
- Data deletion.
- Privacy controls.
- Retention policies.

Document legal and operational responsibilities.

Do not claim legal compliance without appropriate verification.

---

# 21. TESTING AND QUALITY ASSURANCE

Testing is mandatory.

Every major feature must be thoroughly tested.

## Unit tests

Test:

- Business logic.
- Validation.
- Permissions.
- Campaign rules.
- Segmentation.
- Rendering.
- Automation conditions.
- Billing calculations.

## Integration tests

Test:

- Authentication.
- Database operations.
- Contact imports.
- Campaign creation.
- Email provider integration.
- Webhooks.
- Background jobs.
- Subscription operations.
- Tenant isolation.

## End-to-end testing

Use Playwright for complete workflows.

Test:

1. Register user.
2. Create organisation.
3. Create audience.
4. Import contacts.
5. Build email.
6. Save template.
7. Create campaign.
8. Send test email.
9. Schedule campaign.
10. Process delivery events.
11. View analytics.
12. Unsubscribe contact.
13. Verify suppression.

## Email builder testing

Test:

- Drag and drop.
- Editing.
- Reordering.
- Duplication.
- Deletion.
- Undo and redo.
- Autosave.
- Responsive preview.
- Template loading.
- Template saving.
- HTML compilation.
- Rendering validation.

## Visual testing

Capture screenshots and perform visual regression testing for:

- Dashboard.
- Email builder.
- Campaign screens.
- Audience management.
- Automation builder.
- Analytics.
- Administration portal.

## Performance testing

Test:

- Large contact imports.
- Large audiences.
- Campaign scheduling.
- Queue processing.
- Concurrent users.
- Database queries.
- Email compilation.
- Memory consumption.
- CPU consumption.

Test resource behaviour under constrained server configurations.

## Security testing

Test:

- Tenant isolation.
- Unauthorized access.
- Privilege escalation.
- Input validation.
- Authentication.
- Upload restrictions.
- Webhook security.

Never ignore failing tests.

Never use fake successful API responses to simulate completed functionality.

Create a test coverage report. Coverage is a diagnostic measure, not a substitute for meaningful assertions; do not game coverage by adding tests that exercise code without verifying behaviour.

## 21.1 MANDATORY CODE REVIEW PROCESS

Code review is a required engineering control for the initial audit, every bug fix, every feature, every refactor, every dependency change and every infrastructure/configuration change. It is not an optional final step.

### A. Review cadence

Perform reviews at three levels:

1. **Initial baseline review:** audit the existing repository as described in Section 3 before substantial implementation work.
2. **Change-level review:** review every logical change before marking its task complete. Keep changes focused enough to review meaningfully.
3. **Milestone review:** after completing a major module or phase, review the module end-to-end for consistency, security, tenant isolation, performance, regression risk and documentation drift.

### B. Required review sequence for every change

1. **Understand the change.** Read the relevant requirements, existing implementation, related tests and project conventions. Confirm the intended behaviour and identify affected routes, APIs, database tables, jobs, tenants and integrations.
2. **Check scope.** Inspect `git status` and the diff before editing and again after editing. Preserve unrelated and pre-existing changes. Do not reset, clean, stash, overwrite or amend work that is not yours.
3. **Review design and correctness.** Check whether the change solves the root problem, handles boundary conditions, preserves existing contracts and uses the correct architectural layer. Look for duplicated logic, hidden side effects, race conditions and inconsistent state transitions.
4. **Review security and privacy.** Verify authentication and authorisation on the server, tenant scoping, input validation, output encoding, safe error messages, secret handling, upload/download controls, rate limits and audit logging where relevant. Never rely on frontend-only permission checks.
5. **Review data and concurrency.** Check query scope, indexes, transactions, constraints, nullability, migration safety, locking, idempotency, retry behaviour and duplicate processing. Confirm background jobs can safely run more than once when retries are possible.
6. **Review performance and resource use.** Check for N+1 queries, unbounded reads, unnecessary computation, large in-memory collections, excessive API calls, heavyweight dependencies, blocking work in requests and worker concurrency that exceeds the server budget.
7. **Review usability and accessibility.** Check responsive layout, keyboard operation, semantic controls, validation, focus management, loading/error/empty states and consistent use of the design system.
8. **Review tests.** Confirm tests cover normal behaviour, negative cases, boundaries, permissions and regressions. Tests must be deterministic, isolated and meaningful. Do not delete, skip, weaken or broadly mock tests merely to obtain a passing result.
9. **Run quality checks.** Run the relevant formatter check, linter, type checker, unit tests, integration tests, build and security/dependency scans supported by the project. Run targeted E2E tests for user-critical changes. Record exact commands and outcomes.
10. **Inspect the final diff.** Review every changed file for accidental edits, debug statements, secrets, temporary code, TODO placeholders, commented-out production logic, unsafe defaults and generated files that should not be committed.
11. **Update evidence and documentation.** Update API docs, technical/user documentation, audit findings and project status where behaviour or architecture changed. Record review outcome in `docs/CODE_REVIEW_LOG.md`.
12. **Decide.** Mark the change Approved only when required checks pass and no unresolved release-blocking finding remains. Otherwise Fix Required, Blocked or Approved with documented non-blocking follow-ups.

### C. Review checklist

For each change, explicitly consider the applicable items below. Mark items Not Applicable only when there is a clear reason.

**Correctness and maintainability**

- Does the implementation meet the acceptance criteria and preserve existing behaviour?
- Is the logic clear, cohesive, appropriately typed and located in the correct layer?
- Are errors handled deliberately and user-facing messages safe and useful?
- Are edge cases, empty values, invalid input, time zones and state transitions handled?
- Are abstractions justified, and are unnecessary dependencies or complexity avoided?

**Security and tenant isolation**

- Is every protected operation authorised server-side, including object-level access?
- Is tenant context derived and enforced consistently in requests, jobs, queries, caches, files, exports and webhooks?
- Are inputs validated and outputs encoded for their context?
- Are secrets kept out of source, logs, client bundles and error responses?
- Are permissions, rate limits, CSRF/CORS policies, upload rules and webhook signatures appropriate?
- Does the change avoid exposing personal data or allowing cross-tenant access?

**Database and reliability**

- Are transactions and constraints used where data consistency requires them?
- Are migrations safe for existing data and compatible with deployment order?
- Are indexes appropriate and queries bounded?
- Are jobs, webhooks and provider callbacks idempotent or otherwise protected against duplicate execution?
- Are timeouts, retries, backoff, cancellation and failure handling appropriate?

**Performance and accessibility**

- Does the change respect CPU, RAM, database and queue limits on the target VPS?
- Does it avoid unnecessary rendering, polling, network requests and memory growth?
- Are UI controls keyboard accessible, labelled and responsive?
- Are loading, empty, success and error states covered?

**Tests and operations**

- Do tests verify observable outcomes rather than implementation details only?
- Are negative and permission-boundary tests included?
- Are logs structured and free of sensitive values?
- Are health checks, metrics and operational documentation updated where needed?
- Can the change be deployed and, where appropriate, rolled back safely?

### D. Independent review

Use a second reviewer, review agent or separate review pass when the environment supports it, especially for authentication, tenant isolation, payment/billing, email sending, data migrations, secrets and security-sensitive changes. The reviewer should assess the diff against requirements and the checklist, not simply repeat the implementer's explanation.

If no independent reviewer or agent is available, perform a deliberate second-pass review from a different perspective and state that it was a self-review. Never claim an independent review occurred when it did not.

### E. Review severity and blocking rules

Use the P0–P4 severity scale defined in Section 3.3. A change must not be approved while it introduces or leaves unresolved:

- P0 or P1 security vulnerabilities or privacy violations.
- Cross-tenant data access or privilege escalation.
- Credible data-loss or data-corruption risks.
- Broken unsubscribe, suppression or consent safeguards.
- Duplicate campaign delivery risks without safe idempotency controls.
- Failing critical tests or a failed production build caused by the change.

P2 issues must be fixed in the current phase unless a documented technical reason justifies a tracked deferral. P3/P4 issues may be deferred with an owner/context, rationale and target milestone. Do not hide blockers by lowering their severity.

### F. Review log format

For each review, add an entry to `docs/CODE_REVIEW_LOG.md` with:

- Date and change/task identifier.
- Files/modules reviewed.
- Summary of intended behaviour.
- Reviewer type: independent review or self-review.
- Checks and commands executed, with pass/fail results.
- Findings with severity and finding IDs.
- Fixes made and regression tests added.
- Outstanding risks or deferred issues.
- Final status: Approved, Fix Required or Blocked.

A review log entry must reflect checks that were actually run. Do not record a command as passing if it was not executed.

### G. No bypassing quality gates

Do not disable lint rules, type checks, security scans or tests simply to make the pipeline green. Do not weaken assertions, change expected values without justification, skip failing tests, suppress warnings globally or add broad exception handling to hide defects. If a check is genuinely unsuitable, document the reason and implement a proportionate alternative. A failing check must be investigated and either fixed or explicitly recorded as a pre-existing, understood blocker.

---

# 22. DOCUMENTATION REQUIREMENTS

Documentation is a core project deliverable.

Produce both Markdown and HTML documentation.

Documentation must reflect actual implemented functionality.

Never fabricate screenshots.

## 22.1 Technical documentation

Create:

docs/technical/

Include:

- System architecture.
- Technology stack.
- Project structure.
- Database schema.
- Entity relationships.
- API documentation.
- Authentication.
- Authorization.
- Multi-tenancy.
- Email builder architecture.
- Rendering pipeline.
- Campaign engine.
- Queue architecture.
- Automation engine.
- Delivery infrastructure.
- Webhooks.
- Security.
- Performance optimisation.
- Logging.
- Monitoring.
- Backup and recovery.
- Troubleshooting.

Use Mermaid diagrams where appropriate.

## 22.2 User manual

Create:

docs/user-manual/

Include step-by-step instructions for:

- Account registration.
- Organisation setup.
- Team management.
- Audience creation.
- Contact imports.
- Segmentation.
- Contact management.
- Email builder.
- Brand kits.
- Reusable content.
- Templates.
- Campaign creation.
- Test emails.
- Campaign scheduling.
- Automation workflows.
- Forms.
- Analytics.
- Deliverability management.
- Integrations.
- Billing.
- Settings.

Include real screenshots for important procedures.

## 22.3 Deployment documentation

Create:

docs/deployment/

Include:

- Server requirements.
- Low-resource server configuration.
- Operating system preparation.
- Domain configuration.
- DNS.
- Docker installation.
- Application setup.
- PostgreSQL configuration.
- Redis configuration where required.
- Environment variables.
- Secrets management.
- Email provider configuration.
- SPF.
- DKIM.
- DMARC.
- SSL.
- Reverse proxy.
- Firewall.
- Workers.
- Scheduled jobs.
- Database migrations.
- Backups.
- Restore procedures.
- Updates.
- Rollbacks.
- Monitoring.
- Log management.
- Troubleshooting.

Provide executable commands and actual configuration examples.

Include a dedicated deployment guide for a single VPS with limited resources.

Document recommended resource limits for each service.

Include instructions for increasing resources as the platform grows.

## 22.4 Campaign setup documentation

Create a complete email campaign setup guide covering:

- Provider configuration.
- Sending domain verification.
- DNS records.
- SPF.
- DKIM.
- DMARC.
- Audience creation.
- Subscriber imports.
- Consent management.
- Campaign design.
- Testing.
- Scheduling.
- Sending.
- Monitoring.
- Bounce handling.
- Unsubscribe handling.
- Deliverability improvement.

## 22.5 HTML documentation

Generate a complete HTML documentation website.

Include:

- Navigation sidebar.
- Search.
- Table of contents.
- Code highlighting.
- Screenshots.
- Diagrams.
- Responsive layout.
- Cross-linked articles.
- Version information.

Use Markdown as the maintainable source of truth where practical.

---

# 23. SCREENSHOT AND VISUAL VALIDATION

Run the actual application.

For every major module:

1. Open the application.
2. Navigate to the module.
3. Capture screenshots.
4. Inspect typography.
5. Inspect spacing.
6. Inspect alignment.
7. Inspect responsiveness.
8. Test interactions.
9. Correct defects.
10. Update documentation.

Store screenshots under:

docs/screenshots/

Organise screenshots by module.

Use actual application screenshots in the manuals.

---

# 24. RECOMMENDED TECHNICAL STACK

Inspect the existing project before choosing or changing technologies.

For a new implementation, consider:

Frontend:

- Next.js.
- React.
- TypeScript.
- Tailwind CSS.
- Accessible component primitives.

Backend:

- Node.js.
- TypeScript.
- NestJS or a suitably structured backend.

Database:

- PostgreSQL.
- Prisma or an efficient mature ORM.

Background processing:

- Redis.
- BullMQ or an appropriate lightweight job system.

Email:

- MJML.

Testing:

- Vitest or Jest.
- React Testing Library.
- Playwright.

Infrastructure:

- Docker.
- Docker Compose.
- Nginx.

File storage:

- S3-compatible storage or an appropriate external storage provider.

Monitoring:

- Lightweight structured logging.
- Health checks.
- Error tracking.

These are recommendations, not mandatory dependencies.

Choose the simplest appropriate tools.

Evaluate the memory footprint of each dependency.

Do not add Redis, an ORM, a monitoring service or another component simply because this prompt mentions it. Justify each choice against the resource budget and actual functional requirements.

---

# 25. DEVELOPMENT PHASES

Implement the application in controlled phases.

Phase 1: Repository discovery, baseline checks, full codebase audit, prioritised remediation plan and architecture.

Phase 2: Foundation and design system.

Phase 3: Authentication and multi-tenancy.

Phase 4: Dashboard.

Phase 5: Contacts and audience management.

Phase 6: Visual email builder.

Phase 7: Brand kits and reusable content.

Phase 8: Templates and rendering engine.

Phase 9: Campaign management.

Phase 10: Email delivery infrastructure.

Phase 11: Deliverability dashboard.

Phase 12: Analytics and reporting.

Phase 13: Automation engine.

Phase 14: Forms and landing pages.

Phase 15: Integrations and API.

Phase 16: Billing and subscription management.

Phase 17: SaaS super-administrator portal.

Phase 18: Performance and resource optimisation.

Phase 19: Security hardening.

Phase 20: Comprehensive testing, security verification and milestone code review.

Phase 21: Technical and user documentation, including audit and code-review records.

Phase 22: Deployment and production verification, including final release-readiness review.

Code review and audit remediation are continuous activities across every phase, not tasks postponed until Phase 20.

Adjust sequencing where dependencies require it.

Maintain a project task tracker.

---

# 26. DEFINITION OF DONE

A feature is not complete merely because its frontend exists.

A feature is complete only when:

- Backend functionality exists.
- Frontend functionality exists.
- Database persistence works.
- Validation works.
- Permissions are enforced.
- Error handling exists.
- Loading states exist.
- Empty states exist.
- Responsive behaviour is tested.
- Unit tests pass.
- Integration tests pass where applicable.
- Relevant E2E tests pass.
- Visual inspection is completed.
- Documentation is updated.
- The change has completed the mandatory code-review process in Section 21.1.
- The final diff has been inspected and contains no accidental, temporary or sensitive changes.
- Relevant audit findings have been fixed or explicitly tracked with a justified residual-risk decision.
- Regression tests cover the defect or behaviour addressed by the change.

The platform is production-ready only when:

- Core user journeys work.
- Email sending is verified through a real provider.
- Unsubscribe processing works.
- Suppression works.
- Domain authentication is documented.
- Tenant isolation is tested.
- Security testing is completed.
- Resource utilisation has been measured.
- Backup and restore are verified.
- Monitoring works.
- Deployment is reproducible.
- Documentation is complete.
- No critical unresolved defects remain.
- The initial codebase audit has been completed and its findings register is current.
- P0 and P1 findings are resolved, and any remaining lower-severity risks are documented, accepted by the appropriate decision-maker and scheduled where necessary.
- Major modules have passed milestone code review.
- Security, tenant-isolation, performance and recovery checks have evidence recorded.

Do not claim production readiness based on successful compilation, a passing happy-path demo or a high test-coverage percentage alone.

---

# 27. PERSISTENT PROJECT MANAGEMENT

Maintain:

docs/PROJECT_STATUS.md

It must record:

- Canonical repository: `https://github.com/nlunga/mailora.git`.
- Current branch and last verified commit.
- Current implementation phase.
- Completed milestones.
- Implemented functionality.
- Outstanding functionality.
- Known defects.
- Tests performed.
- Test results.
- Outstanding documentation.
- Performance issues.
- Resource utilisation observations.
- Architectural decisions.
- Audit coverage: modules inspected and modules still outstanding.
- Open audit findings by severity, status and owner/next action.
- Code reviews completed, review outcomes and outstanding blockers.
- Quality-gate results, including commands run and known baseline failures.
- Accepted risks and rationale.
- Next specific development tasks.

At the beginning of each new session:

1. Read `docs/PROJECT_STATUS.md`, the latest audit register and the latest code-review log.
2. Inspect the relevant code and the current Git working tree before editing.
3. Understand the current implementation, completed verification and known baseline failures.
4. Continue from the highest-priority outstanding task or blocker.
5. Avoid duplicating completed work and do not assume a previously reported fix remains correct without checking relevant evidence.

Update the status file, audit register and review log continuously. Keep `docs/PROJECT_STATUS.md` aligned with the actual repository state.

Never claim a feature exists unless it has actually been implemented and verified.

---

# 28. FINAL EXECUTION INSTRUCTIONS

Begin by locating and validating the canonical `nlunga/mailora` checkout as required by Section 0. Inspect its Git working tree and repository-specific instructions. Do not start in a separate project directory, with a rewrite or by generating new screens.

Execute in this order, adapting the sequence to the actual repository and dependencies:

1. Verify the canonical remote is `https://github.com/nlunga/mailora.git`; locate or clone the checkout without overwriting existing files, and confirm the working directory is the repository root.
2. Record the remote, branch, commit, existing local changes and repository instructions; establish a safe baseline of tests and quality checks.
3. Map critical application flows, data ownership, authentication, authorisation, tenant isolation, database access and background processing.
4. Perform the systematic codebase audit described in Section 3.2.
5. Create the audit register with evidence, severity, impact and remediation steps.
6. Fix verified P0/P1 issues first; then address relevant P2 issues. Add regression tests and re-review every fix.
7. Report the audit findings, including what was inspected, what was not inspected, baseline failures, fixes completed and residual risks.
8. Recommend or confirm the architecture based on evidence from the existing repository. Record significant decisions as ADRs.
9. Assess server resource requirements and identify bottlenecks against the low-resource targets.
10. Establish or improve the design system without breaking existing working UI patterns unnecessarily.
11. Create or update project, architecture, security, testing, performance, deployment and audit documentation.
12. Create a prioritised roadmap and begin implementation through small, end-to-end vertical slices.
13. For each change, follow the mandatory code-review workflow, add appropriate automated tests and inspect the final diff.
14. Test every major feature, including failure cases, permissions, tenant boundaries and background processing.
15. Run and inspect the actual UI, test responsive behaviour and capture genuine screenshots.
16. Measure and optimise resource consumption; do not report unmeasured performance claims.
17. Maintain documentation, project status, audit findings and code-review records.
18. Prepare deployment configuration, backup/restore and rollback procedures.
19. Complete milestone and final release-readiness reviews before describing the platform as production-ready.

Do not stop after planning or reporting findings. Implement safe, appropriate fixes and proceed with development. If a fix cannot be made safely in the current session, record the exact blocker, evidence, risk and next action rather than silently ignoring it.

Do not generate superficial placeholder functionality.

Do not build the entire application in one uncontrolled batch.

Do not introduce unnecessary infrastructure.

Prioritise a reliable modular monolith that runs efficiently on modest hardware.

If the project cannot be completed in one session, save progress and continue systematically in subsequent sessions.

The application must be designed to run efficiently on a modest VPS initially while allowing controlled growth as the customer base and email volumes increase.

# 29. REQUIRED AUDIT AND IMPLEMENTATION REPORTING

At the end of each substantial work session or milestone, provide a concise, evidence-based report containing:

1. **Repository state:** canonical remote URL, repository root, branch, commit identifier, working-tree status and any pre-existing changes that were preserved.
2. **Audit coverage:** modules/files or critical flows inspected, and what remains unreviewed.
3. **Findings:** count by P0–P4 severity, with the most important finding IDs and their impact.
4. **Fixes implemented:** exact areas changed, root causes addressed and regression tests added.
5. **Verification:** commands actually executed and their results. Separate passing checks, failing checks, skipped checks and checks unavailable in the environment.
6. **Code review:** review type, areas covered, findings raised and final review status.
7. **Residual risks:** unresolved defects, accepted risks, assumptions and blockers.
8. **Next actions:** the highest-priority specific tasks based on the current state.

Distinguish clearly between **implemented**, **partially implemented**, **planned**, **mocked**, **unverified** and **blocked** functionality. Never describe a planned or mocked capability as complete. Never claim the full codebase has been audited when only selected files or modules were inspected.

# FINAL PRODUCT OBJECTIVE

Deliver a beautiful, sophisticated, secure, lightweight and production-ready email marketing SaaS platform.

The email builder must be exceptional.

The UI/UX must be premium.

The campaign engine must be reliable.

The automation engine must be robust.

The deliverability infrastructure must be comprehensive.

The SaaS administration portal must be functional.

The application must operate efficiently on low-resource infrastructure.

Every critical feature must be thoroughly tested.

Technical documentation, user manuals and deployment instructions must be available in Markdown and HTML, with real screenshots.

The final result must be a genuine commercial software product.

BEGIN BY INSPECTING THE EXISTING PROJECT AND CREATING THE IMPLEMENTATION PLAN. THEN PROCEED WITH DEVELOPMENT.