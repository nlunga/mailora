# Test coverage report (slice 21d)

_Measured 2026-12-26 with `npm run coverage` (Vitest, V8 provider). Each workspace writes an HTML
report to its own `coverage/` folder (git-ignored)._

Coverage shows which code no test runs. It does not show whether a test checks anything, so it is a
diagnostic, never a target: no percentage gate is enforced, and no test was added to raise a number.
The Playwright suite (49 tests on desktop and mobile) is not included in these figures.

## Summary

| Workspace         | Tests                 | Lines         | Branches      | Functions     |
| ----------------- | --------------------- | ------------- | ------------- | ------------- |
| `packages/shared` | 121                   | 92.1% (967)   | 86.7% (671)   | 80.8% (208)   |
| `packages/email`  | 33                    | 96.6% (388)   | 85.7% (363)   | 93.0% (100)   |
| `apps/api`        | 665 (+2 opt-in skips) | 89.8% (7,703) | 79.6% (5,346) | 89.3% (1,806) |
| `apps/web`        | 216                   | 62.7% (5,149) | 55.3% (5,319) | 52.6% (2,297) |

Figures in brackets are the totals measured.

## API

The API's integration tests run against a real PostgreSQL database with row-level security, so most
of its code runs as it does in production.

Files with no unit coverage, and why:

- `server.ts`, `worker.ts`, `db/migrate.ts`, `cli/admin.ts`, `cli/sync-paystack-plans.ts`: process
  entry points and command-line tools. Their logic is in modules the tests import (`buildApp`, the
  job handlers, the admin functions). E2E starts the API server and the worker, and the slice 21a checks
  ran the production stack, migrations and admin CLI.
- `jobs/worker.ts` (31.5%): the pg-boss wiring. Each handler it registers is tested directly.

Security-relevant code is well covered: tenant context (`db/tenant.ts`), the secret box, one-time
tokens and session handling all at 100% of lines; the Origin check, TOTP, password hashing, signed
links, SNS verification and webhook signing between 88% and 100%. Uncovered lines there are error
fallbacks (a malformed `Referer` header, a hash that cannot be parsed) and one guard behind another:
`requireAdmin`'s final user and session comparison is never reached because the database function
refuses a mismatched admin session first.

Lowest-covered branches worth a test later: provider domain status mapping
(`delivery/provider-domains.ts`, 56% of branches), sending-domain service (51%), the queue client
(42%) and automation job edge cases (70%).

## Web

The web app's component tests cover forms, lists, permissions in the interface and the email
builder's logic. Screens with no component test are mostly covered by Playwright:

| Screen                                               | Covered by                                                                                |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Email builder (`BuilderPage`, `Inspector`, `Canvas`) | `email-builder.spec.ts` (drag and drop, editing, keyboard moves, undo, autosave, preview) |
| Register, forgotten password, new organisation       | `auth-and-organisations.spec.ts`, `email-flows.spec.ts`                                   |
| Audiences, contact fields and tags                   | `contacts.spec.ts`                                                                        |
| Webhooks                                             | `integrations.spec.ts`                                                                    |
| Automation trigger and step panels                   | `automations.spec.ts`                                                                     |
| Super-admin portal (organisations, settings, audit)  | `admin.spec.ts`, screenshots; the API side in `admin.test.ts`                             |
| Super-admin **Users** page (lock, unlock, sign out)  | API only (`admin.test.ts`): no web test (AUD-373)                                         |

## Shared packages

- `shared/integrations.ts` (55% of lines): the uncovered lines are display formatters (money,
  revenue) used by the web app. The webhook address check lives in the API and has its own tests.
- `email`: every renderer and sanitiser path is covered except some error fallbacks.

## Running it

```bash
npm run coverage                       # every workspace
npm run coverage -w @mailora/api       # one workspace; open apps/api/coverage/index.html
```
