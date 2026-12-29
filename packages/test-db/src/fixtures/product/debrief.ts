// Invariant 10. Give every synthetic person each private field, including
// singers with no mark or RSVP at the selected event. Keep those gaps intact
// by putting the extra marks and responses at a separate rehearsal.
import { FixedClock, Temporal } from '@tactus/clock';
import { schema, uuidv7 } from '@tactus/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client, PoolClient } from 'pg';
import { asTenant, SYNTHETIC_NOW } from '../index.ts';
import { ORG_A } from '../synthetic-rows.ts';
import { ORG_A_ATTENDANCE_VALUES, seedLeave } from './attendance.ts';
import { ORG_A_AUDITION_STAGES, seedAuditions } from './auditions.ts';
import {
  seedPolicyScenarios,
  POLICY_ENSEMBLE,
  POLICY_PEOPLE as people,
} from './policy.ts';
import { ORG_A_EVENTS } from './schedule.ts';
import {
  ORG_A_ENSEMBLES,
  ORG_A_SEASONS,
  ORG_A_SECTIONS,
  SYNTHETIC_SECTIONS,
} from './structure.ts';

export async function seedDebriefCanaries(
  client: Client | PoolClient,
  [rsvp, mark, reason, audition]: readonly [string, string, string, string],
) {
  await seedPolicyScenarios(client);
  await seedDebriefSections(client);
  await seedLeave(client);
  await seedAuditions(client);
  await asTenant(client, ORG_A, async () => {
    const eventId = ORG_A_EVENTS.winter.rehearsal4;
    await client.query(
      `insert into rsvp (org_id,id,org_person_id,event_id,value,source,recorded_at)
 select org_id,id,id,$2,'yes','self','2026-10-30T12:00:00Z' from org_person where org_id=$1 on conflict do nothing`,
      [ORG_A, eventId],
    );
    await client.query(
      `insert into attendance (org_id,id,org_person_id,event_id,attendance_value_def_id,source,recorded_at)
 select org_id,id,id,$2,$3,'admin','2026-10-30T12:00:00Z' from org_person where org_id=$1 on conflict do nothing`,
      [ORG_A, eventId, ORG_A_ATTENDANCE_VALUES.present],
    );
    await client.query(
      `insert into leave (org_id,id,org_person_id,starts_on,ends_on,status)
 select org_id,id,id,'2027-03-01','2027-03-02','requested' from org_person where org_id=$1 on conflict do nothing`,
      [ORG_A],
    );
    await client.query(
      `insert into audition (org_id,id,org_person_id,ensemble_id,season_id,audition_stage_def_id)
 select org_id,id,id,$2,$3,$4 from org_person where org_id=$1 on conflict do nothing`,
      [
        ORG_A,
        ORG_A_ENSEMBLES.chorus,
        ORG_A_SEASONS['2026-27'],
        ORG_A_AUDITION_STAGES.accepted,
      ],
    );
    await client.query('update rsvp set note=$1 where org_id=$2', [
      rsvp,
      ORG_A,
    ]);
    await client.query(
      'update attendance set attendance_note=$1 where org_id=$2',
      [mark, ORG_A],
    );
    await client.query('update leave set leave_reason=$1 where org_id=$2', [
      reason,
      ORG_A,
    ]);
    await client.query(
      'update audition set audition_notes=$1 where org_id=$2',
      [audition, ORG_A],
    );
  });
}

// Copy the standard four-parent tree into the policy scenarios' isolated ensemble.
export async function seedDebriefSections(client: Client | PoolClient) {
  const orgId = ORG_A;
  const clock = new FixedClock(SYNTHETIC_NOW);
  const id = () => uuidv7(clock);
  await asTenant(client, orgId, async () => {
    const db = drizzle({ client });
    const ensembleId = POLICY_ENSEMBLE;
    const copy = (sectionId: string) =>
      sectionId.replace(/0000000006/, '00000000e6');
    await db.insert(schema.section).values(
      SYNTHETIC_SECTIONS.filter(
        (s) => s.ensembleId === ORG_A_ENSEMBLES.chorus && !s.retiredAt,
      ).map((s) => ({
        ...s,
        ensembleId,
        id: copy(s.id),
        parentSectionId: s.parentSectionId ? copy(s.parentSectionId) : null,
      })),
    );
    const { soprano, s1, t1 } = ORG_A_SECTIONS;
    for (const [orgPersonId, sectionId] of [
      [people.soprano1, s1],
      [people.soprano2, s1],
      [people.soprano3, t1],
      [people.soprano5, soprano],
    ] as const) {
      await db.insert(schema.sectionAssignment).values({
        orgId,
        id: id(),
        orgPersonId,
        ensembleId,
        sectionId: copy(sectionId),
        validDuring: {
          from: Temporal.Instant.from('2026-10-01T00:00:00Z'),
          to: null,
        },
      });
    }
  });
}
