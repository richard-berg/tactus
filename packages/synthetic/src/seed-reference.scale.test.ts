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
});
