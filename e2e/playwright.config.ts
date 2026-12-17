import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests run the real API (against the dedicated mailora_e2e
 * database) and the Vite dev server on ports that do not clash with local dev.
 */
const API_PORT = 3100;
const WEB_PORT = 5174;
const WEB_ORIGIN = `http://localhost:${WEB_PORT}`;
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
      },
    },
    {
      command: 'npm run dev -w @mailora/web',
      cwd: '..',
      url: WEB_ORIGIN,
      reuseExistingServer: false,
      timeout: 60_000,
      env: { WEB_PORT: String(WEB_PORT), API_PROXY_TARGET: `http://127.0.0.1:${API_PORT}` },
    },
  ],
});
