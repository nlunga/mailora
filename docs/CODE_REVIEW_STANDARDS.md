# Code Review Standards

Every change follows the sequence and checklist in brief §21.1 (B and C). This page records the
project-specific rules reviewers must check, then the gate.

## Project-specific checks

1. **Tenant tables:** new table with `organisation_id` → RLS enabled + forced, policies for each command, a cross-tenant negative test.
2. **Tenant queries:** run inside `withTenant` / `inActiveOrganisation`, _and_ filter by `organisation_id` explicitly.
3. **Permissions:** route uses `inActiveOrganisation(…, '<permission>')`; new permissions added to `packages/shared/src/permissions.ts` with role tests.
4. **Audit:** security-relevant changes write an audit row in the same transaction; no secrets in metadata.
5. **Inputs:** Zod schema in `@mailora/shared` when the web app also validates it.
6. **Queries:** bounded (limit or keyset); indexed; no per-row loops over large sets.
7. **Jobs (when present):** idempotent, safe to retry, tenant context passed explicitly.
8. **UI:** design tokens only; labelled controls; loading/empty/error states; works at 390 px width.
9. **Bundle:** heavy dependencies only in lazy routes; check `vite build` output for entry-chunk growth.

## Gate

`npm run check` passes (format, lint, typecheck, unit/integration/component tests, build), and
`npm run e2e` passes for user-facing changes. Results go in [`CODE_REVIEW_LOG.md`](CODE_REVIEW_LOG.md).

Blocking rules and severities: brief §21.1 E, with P0–P4 as defined in
[`audits/CODEBASE_AUDIT.md`](audits/CODEBASE_AUDIT.md).
