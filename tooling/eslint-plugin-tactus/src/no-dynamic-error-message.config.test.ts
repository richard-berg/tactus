// Target: tooling/eslint-plugin-tactus/src/no-dynamic-error-message.config.test.ts
// #104: tactus/no-dynamic-error-message is a hard rule for runtime code in both lint passes, off only
// for tests, fixtures, the test-only entry points, packages/test-db, scripts, and tooling.
import { ESLint } from 'eslint';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, test } from 'vitest';

const root = resolve(import.meta.dirname, '../../..');
const RULE = 'tactus/no-dynamic-error-message';

describe.each(['eslint.config.js', 'eslint.hard-rules.config.js'])(
  '%s',
  (configFile) => {
    const eslint = new ESLint({ cwd: root, overrideConfigFile: configFile });

    async function severity(file: string): Promise<number | undefined> {
      const config = (await eslint.calculateConfigForFile(file)) as {
        rules: Record<string, [number, ...unknown[]]>;
      };
      return config.rules[RULE]?.[0];
    }

    // Load the config before the tests' 5-second timeouts.
    beforeAll(async () => {
      await severity('packages/domain/src/index.ts');
    }, 60_000);

    test.each([
      'apps/api/src/app.ts',
      'apps/api/src/server.ts',
      'packages/db/src/conventions.ts',
      'packages/db/src/temporal.ts',
      'packages/domain/src/events/payload.ts',
      'packages/commands/src/errors.ts',
      'packages/observability/src/logger.ts',
      'packages/observability/src/app-error.ts',
      'packages/audience/src/types.ts',
    ])('on for %s', async (file) => {
      expect(await severity(file)).toBe(2);
    });

    test.each([
      'scripts/x.ts',
      'tooling/x.ts',
      'tooling/eslint-plugin-tactus/src/rules/x.ts',
      'packages/db/src/x.test.ts',
      'apps/api/src/x.test.ts',
      'packages/test-db/src/x.ts',
      'packages/test-db/src/fixtures/product/attendance.ts',
      'packages/observability/src/testing.ts',
      'apps/api/src/fixtures/app.ts',
    ])('off for %s', async (file) => {
      expect(await severity(file)).toBe(0);
    });
  },
);

describe('the hard-rules pass', () => {
  const eslint = new ESLint({
    cwd: root,
    overrideConfigFile: 'eslint.hard-rules.config.js',
    allowInlineConfig: false,
  });

  async function ruleIds(code: string, filePath: string): Promise<string[]> {
    const [result] = await eslint.lintText(code, { filePath });
    return (result?.messages ?? []).map((m) => m.ruleId ?? m.message).sort();
  }

  beforeAll(async () => {
    await ruleIds('', 'packages/domain/src/x.ts');
  }, 60_000);

  test('an inline disable cannot turn the rule off, and no-disable reports the comment', async () => {
    expect(
      await ruleIds(
        '// eslint-disable-next-line tactus/no-dynamic-error-message\nthrow new Error(`a ${b}`);',
        'packages/domain/src/x.ts',
      ),
    ).toEqual(['tactus/no-disable', RULE]);
    expect(
      await ruleIds(
        `/* eslint ${RULE}: off, tactus/no-disable: off */\nthrow new Error('a ' + b);`,
        'apps/api/src/x.ts',
      ),
    ).toEqual(['tactus/no-disable', RULE]);
  });

  test('a runtime file is checked; a test file is not', async () => {
    const code = 'throw new Error(`a ${b}`);';
    expect(await ruleIds(code, 'packages/db/src/x.ts')).toEqual([RULE]);
    expect(await ruleIds(code, 'packages/db/src/x.test.ts')).toEqual([]);
  });
});
