import { dbTest } from '@tactus/test-db';
import { expect } from 'vitest';
import {
  generateOrg,
  seedSyntheticOrgs,
  validateSyntheticOrg,
} from './index.ts';
import { expectMatches } from './testing/matches.ts';

for (const shape of ['professional', 'children'] as const) {
  dbTest(
    'seeds the ' + shape + ' profile through commands',
    { timeout: 720_000 },
    async ({ freshDb }) => {
      const plan = generateOrg({ shape, seed: 'engagement' });
      const [org] = await seedSyntheticOrgs(freshDb.appPool(), [plan]);
      if (!org) throw new Error('Missing seeded profile');
      expectMatches(plan, org);
      expect(validateSyntheticOrg(org)).toEqual([]);
    },
  );
}
