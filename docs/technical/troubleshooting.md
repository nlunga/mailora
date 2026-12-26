# Troubleshooting

For developers working on Mailora locally. For a production server, see
[Deployment troubleshooting](../deployment/troubleshooting.md).

## Setting up

| Symptom                                                                  | Cause                                                     | Fix                                                                                  |
| ------------------------------------------------------------------------ | --------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| API exits with `Invalid environment configuration:` and names            | A setting in `.env` is missing or malformed               | Compare with `.env.example`; the message lists the variable names                    |
| API refuses to start: the role bypasses row-level security               | Connected as the owner or a superuser                     | `DATABASE_URL` must use `mailora_app`; `scripts/setup-local-db.sh` creates the roles |
| `permission denied for table …` in the API                               | Migrations not applied, or grants missing for a new table | `npm run db:migrate`; a new table needs grants and policies in a custom migration    |
| Verification and invitation emails never arrive                          | No local SMTP catcher, or the worker is not running       | Start Mailpit or MailHog (SMTP 1025, inbox on 8025) and `npm run dev:worker`         |
| Every request from the web app fails (proxy errors in the Vite terminal) | The API is not running on port 3000                       | `npm run dev:api`; Vite proxies `/api` to it                                         |

## Data and tenancy

| Symptom                                                                | Cause                                                         | Fix                                                                                                              |
| ---------------------------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| A query returns no rows although the data exists                       | No tenant context: row-level security hides everything        | Run it inside `inActiveOrganisation`, `withTenant` or `setTenantContext` ([Multi-tenancy](./multi-tenancy.md))   |
| `new row violates row-level security policy`                           | Inserting with a different `organisation_id` from the context | Take the organisation from the scope, never from the request body                                                |
| `insert or update … violates foreign key constraint … organisation_id` | A reference to another organisation's row                     | Composite keys refuse it by design; check the id belongs to the active organisation                              |
| A change to an applied migration has no effect                         | Applied migrations are never re-run                           | Write a new migration; to start a local database afresh, drop it, re-run `scripts/setup-local-db.sh` and migrate |
| `tenancy.test.ts` fails on an index definition                         | A descending index declared without `nullsFirst()`            | Use `.desc().nullsFirst()` so the index matches `ORDER BY … DESC`                                                |

## Tests

| Symptom                                           | Cause                                                                       | Fix                                                                                                    |
| ------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `api-reference.test.ts` fails                     | A route or the public API changed; the generated page is stale              | `UPDATE_API_REFERENCE=1 npx vitest run test/api-reference.test.ts` in `apps/api`, then commit the page |
| E2E tests fail at random while you edit API files | The E2E API runs under `tsx watch` and restarts on every save               | Don't edit API files during `npm run e2e`                                                              |
| E2E cannot start: port in use                     | Another E2E run, or something on its ports (API, Vite, mail sink 1126/8126) | Stop the other run; E2E uses its own ports and database and can run beside the dev servers             |
| Screenshots changed unexpectedly                  | The UI changed, or fonts differ between machines                            | Review them; regenerate with `npm run e2e:screenshots`                                                 |
| Load tests interfere with other tests             | They saturate the CPU and the database                                      | Run them alone ([`loadtest/`](../../loadtest/README.md))                                               |

## Email rendering

| Symptom                              | Cause                                                      | Fix                                                                           |
| ------------------------------------ | ---------------------------------------------------------- | ----------------------------------------------------------------------------- |
| First preview takes a second or more | The render thread starts and loads MJML on first use       | Expected; later renders take tens of milliseconds                             |
| `RENDER_BUSY` (503)                  | More than 20 renders waiting                               | Retry; in production, check what is rendering so much                         |
| `RENDER_TIMEOUT`                     | A render took over `EMAIL_RENDER_TIMEOUT_MS`               | Look for an unusually large document or HTML block                            |
| Content of an HTML block disappears  | The sanitiser removed tags or styles outside its allowlist | The preview's issues list says what was removed ([Rendering](./rendering.md)) |

## Sending locally

| Symptom                                        | Cause                                                                                              | Fix                                                                                      |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Campaign stays `queued`                        | The worker is not running                                                                          | `npm run dev:worker`; the hourly maintenance job also re-enqueues lost delivery jobs     |
| Scheduling refused: sender domain not verified | `SENDING_DOMAIN_POLICY=require` and no real DNS locally                                            | Use `SENDING_DOMAIN_POLICY=warn` in development                                          |
| Campaign pauses with a provider reason         | The SMTP server refused credentials or the sender                                                  | Check `DELIVERY_SMTP_*` and the worker log                                               |
| Open and click figures stay at zero            | Tracking URLs point at `APP_ORIGIN`, which the mail client cannot reach, or a scanner was filtered | Open the email from a browser that can reach the app; scanners are not counted as people |
