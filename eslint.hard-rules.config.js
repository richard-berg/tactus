// @ts-check
// Second lint pass, run with --no-inline-config so no comment can turn off the hard rules.
// The cause check needs TypeScript's control-flow narrowing in this pass too (#165).
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';
import { hardRules, ignores } from './eslint.config.js';

export default defineConfig(
  globalIgnores(ignores),
  {
    files: ['**/*.{js,mjs,cjs,ts,tsx,mts,cts}'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        projectService: true,
        // Caching a single-run Program per tsconfig exhausts the heap on this whole-tree
        // pass. Let the project service share parsed files across packages.
        disallowAutomaticSingleRunInference: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  hardRules,
);
