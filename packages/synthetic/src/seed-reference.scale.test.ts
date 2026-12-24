import { dbTest } from '@tactus/test-db';
import { describe, expect } from 'vitest';
import {
  generateOrg,
  PRESETS,
  seedSyntheticOrgs,
  validateSyntheticOrg,
} from './index.ts';
import { expectMatches } from './testing/matches.ts';

describe('seeding', () => {
  // The ceiling includes the test database's own setup.
  dbTest(
    'seeds reference in under 180 s',
    { timeout: 180_000 },
    async ({ freshDb }) => {
      const plan = generateOrg({
        seed: 'reference-0',
        shape: PRESETS.reference,
      });
      const [org] = await seedSyntheticOrgs(freshDb.appPool(), [plan]);
      if (!org) throw new Error('one org');
      expectMatches(plan, org);
      expect(validateSyntheticOrg(org)).toEqual([]);
    },
  );

  dbTest(
    'seeds four more reference seeds',
    { timeout: 720_000 },
    async ({ freshDb }) => {
      const plans = [1, 2, 3, 4].map((n) =>
        generateOrg({ seed: `reference-${String(n)}`, shape: 'reference' }),
      );
      // Each org is its own transaction, and mostly waits on round trips, so seed them side by side.
      const pool = freshDb.appPool();
      const orgs = await Promise.all(
        plans.map((plan) => seedSyntheticOrgs(pool, [plan])),
      );
      expect(orgs.flat()).toHaveLength(plans.length);
      for (const org of orgs.flat())
        expect(validateSyntheticOrg(org)).toEqual([]);
    },
  );
});
