# Testing Strategy

| Layer           | Tool                                    | Location                           | Runs against                                                 |
| --------------- | --------------------------------------- | ---------------------------------- | ------------------------------------------------------------ |
| Unit            | Vitest                                  | `packages/shared/src/**/*.test.ts` | pure functions                                               |
| API integration | Vitest + `fastify.inject`               | `apps/api/test/*.test.ts`          | real PostgreSQL `mailora_test`, as the restricted app role   |
| Component       | Vitest + Testing Library + jsdom        | `apps/web/src/**/*.test.tsx`       | rendered components; `fetch` stubbed at the network boundary |
| Jobs            | Vitest against real pg-boss             | `apps/api/test/jobs.test.ts`       | worker started as the app role; schema-drift check           |
| End-to-end      | Playwright (Chromium desktop + Pixel 7) | `e2e/tests`                        | real API + Vite dev server + `mailora_e2e`                   |
| Screenshots     | Playwright                              | `e2e/tests/screenshots.spec.ts`    | captured into `docs/screenshots/`                            |

## Principles

- **No mocked database in API tests.** Tenant isolation can only be proven against real RLS.
- Integration tests run as `mailora_app`, the same role as production, so RLS is exercised. Fixtures and assertions use the owner role.
- Every security control has a negative test (forbidden path), not just a happy path.
- Safety rails: integration tests refuse to run unless the database name ends in `_test`, and E2E resets only databases ending in `_e2e`.
- Tests are deterministic: unique emails per test, database truncated between tests, serial execution for DB suites.
- Mutation check for critical controls: disabling RLS on the test DB must make the RLS tests fail (verified 2026-12-17).

## Commands

```bash
scripts/setup-local-db.sh mailora_dev mailora_test mailora_e2e   # once
npm test                 # unit + integration + component
npm run e2e              # Playwright (starts API on :3100 and web on :5174)
npm run e2e:screenshots  # refresh docs/screenshots
npm run check            # format, lint, typecheck, tests, build
```

## Coverage

`npx vitest run --coverage` in a workspace produces a v8 report. Coverage is diagnostic only; no
percentage gate is enforced, to avoid assertion-free tests.

## Planned

Visual regression baselines once the design stabilises; load tests for imports and sending
(k6 or autocannon) in the performance phase; webhook signature tests with provider fixtures.

## Email in tests (slice 5)

- **API integration tests:**
  - Most tests run queued jobs through the real handler into an in-memory mailer (`deliverQueuedEmails`).
  - One test runs the real worker against an in-process SMTP server (`test/mail-catcher.ts`, built on `smtp-server`).
- **E2E:**
  - Playwright starts the worker and `e2e/mail-sink.ts`, an SMTP sink bound to 127.0.0.1 with JSON over HTTP.
  - Tests read the emailed links from the sink. Nothing is ever relayed.
- **Guard test:** `apps/api/src/shared-resolution.test.ts` fails if the API tests ever resolve `@mailora/shared` to its built `dist/` instead of its sources.
