import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/** Global setup for packages with database tests (packages/test-db/README.md). */
export const testDbSetup = fileURLToPath(
  new URL('packages/test-db/src/global-setup.ts', import.meta.url),
);

/**
 * Test options for packages with database tests. Each test seeds a fresh database cloned from the
 * template, which can take several seconds when every package's tests run in parallel, so the
 * timeouts are well above Vitest's 5-second default while still catching a hung lock.
 */
export const testDbOptions = {
  globalSetup: [testDbSetup],
  testTimeout: 30_000,
  hookTimeout: 30_000,
};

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
