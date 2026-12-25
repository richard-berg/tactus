import { schema } from '@tactus/db';
import { dbTest } from '@tactus/test-db';
import { asTenant } from '@tactus/test-db/fixtures';
import { countDistinct, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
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

  // One lock per audition exhausts the test cluster's shared lock table at this size.
  // Leave optional accounts unlinked to keep the work focused on audition moves.
  dbTest(
    'commits a large audition seed with every planned stage',
    { timeout: 720_000 },
    async ({ freshDb }) => {
      const plan = generateOrg({
        seed: 'large-auditions',
        shape: {
          ...PRESETS.tiny,
          activeMembers: 100,
          linkedRate: 0,
          returnRate: 0,
          auditions: { ...PRESETS.tiny.auditions, acceptRate: 0.01 },
        },
      });
      expect(plan.rows.audition).toHaveLength(19_900);
      const [org] = await seedSyntheticOrgs(freshDb.appPool(), [plan]);
      if (!org) throw new Error('one org');
      expectMatches(plan, org);

      // The whole org commits together, including moves for every audition.
      const client = await freshDb.app();
      const events = schema.domainEvent;
      const counts = await asTenant(client, org.orgId, () =>
        drizzle({ client })
          .select({
            transactions: countDistinct(events.xactId),
            moved: sql<number>`count(distinct ${events.payload}->>'auditionId')
              filter (where ${events.type} = 'audition.stage_changed')::int`,
          })
          .from(events)
          .where(eq(events.orgId, org.orgId)),
      );
      expect(counts).toEqual([
        { transactions: 1, moved: plan.rows.audition.length },
      ]);
    },
  );
});
