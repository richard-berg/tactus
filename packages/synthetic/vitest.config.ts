import { configDefaults, defineConfig, mergeConfig } from 'vitest/config';
import root, { testDbOptions } from '../../vitest.config.ts';

export default mergeConfig(
  root,
  defineConfig({
    // Seeding reference-size orgs takes minutes: `test:scale` runs those, nightly in CI.
    test: {
      ...testDbOptions,
      exclude: [...configDefaults.exclude, '**/*.scale.test.ts'],
    },
  }),
);
