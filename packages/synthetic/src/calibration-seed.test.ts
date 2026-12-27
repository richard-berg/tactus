import { dbTest } from '@tactus/test-db';
import { ORG_A } from '@tactus/test-db/fixtures';
import { expect } from 'vitest';
import { generateOrg, measureShape, seedSyntheticOrgs } from './index.ts';
import { at } from './testing/helpers.ts';

dbTest(
  'approved leave counts as blank in both the plan and the seeded org',
  async ({ freshDb }) => {
    const plan = generateOrg({ orgId: ORG_A, seed: 'a' });
    const seeded = at(await seedSyntheticOrgs(freshDb.appPool(), [plan]));
    expect(seeded.rows.attendance.some((mark) => mark.source === 'leave')).toBe(
      true,
    );
    expect(measureShape([seeded], { seasons: 1 })).toEqual(
      measureShape([plan], { seasons: 1 }),
    );
  },
);
