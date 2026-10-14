import { defineConfig, mergeConfig } from 'vitest/config';
import root, { testDbSetup } from '../../vitest.config.ts';

export default mergeConfig(
  root,
  defineConfig({ test: { globalSetup: [testDbSetup] } }),
);
