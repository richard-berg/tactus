import { defineConfig } from 'vitest/config';

// Packages run Vitest with this config from their own directory (`--config ../../vitest.config.ts`).
export default defineConfig({
  resolve: {
    conditions: ['@tactus/source'],
  },
  ssr: {
    resolve: {
      conditions: ['@tactus/source'],
    },
  },
  test: {
    passWithNoTests: true,
  },
});
