import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/** Global setup for packages with database tests (packages/test-db/README.md). */
export const testDbSetup = fileURLToPath(
  new URL('packages/test-db/src/global-setup.ts', import.meta.url),
);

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
  // Vitest loads global setup files in this environment.
  environments: {
    __vitest__: { resolve: { conditions: ['@tactus/source'] } },
  },
  test: {
    passWithNoTests: true,
  },
});
