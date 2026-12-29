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

    // Load the config and the audience's typed project before the tests' 5-second timeouts.
    beforeAll(async () => {
      await offRules('packages/domain/src/index.ts');
      await eslint.lintText('', { filePath: 'packages/audience/src/index.ts' });
      await eslint.lintText('', {
        filePath: 'packages/http-guard/src/client.ts',
      });
    }, 60_000);

    test.each([
      ['packages/domain/src/index.ts', []],
      ['apps/api/src/index.ts', []],
      ['apps/api/src/proxy.ts', []],
      ['apps/edge/src/proxy.ts', ['tactus/no-raw-http']],
      ['apps/edge/src/sentry-tunnel.ts', ['tactus/no-raw-http']],
      ['apps/edge/src/nested/sentry-tunnel.ts', []],
      ['apps/edge/src/sentry-tunnel.js', []],
      ['apps/edge/test/sentry-tunnel.test.ts', []],
      ['apps/edge/src/index.ts', []],
      ['apps/edge/src/proxy.test.ts', []],
      ['apps/edge/src/nested/proxy.ts', []],
      ['apps/edge/src/proxy.js', []],
      ['apps/edge/test/proxy.test.ts', []],
      ['scripts/check-action-pins.ts', ['no-console']],
      ['tooling/eslint-plugin-tactus/src/index.ts', ['no-console']],
      ['packages/observability/src/index.ts', []],
      ['packages/clock/src/index.ts', ['tactus/no-system-clock']],
      ['packages/http-guard/src/index.ts', []],
      ['packages/http-guard/src/client.ts', []],
      ['packages/http-guard/src/transport.ts', ['tactus/no-raw-http']],
      ['packages/api-client/src/index.ts', ['tactus/no-raw-http']],
      ['apps/web/src/index.ts', ['tactus/no-raw-http']],
      ['apps/mobile/src/index.ts', ['tactus/no-raw-http']],
      ['packages/audience/src/index.ts', []],
    ])('%s: hard rules off = %j', async (file, off) => {
      expect(await offRules(file)).toEqual(off);
    });

    test.each([
      ['fetch(u);', 'apps/edge/src/proxy.ts', false],
      ['fetch(u);', 'apps/edge/src/sentry-tunnel.ts', false],
      ['fetch(u);', 'apps/edge/test/sentry-tunnel.test.ts', true],
      ['fetch(u);', 'apps/edge/src/index.ts', true],
      ['fetch(u);', 'apps/edge/test/proxy.test.ts', true],
      ['fetch(u);', 'packages/http-guard/src/client.ts', true],
      [
        "import { Agent } from 'undici';",
        'packages/http-guard/src/client.ts',
        true,
      ],
      [
        "import { Agent } from 'undici';",
        'packages/http-guard/src/transport.ts',
        false,
      ],
    ])('%s in %s is reported: %s', async (code, filePath, reported) => {
      const results = await new ESLint({
        cwd: root,
        overrideConfigFile: 'eslint.hard-rules.config.js',
      }).lintText(code, { filePath });
      expect(
        results.flatMap((result) =>
          result.messages.map((message) => message.ruleId),
        ),
      ).toEqual(reported ? ['tactus/no-raw-http'] : []);
    });

    test('audience compiler cannot splice raw SQL', async () => {
      const results = await eslint.lintText(
        "import { sql } from 'drizzle-orm'; export const unsafe = sql.raw('select 1');",
        { filePath: 'packages/audience/src/index.ts' },
      );
      expect(
        results.flatMap((result) =>
          result.messages.map((message) => message.ruleId),
        ),
      ).toContain('tactus/no-raw-sql');
    });
  },
);
