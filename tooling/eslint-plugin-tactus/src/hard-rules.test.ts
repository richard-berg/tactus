import { ESLint } from 'eslint';
import { resolve } from 'node:path';
import { beforeAll, expect, test } from 'vitest';

// The root `lint:hard-rules` pass: `eslint --no-inline-config --config eslint.hard-rules.config.js`.
const eslint = new ESLint({
  cwd: resolve(import.meta.dirname, '../../..'),
  overrideConfigFile: 'eslint.hard-rules.config.js',
  allowInlineConfig: false,
  // These virtual snippets exercise syntax and file scopes. Type-aware hard-rule
  // tests lint against real project paths in no-dynamic-error-message.config.test.ts.
  overrideConfig: {
    files: ['**/x.*', 'apps/api/src/testing.ts'],
    languageOptions: { parserOptions: { projectService: false } },
  },
});

async function ruleIds(
  code: string,
  filePath = 'packages/domain/src/x.ts',
): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  return (result?.messages ?? []).map((m) => m.ruleId ?? m.message).sort();
}

// Loading the config and typed parser once takes seconds on a busy CI runner. Do it here, not
// inside the first test's 5-second timeout.
beforeAll(async () => {
  await ruleIds('');
  await ruleIds('', 'packages/http-guard/src/index.ts');
  await ruleIds('', 'apps/api/src/instrument.ts');
}, 60_000);

test.each([
  [
    'fetch(u); // eslint-disable-line',
    ['tactus/no-disable', 'tactus/no-raw-http'],
  ],
  [
    'fetch(u); // eslint-disable-line -- because',
    ['tactus/no-disable', 'tactus/no-raw-http'],
  ],
  [
    '/* eslint-disable */\nnew Date(0);',
    ['tactus/no-date', 'tactus/no-disable'],
  ],
  [
    '/* eslint-disable tactus/no-disable, tactus/no-raw-sql */\nsql.raw(s);',
    ['tactus/no-disable', 'tactus/no-raw-sql'],
  ],
  [
    '/* eslint tactus/no-system-clock: off, tactus/no-disable: off */\nTemporal.Now.instant();',
    ['tactus/no-disable', 'tactus/no-system-clock'],
  ],
  ['console.log(x); // eslint-disable-line no-console', ['no-console']],
  ['/* eslint no-console: off */\nconsole.error(x);', ['no-console']],
])(
  'inline comments cannot turn off the hard rules: %j',
  async (code, expected) => {
    expect(await ruleIds(code)).toEqual(expected);
  },
);

test('directives for other rules are ignored without warnings', async () => {
  const code =
    '// eslint-disable-next-line @typescript-eslint/no-explicit-any\nlet x: any;';
  expect(await ruleIds(code)).toEqual([]);
});

test('path exceptions still apply', async () => {
  expect(
    await ruleIds('Temporal.Now.instant();', 'packages/clock/src/x.ts'),
  ).toEqual([]);
  expect(
    await ruleIds('fetch(u);', 'packages/http-guard/src/transport.ts'),
  ).toEqual([]);
  expect(await ruleIds('fetch(u);', 'packages/http-guard/src/x.ts')).toEqual([
    'tactus/no-raw-http',
  ]);
  expect(await ruleIds('sql.raw(s);', 'packages/audience/src/x.ts')).toEqual([
    'tactus/no-raw-sql',
  ]);
  expect(await ruleIds('console.log(x);', 'scripts/x.ts')).toEqual([]);
  expect(await ruleIds('console.log(x);', 'tooling/x/src/x.ts')).toEqual([]);
});

const TESTING =
  "import { createTestGuardedClient } from '@tactus/http-guard/testing';";

test.each([
  [TESTING, 'apps/api/src/x.ts', ['no-restricted-imports']],
  [TESTING, 'apps/api/src/testing.ts', ['no-restricted-imports']],
  [TESTING, 'packages/http-guard/src/index.ts', ['no-restricted-imports']],
  [TESTING, 'apps/api/src/x.test.ts', []],
  [TESTING, 'apps/api/src/fixtures/app.ts', []],
  [
    "export * from '@tactus/http-guard/testing';",
    'apps/api/src/x.ts',
    ['no-restricted-imports'],
  ],
  [
    "await import('@tactus/http-guard/testing');",
    'apps/api/src/x.ts',
    ['no-restricted-syntax'],
  ],
  [
    'await import(`@tactus/http-guard/testing`);',
    'apps/api/src/x.ts',
    ['no-restricted-syntax'],
  ],
  [
    "await import('../../../packages/http-guard/src/testing.ts');",
    'apps/api/src/x.ts',
    ['no-restricted-syntax'],
  ],
  ["await import('@tactus/http-guard');", 'apps/api/src/x.ts', []],
  [
    "import x from '../../../packages/http-guard/src/testing.ts';",
    'apps/api/src/x.ts',
    ['no-restricted-imports'],
  ],
  [
    "export * from './testing.ts';",
    'packages/http-guard/src/index.ts',
    ['no-restricted-imports'],
  ],
  [
    "export * from '../src/testing.ts';",
    'packages/http-guard/src/index.ts',
    ['no-restricted-imports'],
  ],
  [
    "await import('./testing.ts');",
    'packages/http-guard/src/index.ts',
    ['no-restricted-syntax'],
  ],
  ["await import('./client.ts');", 'packages/http-guard/src/index.ts', []],
  ["export * from './testing.ts';", 'packages/http-guard/src/x.test.ts', []],
  ["await import('./testing.ts');", 'packages/http-guard/src/x.test.ts', []],
  [
    "import { createGuardedClient } from '@tactus/http-guard';",
    'apps/api/src/x.ts',
    [],
  ],
  [
    `// eslint-disable-next-line no-restricted-imports\n${TESTING}`,
    'apps/api/src/x.ts',
    ['no-restricted-imports'],
  ],
])('the testing entry point: %j in %s', async (code, filePath, expected) => {
  expect(await ruleIds(code, filePath)).toEqual(expected);
});

test.each([
  ['<div dangerouslySetInnerHTML={x} />;', 'no-restricted-syntax'],
  ["const a = { 'dangerouslySetInnerHTML': x };", 'no-restricted-syntax'],
  ['const a = { [`dangerouslySetInnerHTML`]: x };', 'no-restricted-syntax'],
  ['props.dangerouslySetInnerHTML = x;', 'no-restricted-properties'],
  ['window.document.write(x);', 'no-restricted-syntax'],
  ['window.document.writeln(x);', 'no-restricted-syntax'],
  ['frame.srcdoc = x;', 'no-restricted-properties'],
  ["parser.parseFromString(x, 'text/html');", 'no-restricted-properties'],
  ['<iframe srcDoc={x} />;', 'no-restricted-syntax'],
  ['<iframe sandbox={y} srcDoc={x} />;', 'no-restricted-syntax'],
  ['<iframe sandbox="allow-scripts" srcDoc={x} />;', 'no-restricted-syntax'],
  ['<iframe sandbox="Allow-Scripts" srcDoc={x} />;', 'no-restricted-syntax'],
  ['<iframe sandbox="\nallow-scripts" srcDoc={x} />;', 'no-restricted-syntax'],
  ['<iframe sandbox="" srcDoc={x} {...p} />;', 'no-restricted-syntax'],
  ["createElement('iframe', { srcDoc: x });", 'no-restricted-syntax'],
  ["window.document['write'](x);", 'no-restricted-syntax'],
  ['el.innerHTML = x;', 'no-restricted-properties'],
  ['el.outerHTML = x;', 'no-restricted-properties'],
  ["el.insertAdjacentHTML('beforeend', x);", 'no-restricted-properties'],
  ['document.write(x);', 'no-restricted-properties'],
])(
  'no inline comment lets raw HTML into the web app: %s',
  async (code, rule) => {
    const disabled = `// eslint-disable-next-line ${rule} -- because\n${code}`;
    expect(await ruleIds(disabled, 'apps/web/src/x.tsx')).toEqual([rule]);
  },
);

test('a sandboxed srcDoc without scripts is allowed', async () => {
  for (const sandbox of ['', 'allow-popups']) {
    const code = `<iframe sandbox="${sandbox}" srcDoc={x} />;`;
    expect(await ruleIds(code, 'apps/web/src/x.tsx')).toEqual([]);
  }
});

test.each(['x.js', 'x.mts', 'x.test.ts', 'x.test.tsx'])(
  'the raw HTML ban covers apps/web/src/%s',
  async (file) => {
    expect(await ruleIds('el.innerHTML = x;', `apps/web/src/${file}`)).toEqual([
      'no-restricted-properties',
    ]);
  },
);

test.each([
  ['nodemailer', 'packages/mail/src/x.ts', []],
  ['nodemailer/lib/smtp-connection', 'packages/mail/src/x.ts', true],
  ['nodemailer', 'apps/api/src/x.ts', true],
  ['aws4fetch', 'packages/commands/src/x.ts', true],
  ['@sentry/node', 'packages/observability/src/x.ts', []],
  ['@sentry/node', 'apps/api/src/instrument.ts', []],
  ['@sentry/node', 'packages/mail/src/x.ts', true],
  ['@sentry/node', 'apps/api/src/x.ts', true],
])('only its own files may import %s: %s', async (sdk, file, banned) => {
  expect(await ruleIds(`import * as sdk from '${sdk}';`, file)).toEqual(
    banned === true ? ['tactus/no-raw-http'] : [],
  );
});

test('no inline comment lets an unlisted infrastructure SDK through', async () => {
  expect(
    await ruleIds(
      "// eslint-disable-next-line tactus/no-raw-http\nimport * as Sentry from '@sentry/browser';",
    ),
  ).toEqual(['tactus/no-disable', 'tactus/no-raw-http']);
});

const MONDAY = "import { mondayConnector } from '@tactus/import-monday';";
test.each([
  [MONDAY, 'apps/api/src/jobs/imports.ts', []],
  [TESTING, 'apps/api/src/jobs/imports.ts', ['no-restricted-imports']],
  [MONDAY, 'apps/api/src/main.ts', ['no-restricted-imports']],
  [MONDAY, 'apps/api/src/routes/import.test.ts', ['no-restricted-imports']],
  [MONDAY, 'packages/import/src/jobs/index.ts', ['no-restricted-imports']],
  [
    "export * from '@tactus/import-monday';",
    'packages/domain/src/index.ts',
    ['no-restricted-imports'],
  ],
  [
    "import x from '../../import-monday/src/index.ts';",
    'packages/http-guard/src/x.ts',
    ['no-restricted-imports'],
  ],
  [
    "await import('@tactus/import-monday');",
    'apps/web/src/x.tsx',
    ['no-restricted-syntax'],
  ],
  [
    'await import(`@tactus/import-monday`);',
    'apps/web/src/x.test.ts',
    ['no-restricted-syntax'],
  ],
  [
    "require('@tactus/import-monday');",
    'apps/api/src/main.ts',
    ['no-restricted-syntax'],
  ],
])('Monday worker boundary: %j in %s', async (code, filePath, expected) => {
  expect(await ruleIds(code, filePath)).toEqual(expected);
});
