/// <reference types="vitest/config" />
import { defineConfig, defaultClientConditions } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    // Consume workspace packages from source in dev and build.
    conditions: ['source', ...defaultClientConditions],
  },
  server: {
    port: Number(process.env.WEB_PORT ?? 5173),
    strictPort: true,
    // `/f/` serves hosted form pages from the API (ADR-0014).
    proxy: {
      '/api': process.env.API_PROXY_TARGET ?? 'http://127.0.0.1:3000',
      '/f/': process.env.API_PROXY_TARGET ?? 'http://127.0.0.1:3000',
      // Image-library files (ADR-0022); Nginx serves them in production.
      '/i/': process.env.API_PROXY_TARGET ?? 'http://127.0.0.1:3000',
      // Help and guides (`npm run help:dev`); Nginx serves the built pages in production.
      '/docs/': process.env.HELP_PROXY_TARGET ?? 'http://127.0.0.1:5180',
    },
  },
  build: {
    target: 'es2022',
    sourcemap: true,
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['src/test-setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    css: false,
    coverage: {
      provider: 'v8',
      include: ['src/**'],
      exclude: ['src/**/*.test.{ts,tsx}', 'src/test-setup.ts'],
      reporter: ['text-summary', 'json-summary', 'html'],
    },
  },
});
