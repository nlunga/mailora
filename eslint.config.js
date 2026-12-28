import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/coverage/**',
      '**/node_modules/**',
      'apps/api/drizzle/**',
      'docs/.vitepress/cache/**',
      'docs/.vitepress/help/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': 'error',
      'no-console': 'error',
    },
  },
  {
    files: [
      'apps/api/**/*.ts',
      'packages/**/*.ts',
      'scripts/**/*.{js,mjs}',
      'loadtest/**/*.mjs',
      '*.js',
    ],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    languageOptions: { globals: globals.browser },
    plugins: { 'react-hooks': reactHooks },
    rules: reactHooks.configs.recommended.rules,
  },
  {
    // Documentation site (slice 21c): config runs in Node, the theme in the browser.
    files: ['docs/.vitepress/config.ts'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['docs/.vitepress/theme/**/*.ts'],
    languageOptions: { globals: globals.browser },
  },
  {
    // The form embed script runs on visitors' browsers (ADR-0014): plain script, browser globals.
    files: ['apps/api/public/**/*.js'],
    languageOptions: { globals: globals.browser, sourceType: 'script' },
  },
);
