// @ts-check
import eslint from '@eslint/js';
import tactus from '@tactus/eslint-plugin';
import formatjs from 'eslint-plugin-formatjs';
import reactHooks from 'eslint-plugin-react-hooks';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

// Exceptions to the hard rules (AGENTS.md). Review the scope and effect of each exception (ADR-020).
/** Adapters that convert between Date and Temporal at a library boundary (ADR-025). */
const DATE_ADAPTERS = /** @type {string[]} */ ([]);
/**
 * Network SDKs for operator-configured infrastructure endpoints, which don't need the guarded HTTP
 * client (ADR-021, S4), and the only files that may import each. Exact module specifiers; a task
 * that adds such an SDK appends it here. No file may be in two entries: the later one would win.
 */
const INFRASTRUCTURE_MODULES = [
  {
    // SES request signing, and SMTP and MIME (#66). SES itself is called through the guarded client.
    files: ['packages/mail/src/**'],
    modules: ['aws4fetch', 'nodemailer', 'nodemailer/lib/mail-composer'],
  },
  {
    // The Sentry SDK and its transport to the operator's DSN (#50).
    files: [
      'packages/observability/src/**',
      'apps/api/src/instrument.ts',
      'apps/api/src/main.ts',
    ],
    modules: ['@sentry/node'],
  },
  {
    // #150 limits both S3 clients to the adapter for operator-configured R2 and Garage.
    files: ['packages/object-store/src/s3.ts'],
    modules: ['@aws-sdk/client-s3', '@aws-sdk/lib-storage'],
  },
];

const TESTING_ENTRY_POINT =
  'Only tests may import @tactus/http-guard/testing: it lets requests reach loopback addresses. See packages/http-guard/README.md.';

// Flat config replaces a rule's options instead of merging them: a block that sets
// `no-restricted-syntax` for some files must list every ban that applies to them.
const MONDAY_IMPORT =
  'Only the worker import composition root may load the disposable Monday connector (ADR-024).';
const MONDAY_PATTERN = {
  regex: '(^|/)import-monday(/|$)',
  message: MONDAY_IMPORT,
};
const MONDAY_IMPORT_BAN = {
  selector: [
    'ImportExpression[source.value=/import-monday/]',
    'ImportExpression > TemplateLiteral > TemplateElement[value.raw=/import-monday/]',
    "CallExpression[callee.name='require'] > Literal[value=/import-monday/]",
  ].join(', '),
  message: MONDAY_IMPORT,
};

const TESTING_IMPORT_BAN = {
  // The import() forms, by name or by path, quoted or as a template. (`.` is a slash: esquery's
  // regexes can't hold one.)
  selector: [
    'ImportExpression[source.value=/http-guard.(testing$|src.|dist.)/]',
    'ImportExpression > TemplateLiteral > TemplateElement[value.raw=/http-guard.(testing$|src.|dist.)/]',
  ].join(', '),
  message: TESTING_ENTRY_POINT,
};
const TESTING_PATHS = [
  { name: '@tactus/http-guard/testing', message: TESTING_ENTRY_POINT },
];
// A relative path into the package would get around the line above.
const TESTING_PATTERN = {
  regex: 'http-guard/(src|dist)/',
  message: TESTING_ENTRY_POINT,
};
// The same inside the package, where the path has no `http-guard` in it.
const OWN_TESTING_PATTERN = {
  regex: '^\\.{1,2}/(.*/)?testing\\.',
  message: TESTING_ENTRY_POINT,
};
const OWN_TESTING_IMPORT_BAN = {
  selector: 'ImportExpression[source.value=/^\\.{1,2}.(.*.)?testing\\./]',
  message: TESTING_ENTRY_POINT,
};
// React escapes what it renders; these are the ways around that (ADR-021).
const RAW_HTML_BAN = {
  selector: [
    "JSXAttribute[name.name='dangerouslySetInnerHTML']",
    "Property[key.name='dangerouslySetInnerHTML']",
    "Property[key.value='dangerouslySetInnerHTML']",
    "Property > TemplateLiteral.key > TemplateElement[value.raw='dangerouslySetInnerHTML']",
  ].join(', '),
  message: 'dangerouslySetInnerHTML is banned in apps/web (ADR-021).',
};
// `window.document.write()`: no-restricted-properties sees only a plain `document`.
const DOCUMENT_WRITE_BAN = {
  selector:
    "MemberExpression[object.property.name='document']:matches([property.name=/^write(ln)?$/], [property.value=/^write(ln)?$/])",
  message: 'Raw HTML is banned in apps/web (ADR-021).',
};
// An iframe's srcDoc runs as our origin unless it's sandboxed (#138 shows a preview in one).
const SRCDOC_BAN = {
  selector: [
    // Sandbox tokens ignore case, and may be on separate lines.
    "JSXOpeningElement:not(:has(> JSXAttribute[name.name='sandbox'][value.value=/^(?![^]*allow-(scripts|same-origin))/i])) > JSXAttribute[name.name='srcDoc']",
    // A spread could replace the sandbox.
    "JSXOpeningElement:has(> JSXSpreadAttribute) > JSXAttribute[name.name='srcDoc']",
    // As a prop object, for a spread or createElement().
    "Property[key.name='srcDoc']",
    "Property[key.value='srcDoc']",
  ].join(', '),
  message:
    'srcDoc must be a JSX attribute, beside a literal sandbox without allow-scripts or allow-same-origin, and no spread (ADR-021).',
};
const RAW_HTML_BANS = [RAW_HTML_BAN, DOCUMENT_WRITE_BAN, SRCDOC_BAN];
const RAW_HTML_PROPERTIES = [
  { property: 'dangerouslySetInnerHTML' },
  { property: 'innerHTML' },
  { property: 'outerHTML' },
  { property: 'insertAdjacentHTML' },
  { property: 'setHTMLUnsafe' },
  { property: 'parseHTMLUnsafe' },
  { property: 'createContextualFragment' },
  { property: 'parseFromString' },
  { property: 'srcdoc' },
  { object: 'document', property: 'write' },
  { object: 'document', property: 'writeln' },
].map((sink) => ({
  ...sink,
  message: 'Raw HTML is banned in apps/web (ADR-021).',
}));

export const ignores = ['**/dist/', '**/coverage/', '.pnpm-store/'];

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
      'tactus/no-raw-http': 'error',
      'tactus/no-raw-sql': 'error',
      'tactus/no-system-clock': 'error',
      // The guarded client's test switches must not reach runtime code (ADR-021).
      'no-restricted-imports': [
        'error',
        { paths: TESTING_PATHS, patterns: [TESTING_PATTERN, MONDAY_PATTERN] },
      ],
      'no-restricted-syntax': ['error', TESTING_IMPORT_BAN, MONDAY_IMPORT_BAN],
    },
  },
  {
    files: ['apps/api/src/jobs/imports.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: TESTING_PATHS, patterns: [TESTING_PATTERN] },
      ],
    },
  },
  INFRASTRUCTURE_MODULES.map(({ files, modules }) => ({
    files,
    rules: {
      'tactus/no-raw-http': ['error', { infrastructureModules: modules }],
    },
  })),
  {
    // Inside the package, the production modules can't use or re-export the switches either.
    files: ['packages/http-guard/src/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: TESTING_PATHS,
          patterns: [TESTING_PATTERN, OWN_TESTING_PATTERN, MONDAY_PATTERN],
        },
      ],
      'no-restricted-syntax': [
        'error',
        TESTING_IMPORT_BAN,
        OWN_TESTING_IMPORT_BAN,
        MONDAY_IMPORT_BAN,
      ],
    },
  },
  {
    files: ['**/*.test.ts', '**/src/fixtures/**'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [MONDAY_PATTERN] }],
      'no-restricted-syntax': ['error', MONDAY_IMPORT_BAN],
    },
  },
  {
    // Every file ESLint reads there, .js and .mts too: Vite would bundle them.
    files: ['apps/web/**'],
    rules: {
      'no-restricted-properties': ['error', ...RAW_HTML_PROPERTIES],
      'no-restricted-syntax': [
        'error',
        ...RAW_HTML_BANS,
        TESTING_IMPORT_BAN,
        MONDAY_IMPORT_BAN,
      ],
    },
  },
  {
    // As above, tests and fixtures may import the testing entry point. None may inject raw HTML.
    files: ['apps/web/**/*.test.ts', 'apps/web/**/src/fixtures/**'],
    rules: {
      'no-restricted-syntax': ['error', ...RAW_HTML_BANS, MONDAY_IMPORT_BAN],
    },
  },
  {
    files: ['packages/clock/**'],
    rules: { 'tactus/no-system-clock': 'off' },
  },
  {
    // S4, #148 and #147. Only the operator's HTTPS API and ingest endpoints, no redirects.
    files: ['apps/edge/src/proxy.ts', 'apps/edge/src/sentry-tunnel.ts'],
    rules: { 'tactus/no-raw-http': 'off' },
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
  // Last, so nothing above can loosen one.
  hardRules,
);
