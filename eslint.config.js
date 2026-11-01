// @ts-check
import eslint from '@eslint/js';
import tactus from '@tactus/eslint-plugin';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

// Exceptions to the hard rules (AGENTS.md). Each path here needs the operator's review.
/** Adapters that convert between Date and Temporal at a library boundary (ADR-025). */
const DATE_ADAPTERS = /** @type {string[]} */ ([]);

export const ignores = ['**/dist/', '**/coverage/'];

/** Also run by eslint.hard-rules.config.js, which ignores inline disable comments. */
export const hardRules = defineConfig(
  {
    plugins: { tactus },
    rules: {
      // Runtime output goes through @tactus/observability's redacting logger (ADR-017, invariant 10).
      'no-console': 'error',
      'tactus/no-date': 'error',
      'tactus/no-disable': 'error',
      'tactus/no-raw-http': 'error',
      'tactus/no-raw-sql': 'error',
      'tactus/no-system-clock': 'error',
    },
  },
  {
    files: ['packages/clock/**'],
    rules: { 'tactus/no-system-clock': 'off' },
  },
  {
    // SSRF is a server-side risk; browser and native code only call our own API.
    files: [
      'packages/http-guard/**',
      'packages/api-client/**',
      'apps/web/**',
      'apps/mobile/**',
    ],
    rules: { 'tactus/no-raw-http': 'off' },
  },
  {
    files: ['packages/audience/**'],
    rules: { 'tactus/no-raw-sql': 'off' },
  },
  {
    // Dev-time CLIs and lint tooling; they never handle member data.
    files: ['scripts/**', 'tooling/**'],
    rules: { 'no-console': 'off' },
  },
  DATE_ADAPTERS.length > 0
    ? { files: DATE_ADAPTERS, rules: { 'tactus/no-date': 'off' } }
    : [],
);

export default defineConfig(
  globalIgnores(ignores),
  eslint.configs.recommended,
  tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  hardRules,
);
