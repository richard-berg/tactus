// More reference seeds, as scale coverage. Seeding is CPU-bound in Node, so each pair has a test file,
// and so a worker, of its own.
import { dbTest } from '@tactus/test-db';
import { expect } from 'vitest';
import {
  generateOrg,
  seedSyntheticOrgs,
  validateSyntheticOrg,
} from '../index.ts';

export function seedsReference(numbers: readonly number[]) {
  dbTest(
    `seeds reference seeds ${numbers.join(' and ')}`,
    { timeout: 720_000 },
    async ({ freshDb }) => {
      const plans = numbers.map((n) =>
        generateOrg({ seed: `reference-${String(n)}`, shape: 'reference' }),
      );
      // Each org is its own transaction, so seed them side by side.
      const pool = freshDb.appPool();
      const orgs = await Promise.all(
        plans.map((plan) => seedSyntheticOrgs(pool, [plan])),
      );
      expect(orgs.flat()).toHaveLength(plans.length);
      for (const org of orgs.flat())
        expect(validateSyntheticOrg(org)).toEqual([]);
    },
  );
}
