import {
  checkAuditCoverage,
  checkCommandLayer,
  checkRlsCoverage,
  checkSchema,
  schema,
  uuidv7,
} from '@tactus/db';
import { FixedClock } from '@tactus/clock';
import { CAPTURED_MAIL_ORIGINS, CAPTURED_MAIL_REASONS } from '@tactus/domain';
import { drizzle } from 'drizzle-orm/node-postgres';
import { expect } from 'vitest';
import {
  asTenant,
  ORG_A,
  ORG_B,
  seedOrgs,
  SYNTHETIC_NOW,
} from './fixtures/index.ts';
import { dbTest } from './index.ts';

dbTest(
  'evaluation tables have forced RLS, audit and domain CHECK lists',
  async ({ db }) => {
    expect(checkSchema(schema)).toEqual([]);
    expect(await checkAuditCoverage(db)).toEqual([]);
    expect(await checkRlsCoverage(db)).toEqual([]);
    expect(await checkCommandLayer(db)).toEqual([]);
    for (const [constraint, expected] of [
      ['captured_mail_origin_check', CAPTURED_MAIL_ORIGINS],
      ['captured_mail_reason_check', CAPTURED_MAIL_REASONS],
    ] as const) {
      const { rows } = await db.query<{ definition: string }>(
        'select pg_get_constraintdef(oid) as definition from pg_constraint where conname=$1',
        [constraint],
      );
      expect(
        Array.from(
          (rows[0]?.definition ?? '').matchAll(/'([^']+)'/g),
          (m) => m[1],
        ),
      ).toEqual(expected);
    }
  },
);

dbTest(
  'allowlist uniqueness is per org and invalid addresses, notes and captures fail CHECKs',
  async ({ freshDb }) => {
    await seedOrgs(await freshDb.migrator(), { live: [ORG_B] });
    const app = await freshDb.app();
    const db = drizzle({ client: app });
    const clock = new FixedClock(SYNTHETIC_NOW);
    const add = (orgId: string, address = 'op@test.example', note?: string) =>
      asTenant(app, orgId, async () =>
        db.insert(schema.mailAllowlistEntry).values({
          orgId,
          id: uuidv7(clock),
          address,
          note,
          createdAt: SYNTHETIC_NOW,
        }),
      );
    const check = { cause: { code: '23514' } };
    for (const address of [
      ' Op@Test.Example',
      'op@x@test',
      'op',
      'a'.repeat(254) + '@test.example',
    ])
      await expect(add(ORG_A, address)).rejects.toMatchObject(check);
    await expect(
      add(ORG_A, 'op@test.example', 'n'.repeat(201)),
    ).rejects.toMatchObject(check);
    await add(ORG_A);
    await expect(add(ORG_A)).rejects.toMatchObject({
      cause: { code: '23505' },
    });
    await add(ORG_B);
    for (const bad of [
      { reason: 'replay', asOf: null },
      { reason: 'not_allowlisted', asOf: SYNTHETIC_NOW },
      { intendedRecipients: [] as string[] },
    ] as const) {
      await expect(
        asTenant(app, ORG_A, async () =>
          db.insert(schema.capturedMail).values({
            orgId: ORG_A,
            id: uuidv7(clock),
            origin: 'report',
            reason: 'not_allowlisted',
            intendedRecipients: ['m@test.example'],
            fromHeader: 'op@test.example',
            replyTo: [],
            subject: 'Report',
            textBody: 'Report',
            headers: {},
            capturedAt: SYNTHETIC_NOW,
            ...bad,
          }),
        ),
      ).rejects.toMatchObject(check);
    }
  },
);
