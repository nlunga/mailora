import { defineConfig } from 'vitest/config';

const testDb =
  process.env.TEST_DATABASE_URL ?? 'postgres://mailora_app:mailora_app@localhost:5432/mailora_test';
const testMigrationDb =
  process.env.TEST_DATABASE_MIGRATION_URL ??
  'postgres://mailora_owner:mailora_owner@localhost:5432/mailora_test';

// Global setup runs in the main process, which does not receive `test.env`.
process.env.DATABASE_MIGRATION_URL = testMigrationDb;

export default defineConfig({
  // Resolve the workspace package to its TypeScript sources. Tests run in
  // Vite's SSR environment, which ignores the top-level resolve.conditions.
  resolve: { conditions: ['source'] },
  ssr: { resolve: { conditions: ['source'], externalConditions: ['source'] } },
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    globalSetup: ['test/global-setup.ts'],
    // Integration tests share one database and reset it between tests.
    fileParallelism: false,
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: process.env.TEST_LOG_LEVEL ?? 'silent',
      DATABASE_URL: testDb,
      DATABASE_MIGRATION_URL: testMigrationDb,
      APP_ORIGIN: 'http://localhost:5173',
    },
    coverage: {
      provider: 'v8',
      include: ['src/**'],
      exclude: ['src/**/*.test.{ts,tsx}', 'src/test-setup.ts'],
      reporter: ['text-summary', 'json-summary', 'html'],
    },
  },
});
