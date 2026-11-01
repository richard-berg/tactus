import { ESLint } from 'eslint';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, test } from 'vitest';

const root = resolve(import.meta.dirname, '../../..');

const RULES = [
  'no-console',
  'tactus/no-date',
  'tactus/no-disable',
  'tactus/no-raw-http',
  'tactus/no-raw-sql',
  'tactus/no-system-clock',
];

describe.each(['eslint.config.js', 'eslint.hard-rules.config.js'])(
  '%s',
  (configFile) => {
    const eslint = new ESLint({ cwd: root, overrideConfigFile: configFile });

    /** The hard rules that the config turns off for a file. */
    async function offRules(file: string): Promise<string[]> {
      const config = (await eslint.calculateConfigForFile(file)) as {
        rules: Record<string, [number, ...unknown[]]>;
      };
      return RULES.filter((rule) => config.rules[rule]?.[0] !== 2);
    }

    // Loading the config takes seconds on a busy CI runner. Do it here, not inside the first
    // test's 5-second timeout.
    beforeAll(async () => {
      await offRules('packages/domain/src/index.ts');
    }, 60_000);

    test.each([
      ['packages/domain/src/index.ts', []],
      ['apps/api/src/index.ts', []],
      ['scripts/check-action-pins.ts', ['no-console']],
      ['tooling/eslint-plugin-tactus/src/index.ts', ['no-console']],
      ['packages/observability/src/index.ts', []],
      ['packages/clock/src/index.ts', ['tactus/no-system-clock']],
      ['packages/http-guard/src/index.ts', ['tactus/no-raw-http']],
      ['packages/api-client/src/index.ts', ['tactus/no-raw-http']],
      ['apps/web/src/index.ts', ['tactus/no-raw-http']],
      ['apps/mobile/src/index.ts', ['tactus/no-raw-http']],
      ['packages/audience/src/index.ts', ['tactus/no-raw-sql']],
    ])('%s: hard rules off = %j', async (file, off) => {
      expect(await offRules(file)).toEqual(off);
    });
  },
);
