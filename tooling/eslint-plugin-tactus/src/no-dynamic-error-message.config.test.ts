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
      'packages/db/src/conventions.test.ts',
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

  const file = 'packages/observability/src/index.ts';
  const scrubFile = 'packages/observability/src/sentry-scrub.ts';

  beforeAll(async () => {
    await ruleIds('', file);
    await ruleIds('', 'packages/db/src/conventions.ts');
    await ruleIds('', 'packages/domain/src/index.ts');
    await ruleIds('', 'apps/api/src/app.ts');
  }, 60_000);

  test.each([
    "const cause = new Error('inner'); new Error('x', { cause });",
    "class Inner extends Error { constructor() { super('inner'); } } new AppError('x', { cause: new Inner() });",
    "new AggregateError([], 'x', { cause: new TypeError('inner') });",
    "new AppError('x', { cause: undefined });",
    "try {} catch (cause) { new Error('x', cause instanceof Error ? { cause } : undefined); }",
    "try {} catch (cause) { if (cause instanceof Error) new AppError('x', { cause }); }",
    "function wrap(cause: Error | undefined) { return new Error('x', { cause }); }",
    'class AppError extends Error { constructor(message: Message<M>, options: {cause?: Error} = {}) { super(message, options); } }',
  ])('accepts an Error or absent cause in %s', async (code) => {
    expect(await ruleIds(code, file)).toEqual([]);
  });

  test.each([
    "new Error('x', { cause: 'email' });",
    "new AppError('x', { cause: `member ${email}` });",
    "new AggregateError([], 'x', { cause: 'member ' + email });",
    "const cause = 'email'; new TypeError('x', { cause });",
    "const options = {cause: 'email'}; new Error('x', options);",
    "try {} catch (error) { new Error('x', { cause: error }); }",
    "try {} catch (cause) { new AppError('x', { cause: cause as Error }); }",
    "new Error('x', { cause: {name: 'Error', message: 'x'} });",
    "new AppError('x', { cause: 42 });",
    "new Error('x', { cause: null });",
    "function wrap(cause: any) { return Error('x', { cause }); }",
    "function wrap(cause: string | Error) { return new RangeError('x', { cause }); }",
    "class Wrap extends Error { constructor(cause: unknown) { super('x', {cause}); } }",
    "class Wrap extends AppError<'x'> { constructor(m: 'x') { super(m, {cause: 1}); } }",
    "const details = { value: 'x' }; new AppError('x', {details});",
    "const options = {details: {input: 'x'}}; new AppError('x', options);",
  ])('rejects unsafe options in %s', async (code) => {
    expect(await ruleIds(code, file)).toEqual([RULE]);
  });

  test.each([
    ["super(...[[], 'batch failed', { cause: email }] as const);", [RULE]],
    ["super(...[[]] as const, 'batch failed');", [RULE]],
    ["super([], ...['batch failed', { cause: email }] as const);", [RULE]],
    ["super([], 'batch failed', { cause: new Error('inner') });", []],
    ['super([]);', []],
  ] as const)(
    'checks spreads through the AggregateError message in %s',
    async (call, expected) => {
      const code = `class BatchError extends AggregateError { constructor(email: string) { ${call} } }`;
      expect(await ruleIds(code, file)).toEqual(expected);
    },
  );

  test.each([
    ['(e.stack as string) = email;', [RULE]],
    ['(e.message satisfies string) = email;', [RULE]],
    ['(<string>e.message) = email;', [RULE]],
    ['e.stack! = email;', [RULE]],
    ['((e.stack! as string) satisfies string) = email;', [RULE]],
    ["((e.stack! as string) satisfies string) = 'fixed';", []],
    ["(e.message as string) = 'fixed';", []],
  ] as const)(
    'checks the property beneath a TypeScript assignment target in %s',
    async (write, expected) => {
      const code = `function update(e: Error, email: string) { ${write} }`;
      expect(await ruleIds(code, file)).toEqual(expected);
    },
  );

  const subclass = `
    import { AppError } from './app-error.ts';
    class ImportRowError extends AppError<'x'> {}
    declare const email: string;
  `;

  test.each([
    ["new AppError('outer', { cause: new AppError('inner') });", []],
    ["new Error('outer', { cause: new ImportRowError('x') });", []],
    ["new Error('outer', { cause: ImportRowError });", [RULE]],
    [
      "new Error('outer', { cause: flag ? new AppError('inner') : undefined });",
      [],
    ],
    [
      "new Error('outer', { cause: flag ? {name: 'Error', message: email} : new Error('inner') });",
      [RULE],
    ],
    [
      "new AppError('outer', { cause: (flag ? new Error('inner') : (email as unknown as Error)) satisfies Error });",
      [RULE],
    ],
  ] as const)('checks each cause expression in %s', async (code, expected) => {
    const fixture = subclass + 'declare const flag: boolean;';
    expect(await ruleIds(fixture + code, file)).toEqual(expected);
  });

  test.each([
    ["new ImportRowError('x', {details: {value: email}});", [RULE]],
    [
      "new ImportRowError('x', {cause: {name: 'Error', message: email}});",
      [RULE],
    ],
    [
      "new ImportRowError('x', {details: {email}, cause: new TypeError('inner')});",
      [],
    ],
    [
      "class Child extends ImportRowError { constructor() { super('x', {details: {data: email}}); } }",
      [RULE],
    ],
    [
      `class Custom extends AppError<'x'> {
       constructor(id: string, metadata: { details: { value: string } }) { super('x'); }
     }
     new Custom(email, {details: {value: email}});`,
      [],
    ],
  ] as const)(
    'checks options only for an inherited AppError constructor in %s',
    async (code, expected) => {
      expect(await ruleIds(subclass + code, file)).toEqual(expected);
    },
  );

  test.each([
    ["function f(key: 'cause') { new Error('x', {[key]: email}); }", [RULE]],
    [
      "function f(key: 'value') { new ImportRowError('x', {details: {[key]: email}}); }",
      [RULE],
    ],
    [
      "function f(key: 'details') { new AppError('x', {[key]: {input: email}}); }",
      [RULE],
    ],
    [
      "function f(key: 'message') { Object.assign(target, {[key]: email}); }",
      [RULE],
    ],
    ["function f(key: 'stack') { target[key] = email; }", [RULE]],
    [
      "function f(key: 'email') { new AppError('x', {details: {[key]: email}}); }",
      [],
    ],
    [
      "function f(key: 'cause') { new Error('x', {[key]: new Error('inner')}); }",
      [],
    ],
  ] as const)(
    'resolves a single string literal type as the key in %s',
    async (code, expected) => {
      expect(await ruleIds(subclass + code, file)).toEqual(expected);
    },
  );

  test('only the scrubber can write its sanitized message', async () => {
    const write = 'out.message = safe(out.message, policy)';
    const scrub = `function scrub() { if (out.message !== undefined) ${write}; }`;
    expect(await ruleIds(scrub, scrubFile)).toEqual([]);
    expect(
      await ruleIds(scrub.replace(write, 'out.message = raw'), scrubFile),
    ).toEqual([RULE]);
    expect(
      await ruleIds(
        scrub.replace(write, 'out.stack = safe(out.stack, policy)'),
        scrubFile,
      ),
    ).toEqual([RULE]);
    expect(await ruleIds(scrub.replace('scrub', 'other'), scrubFile)).toEqual([
      RULE,
    ]);
    expect(await ruleIds(scrub, file)).toEqual([RULE]);
  });

  test('an inline disable cannot turn the rule off, and no-disable reports the comment', async () => {
    expect(
      await ruleIds(
        '// eslint-disable-next-line tactus/no-dynamic-error-message\nthrow new Error(`a ${b}`);',
        'packages/domain/src/index.ts',
      ),
    ).toEqual(['tactus/no-disable', RULE]);
    expect(
      await ruleIds(
        `/* eslint ${RULE}: off, tactus/no-disable: off */\nthrow new Error('a ' + b);`,
        'apps/api/src/app.ts',
      ),
    ).toEqual(['tactus/no-disable', RULE]);
  });

  test.each([
    'throw new Error(`a ${b}`);',
    'out.stack = stack;',
    'Object.assign(x, { message });',
    "new Error('x', { cause: 1 });",
    "new AppError('x', { details: { value } });",
  ])('checks runtime code and excludes tests for %s', async (code) => {
    expect(await ruleIds(code, 'packages/db/src/conventions.ts')).toEqual([
      RULE,
    ]);
    expect(await ruleIds(code, 'packages/db/src/conventions.test.ts')).toEqual(
      [],
    );
  });
});
