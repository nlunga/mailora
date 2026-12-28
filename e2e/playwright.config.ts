import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests run the real API (against the dedicated mailora_e2e
 * database) and the Vite dev server on ports that do not clash with local dev.
 */
const API_PORT = 3100;
const WEB_PORT = 5174;
/** The help pages behind /docs/, apart from a local `npm run help:dev`. */
const HELP_PORT = 5181;
const WEB_ORIGIN = `http://localhost:${WEB_PORT}`;
/** Local SMTP sink (e2e/mail-sink.ts); tests read delivered mail over HTTP. */
export const SINK_SMTP_PORT = 1126;
export const SINK_HTTP_PORT = 8126;
const E2E_DB =
  process.env.E2E_DATABASE_URL ?? 'postgres://mailora_app:mailora_app@localhost:5432/mailora_e2e';
const E2E_OWNER_DB =
  process.env.E2E_DATABASE_MIGRATION_URL ??
  'postgres://mailora_owner:mailora_owner@localhost:5432/mailora_e2e';
process.env.E2E_DATABASE_MIGRATION_URL = E2E_OWNER_DB;

export default defineConfig({
  testDir: './tests',
  globalSetup: './global-setup.ts',
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: WEB_ORIGIN,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] }, testIgnore: /screenshots/ },
    { name: 'mobile', use: { ...devices['Pixel 7'] }, testIgnore: /screenshots/ },
    { name: 'screenshots', use: { ...devices['Desktop Chrome'] }, testMatch: /screenshots/ },
  ],
  webServer: [
    {
      command: 'npm run dev -w @mailora/api',
      cwd: '..',
      url: `http://127.0.0.1:${API_PORT}/api/health/ready`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        NODE_ENV: 'development',
        PORT: String(API_PORT),
        LOG_LEVEL: 'warn',
        DATABASE_URL: E2E_DB,
        APP_ORIGIN: WEB_ORIGIN,
        AUTH_RATE_LIMIT_PER_MINUTE: '1000',
        // No real DNS for test domains: campaigns may send from unverified
        // domains, unsigned, to the local sink (ADR-0011; never in production).
        SENDING_DOMAIN_POLICY: 'warn',
        // Its own export files, apart from a local dev server's (ADR-0025).
        EXPORT_STORAGE_DIR: '.data/e2e-exports',
      },
    },
    {
      command: 'npx tsx e2e/mail-sink.ts',
      cwd: '..',
      url: `http://127.0.0.1:${SINK_HTTP_PORT}/health`,
      reuseExistingServer: false,
      timeout: 30_000,
      env: { SINK_SMTP_PORT: String(SINK_SMTP_PORT), SINK_HTTP_PORT: String(SINK_HTTP_PORT) },
    },
    {
      // The job worker: delivers platform email to the sink. No HTTP port, so
      // Playwright starts it without waiting; tests poll the sink for mail.
      command: 'npm run dev:worker -w @mailora/api',
      cwd: '..',
      reuseExistingServer: false,
      env: {
        NODE_ENV: 'development',
        LOG_LEVEL: 'warn',
        DATABASE_URL: E2E_DB,
        APP_ORIGIN: WEB_ORIGIN,
        MAIL_TRANSPORT: 'smtp',
        SMTP_HOST: '127.0.0.1',
        SMTP_PORT: String(SINK_SMTP_PORT),
        SMTP_SECURE: 'false',
        // Campaign delivery goes to the same local sink: never anywhere real.
        DELIVERY_PROVIDER: 'smtp',
        DELIVERY_SMTP_HOST: '127.0.0.1',
        DELIVERY_SMTP_PORT: String(SINK_SMTP_PORT),
        WORKER_POLL_INTERVAL_SECONDS: '1',
        AUTOMATION_POLL_SECONDS: '2',
        SENDING_DOMAIN_POLICY: 'warn',
        EXPORT_STORAGE_DIR: '.data/e2e-exports',
      },
    },
    {
      // Vite 8 refuses a second dev server per project; this one uses its own
      // port and API, so it may run beside a local `npm run dev:web`.
      command: 'npm run dev -w @mailora/web -- --bypass-lock',
      cwd: '..',
      url: WEB_ORIGIN,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        WEB_PORT: String(WEB_PORT),
        API_PROXY_TARGET: `http://127.0.0.1:${API_PORT}`,
        HELP_PROXY_TARGET: `http://127.0.0.1:${HELP_PORT}`,
      },
    },
    {
      command: `npx vitepress dev docs --port ${HELP_PORT} --strictPort --host 127.0.0.1`,
      cwd: '..',
      url: `http://127.0.0.1:${HELP_PORT}/docs/`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: { MAILORA_DOCS: 'help', MAILORA_DOCS_CACHE: 'e2e-cache' },
    },
  ],
});
