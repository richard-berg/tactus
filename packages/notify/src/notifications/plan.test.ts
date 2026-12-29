import { FixedClock, timeContext } from '@tactus/clock';
import { schema, uuidv7 } from '@tactus/db';
import { NOTIFICATION_CATEGORIES } from '@tactus/domain';
import { dbTest } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_POSITIONS,
  ORG_A_SEASON_STARTS,
  ORG_B,
  ORG_B_POSITIONS,
  seedTaxonomy,
  SYNTHETIC_NOW,
  withNow,
} from '@tactus/test-db/fixtures';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { expect, test } from 'vitest';
import {
  channelsFor,
  inertTokenMinter,
  liveMailReadiness,
  noTokenMinter,
  senderIdentity,
} from './plan.ts';

const cfg = {
  mailDomain: 'testbed.example.org',
  appOrigin: 'https://app.example.org',
};
const clock = new FixedClock(SYNTHETIC_NOW);
test('Phase 0 has email only, no production tokens and all three R8 gates closed', () => {
  const args = {
    orgId: ORG_A,
    orgPersonId: uuidv7(clock),
    runId: uuidv7(clock),
  };
  for (const category of NOTIFICATION_CATEGORIES) {
    expect(channelsFor(args, category)).toEqual(['email']);
    expect(noTokenMinter.unsubscribe({ ...args, category })).toBeNull();
    expect(inertTokenMinter.unsubscribe({ ...args, category })).toBe(
      'replay-inert-token',
    );
  }
  expect(noTokenMinter.openPixel(args)).toBeNull();
  expect(inertTokenMinter.openPixel(args)).toBe('replay-inert-token');
  expect(liveMailReadiness()).toEqual({
    ready: false,
    missing: ['preferences', 'unsubscribe', 'open_tracking'],
  });
});

dbTest(
  'sender uses a structured name, the configured domain and only active holders on each side of a season boundary',
  async ({ freshDb }) => {
    const client = await freshDb.migrator();
    await seedTaxonomy(client);
    const db = drizzle({ client });
    await withNow(client, async () =>
      db
        .update(schema.org)
        .set({ name: 'Choir "A"\r\nBoard' })
        .where(eq(schema.org.id, ORG_A)),
    );
    await asTenant(client, ORG_A, async () => {
      const at = (replyToPositionId: string | null, instant = SYNTHETIC_NOW) =>
        senderIdentity(
          db,
          { orgId: ORG_A, ...timeContext(clock, { instant }) },
          cfg,
          { replyToPositionId },
        );
      expect(await at(null)).toEqual({
        from: {
          name: 'Choir "A" Board via Tactus',
          address: 'notify@org-a.testbed.example.org',
        },
        replyTo: [],
      });
      const start = ORG_A_SEASON_STARTS['2026-27'];
      expect(
        (
          await at(
            ORG_A_POSITIONS.sectionLeader,
            start.subtract({ microseconds: 1 }),
          )
        ).replyTo,
      ).toEqual([{ address: 'linked@example.test' }]);
      expect((await at(ORG_A_POSITIONS.sectionLeader, start)).replyTo).toEqual([
        { address: 'alto@example.test' },
      ]);
      expect((await at(ORG_A_POSITIONS.president)).replyTo).toEqual([]);
      expect((await at(ORG_B_POSITIONS.president)).replyTo).toEqual([]);
      await expect(
        senderIdentity(db, { orgId: ORG_B, ...timeContext(clock, null) }, cfg, {
          replyToPositionId: null,
        }),
      ).rejects.toThrow('Notification tenant mismatch');
      const positionId = uuidv7(clock);
      await db
        .insert(schema.position)
        .values({ id: positionId, orgId: ORG_A, name: 'Synthetic board' });
      for (const prefix of ['g', 'e', 'd', 'b', 'a', 'F', 'A', 'c']) {
        const orgPersonId = uuidv7(clock);
        await db
          .insert(schema.orgPerson)
          .values({
            orgId: ORG_A,
            id: orgPersonId,
            givenName: 'Holder',
            email: prefix + '@Example.org',
            sharedFields: [],
            overriddenFields: [],
          });
        await db
          .insert(schema.positionHolder)
          .values({
            orgId: ORG_A,
            id: uuidv7(clock),
            orgPersonId,
            positionId,
            validDuring: { from: SYNTHETIC_NOW, to: null },
          });
      }
      expect((await at(positionId)).replyTo).toEqual(
        ['a', 'b', 'c', 'd', 'e'].map((prefix) => ({
          address: prefix + '@example.org',
        })),
      );
    });
  },
);
