import { ESLint } from 'eslint';
import { resolve } from 'node:path';
import { beforeAll, expect, test } from 'vitest';

// The root `lint:hard-rules` pass: `eslint --no-inline-config --config eslint.hard-rules.config.js`.
const eslint = new ESLint({
  cwd: resolve(import.meta.dirname, '../../..'),
  overrideConfigFile: 'eslint.hard-rules.config.js',
  allowInlineConfig: false,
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
  expect(await ruleIds('fetch(u);', 'packages/http-guard/src/x.ts')).toEqual(
    [],
  );
  expect(await ruleIds('sql.raw(s);', 'packages/audience/src/x.ts')).toEqual([
    'tactus/no-raw-sql',
  ]);
  expect(await ruleIds('console.log(x);', 'scripts/x.ts')).toEqual([]);
  expect(await ruleIds('console.log(x);', 'tooling/x/src/x.ts')).toEqual([]);
});
