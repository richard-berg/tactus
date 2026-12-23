// @ts-check
import eslint from '@eslint/js';
import tactus from '@tactus/eslint-plugin';
import formatjs from 'eslint-plugin-formatjs';
import reactHooks from 'eslint-plugin-react-hooks';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

// Exceptions to the hard rules (AGENTS.md). Each path here needs the operator's review.
/** Adapters that convert between Date and Temporal at a library boundary (ADR-025). */
const DATE_ADAPTERS = /** @type {string[]} */ ([]);
/**
 * Network SDKs for operator-configured infrastructure endpoints, which don't need the guarded HTTP
 * client (ADR-021, S4). Exact module specifiers; a task that adds such an SDK appends it here.
 */
const INFRASTRUCTURE_MODULES = /** @type {string[]} */ ([]);

const TESTING_ENTRY_POINT =
  'Only tests may import @tactus/http-guard/testing: it lets requests reach loopback addresses. See packages/http-guard/README.md.';

// Flat config replaces a rule's options instead of merging them: a block that sets
// `no-restricted-syntax` for some files must list every ban that applies to them.
const TESTING_IMPORT_BAN = {
  selector: 'ImportExpression[source.value="@tactus/http-guard/testing"]',
  message: TESTING_ENTRY_POINT,
};
// React escapes what it renders; this is a way around that (ADR-021).
const RAW_HTML_BAN = {
  selector:
    "JSXAttribute[name.name='dangerouslySetInnerHTML'], Property[key.name='dangerouslySetInnerHTML']",
  message: 'dangerouslySetInnerHTML is banned in apps/web (ADR-021).',
};

export const ignores = [
  '**/dist/',
  '**/coverage/',
  // The driver's subagents build in worktrees here (.claude/agents/builder.md).
  '.claude/worktrees/',
  '.pnpm-store/',
];

/** Also run by eslint.hard-rules.config.js, which ignores inline disable comments. */
export const hardRules = defineConfig(
  {
    plugins: { tactus },
    rules: {
      // Runtime output goes through @tactus/observability's redacting logger (ADR-017, invariant 10).
      'no-console': 'error',
      'tactus/no-date': 'error',
      'tactus/no-disable': 'error',
      'tactus/no-dynamic-error-message': 'error',
      'tactus/no-raw-http': [
        'error',
        { infrastructureModules: INFRASTRUCTURE_MODULES },
      ],
      'tactus/no-raw-sql': 'error',
      'tactus/no-system-clock': 'error',
      // The guarded client's test switches must not reach runtime code (ADR-021).
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@tactus/http-guard/testing',
              message: TESTING_ENTRY_POINT,
            },
          ],
          patterns: [
            // A relative path into the package would get around the line above.
            { regex: 'http-guard/(src|dist)/', message: TESTING_ENTRY_POINT },
          ],
        },
      ],
      'no-restricted-syntax': ['error', TESTING_IMPORT_BAN],
    },
  },
  {
    files: ['**/*.test.ts', '**/src/fixtures/**'],
    rules: { 'no-restricted-imports': 'off', 'no-restricted-syntax': 'off' },
  },
  {
    files: ['packages/clock/**'],
    rules: { 'tactus/no-system-clock': 'off' },
  },
  {
    // SSRF is a server-side risk; browser and native code only call our own API. transport.ts is
    // the guarded client's connection to undici.
    files: [
      'packages/http-guard/src/transport.ts',
      'packages/api-client/**',
      'apps/web/**',
      'apps/mobile/**',
    ],
    rules: { 'tactus/no-raw-http': 'off' },
  },
  {
    // Dev-time CLIs and lint tooling; they never handle member data.
    files: ['scripts/**', 'tooling/**'],
    rules: { 'no-console': 'off' },
  },
  {
    // Literal error messages (#104) bind runtime code. Tests, fixtures, and the test-only entry points
    // build messages from test values on purpose, and dev-time tooling never handles member data.
    files: [
      'scripts/**',
      'tooling/**',
      'packages/test-db/**',
      '**/*.test.ts',
      '**/src/testing.ts',
      '**/src/fixtures/**',
    ],
    rules: { 'tactus/no-dynamic-error-message': 'off' },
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
  {
    // The web SPA. eslint-plugin-jsx-a11y is left out: it doesn't support ESLint 10 yet.
    files: ['apps/web/**/*.{ts,tsx}'],
    plugins: {
      formatjs,
      // Without `configs`, whose published type doesn't match ESLint's plugin type.
      'react-hooks': { meta: reactHooks.meta, rules: reactHooks.rules },
    },
    rules: {
      ...reactHooks.configs.flat.recommended.rules,
      // Every message has an explicit dotted ID; the hash pattern is required but never matches them.
      'formatjs/enforce-id': [
        'error',
        {
          idInterpolationPattern: '[sha512:contenthash:base64:6]',
          idWhitelist: ['^[a-z0-9]+(\\.[a-z0-9-]+)+$'],
        },
      ],
      'formatjs/enforce-description': 'error',
      'formatjs/enforce-placeholders': 'error',
      'formatjs/no-literal-string-in-jsx': 'error',
      // The dangerouslySetInnerHTML half of this ban is after hardRules, below.
      'no-restricted-properties': [
        'error',
        {
          property: 'innerHTML',
          message: 'innerHTML is banned in apps/web (ADR-021).',
        },
      ],
    },
  },
  {
    // Tests render fixed sample text.
    files: ['apps/web/**/*.test.{ts,tsx}'],
    rules: {
      'formatjs/enforce-description': 'off',
      'formatjs/enforce-placeholders': 'off',
      'formatjs/no-literal-string-in-jsx': 'off',
    },
  },
  hardRules,
  // After hardRules, so these options are the ones that count in apps/web.
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': ['error', RAW_HTML_BAN, TESTING_IMPORT_BAN],
    },
  },
  {
    // As in hardRules, tests and fixtures may import the testing entry point.
    files: ['apps/web/**/*.test.ts', 'apps/web/**/src/fixtures/**'],
    rules: { 'no-restricted-syntax': ['error', RAW_HTML_BAN] },
  },
);
