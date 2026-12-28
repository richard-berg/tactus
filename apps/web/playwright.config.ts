import { defineConfig, devices } from '@playwright/test';

const SIZES = [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
];
const SCHEMES = ['light', 'dark'] as const;

export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.e2e.ts',
  // Only this folder is cleared per run; api.log and the screenshots sit beside it.
  outputDir: 'test-results/artifacts',
  globalSetup: './e2e/stack.ts',
  forbidOnly: process.env['CI'] !== undefined,
  // Each sign-in rotates the one seeded account's code across all projects.
  workers: 1,
  reporter: 'list',
  use: { trace: 'retain-on-failure' },
  // Chromium only in Phase 0 (W2).
  projects: SIZES.flatMap((viewport) =>
    SCHEMES.map((colorScheme) => ({
      name: `${String(viewport.width)}-${colorScheme}`,
      use: { ...devices['Desktop Chrome'], viewport, colorScheme },
    })),
  ),
});
