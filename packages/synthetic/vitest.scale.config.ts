import { defineConfig, mergeConfig } from 'vitest/config';
import root, { testDbOptions } from '../../vitest.config.ts';

export default mergeConfig(
  root,
  defineConfig({
    test: {
      ...testDbOptions,
      passWithNoTests: false,
      include: ['src/**/*.scale.test.ts'],
    },
  }),
);
