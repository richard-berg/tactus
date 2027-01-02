import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  getAttendancePolicy,
  MIGRATIONS_FOLDER,
  PolicyHistoryUnavailable,
  schema,
} from '@tactus/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import { expect } from 'vitest';
import { dbTest } from './index.ts';
import {
  asTenant,
  ORG_A,
  ORG_B,
  POLICY_ENSEMBLE,
  seedPolicyScenarios,
  SYNTHETIC_NOW,
  SYNTHETIC_ACTOR,
  SYNTHETIC_REQUEST_ID,
  withNow,
} from './fixtures/index.ts';

const ladder = '01920000-0000-7000-8000-000000007f01';
const step = '01920000-0000-7000-8000-000000007f02';
const event = '01920000-0000-7000-8000-000000007f03';

dbTest(
  'an upgrade preserves customized settings, exposes unavailable history and captures old-format writes',
  async ({ freshDb }) => {
    const migrator = await freshDb.migrator();
    await seedPolicyScenarios(migrator);
    // Replay only 0117's backfill over the pre-upgrade ladder shape.
    await asTenant(migrator, ORG_A, async () => {
      await migrator.query(
        `insert into escalation_ladder(org_id,id,ensemble_id,name,scope,at_risk_threshold)
      values ($1,$2,$3,'Synthetic custom policy','production',1.5)`,
        [ORG_A, ladder, POLICY_ENSEMBLE],
      );
      await migrator.query(
        `insert into escalation_step(org_id,id,ladder_id,position,threshold,name,guidance)
      values ($1,$2,$3,1,1.25,'Synthetic step','Custom guidance')`,
        [ORG_A, step, ladder],
      );
    });
    const migration = await readFile(
      join(MIGRATIONS_FOLDER, '0117_attendance_policy_history.sql'),
      'utf8',
    );
    const backfill = migration.split('--> statement-breakpoint').at(-1);
    if (!backfill) throw new Error('missing backfill');
    await withNow(migrator, async () => {
      await migrator.query(backfill);
      expect(
        (
          await migrator.query(
            "select current_setting('tactus.org_id') as tenant",
          )
        ).rows,
      ).toEqual([{ tenant: '' }]);
    });
    const client = await freshDb.app();
    const db = drizzle({ client });
    const read = () => getAttendancePolicy(db, POLICY_ENSEMBLE);
    await asTenant(client, ORG_A, async () => {
      await expect(
        getAttendancePolicy(db, POLICY_ENSEMBLE, {
          instant: SYNTHETIC_NOW.subtract({ microseconds: 1 }),
        }),
      ).rejects.toBeInstanceOf(PolicyHistoryUnavailable);
      expect(await read()).toMatchObject({
        id: ladder,
        name: 'Synthetic custom policy',
        atRiskThreshold: '1.5',
        steps: [{ threshold: '1.25', guidance: 'Custom guidance' }],
      });
      const versions = await db.select().from(schema.attendancePolicyVersion);
      expect(versions).toMatchObject([
        { revision: 1, baseline: true, id: ladder },
      ]);
    });
    const later = SYNTHETIC_NOW.add({ seconds: 1 });
    // The predecessor updates its own tables and emits the original event.
    await asTenant(
      client,
      ORG_A,
      async () => {
        await client.query(
          "update escalation_ladder set name='Old client edit' where org_id=$1 and id=$2",
          [ORG_A, ladder],
        );
        await client.query(
          `insert into domain_event
      (org_id,id,type,payload,source,command,seq,actor_kind,actor_id,request_id,xact_id,occurred_at)
      values ($1,$2,'attendance_policy.configured',$3,'admin','attendance_policy.configure',1,'person',$4,$5,pg_current_xact_id()::text::bigint,$6)`,
          [
            ORG_A,
            event,
            { ladderId: ladder, ensembleId: POLICY_ENSEMBLE, stepCount: 1 },
            SYNTHETIC_ACTOR,
            SYNTHETIC_REQUEST_ID,
            later.toString(),
          ],
        );
        expect((await read())?.name).toBe('Old client edit');
        expect(
          (
            await getAttendancePolicy(db, POLICY_ENSEMBLE, {
              instant: SYNTHETIC_NOW,
            })
          )?.name,
        ).toBe('Synthetic custom policy');
      },
      later,
    );
    await asTenant(client, ORG_B, async () => {
      expect(await read()).toBeNull();
      expect(await db.select().from(schema.attendancePolicyVersion)).toEqual(
        [],
      );
    });
    // Older evaluation wipes know about steps and ladders only.
    await asTenant(
      client,
      ORG_A,
      async () => {
        await client.query(
          'delete from escalation_step where org_id=$1 and ladder_id=$2',
          [ORG_A, ladder],
        );
        await client.query(
          'delete from escalation_ladder where org_id=$1 and id=$2',
          [ORG_A, ladder],
        );
        expect(await db.select().from(schema.attendancePolicyVersion)).toEqual(
          [],
        );
      },
      later,
    );
  },
);
