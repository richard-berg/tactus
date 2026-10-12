// @ts-check
// Second lint pass, run with --no-inline-config so no comment can turn off the hard rules.
// Syntactic only: no type information, so it's fast enough to run over the whole repo.
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';
import { hardRules, ignores } from './eslint.config.js';

export default defineConfig(
  globalIgnores(ignores),
  {
    files: ['**/*.{ts,tsx,mts,cts}'],
    languageOptions: { parser: tseslint.parser },
  },
  hardRules,
);
