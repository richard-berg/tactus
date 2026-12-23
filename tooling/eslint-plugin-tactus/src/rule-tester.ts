import type { TSESLint } from '@typescript-eslint/utils';
import { RuleTester } from 'eslint';
import type { Linter, Rule } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, it } from 'vitest';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

type Valid = string | RuleTester.ValidTestCase;

/** Runs RuleTester with TypeScript parsing; cases default to a .ts filename. */
export function runRule(
  name: string,
  rule: TSESLint.RuleModule<string, readonly unknown[]>,
  tests: { valid: Valid[]; invalid: RuleTester.InvalidTestCase[] },
  config: Linter.Config = {},
): void {
  const tester = new RuleTester({
    ...config,
    languageOptions: { parser: tseslint.parser },
  });
  // typescript-eslint's rule types don't line up with ESLint's; they are the same at runtime.
  tester.run(name, rule as unknown as Rule.RuleModule, {
    valid: tests.valid.map((test) => ({
      filename: 'file.ts',
      ...(typeof test === 'string' ? { code: test } : test),
    })),
    invalid: tests.invalid.map((test) => ({ filename: 'file.ts', ...test })),
  });
}
