import { Temporal } from '@tactus/clock';
import { schema } from '@tactus/db';
import { RSVP_VALUES } from '@tactus/domain';
import { canary } from '@tactus/observability/testing';
import { asTenant, ORG_A, ORG_B } from '@tactus/test-db/fixtures';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client } from 'pg';
import {
  EVAL_NOW,
  mid,
  peopleIds,
  seedMembership,
  T1,
  T2,
} from './membership.ts';

export const noteCanaries = [
  canary('audition-notes'),
  canary('attendance-note'),
  canary('rsvp-note'),
] as const;
const instant = (s: string) => Temporal.Instant.from(s);
export async function seedParticipation(client: Client): Promise<void> {
  await seedMembership(client);
  for (const orgId of [ORG_A, ORG_B])
    await asTenant(client, orgId, async () => {
      const db = drizzle({ client });
      const pid = (i: number) => {
        const person = peopleIds(orgId)[i];
        if (!person) throw new Error('Missing fixture person');
        return person;
      };
      const id = (n: number) => mid(orgId, n);
      await db.insert(schema.season).values(
        [2025, 2026, 2027].map((year, i) => ({
          orgId,
          id: id(450 + i),
          name: String(year),
          startsOn: Temporal.PlainDate.from(`${String(year)}-09-01`),
          endsOn: Temporal.PlainDate.from(`${String(year + 1)}-08-31`),
        })),
      );
      await db.insert(schema.eventType).values([
        {
          orgId,
          id: id(700),
          name: 'Rehearsal',
          color: '#000000',
          tracksAttendance: true,
          defaultWeight: '1.00',
          defaultInvitationMode: 'rsvp',
        },
        {
          orgId,
          id: id(701),
          name: 'Social',
          color: '#000000',
          tracksAttendance: false,
          defaultWeight: '1.00',
          defaultInvitationMode: 'calendar_only',
        },
      ]);
      await db.insert(schema.production).values([
        {
          orgId,
          id: id(500),
          ensembleId: id(1),
          seasonId: id(451),
          name: 'Current',
          state: 'confirmed',
          invitationModeOverride: 'calendar_only',
        },
        {
          orgId,
          id: id(501),
          ensembleId: id(1),
          seasonId: id(451),
          name: 'Next gig',
          state: 'polling',
        },
        {
          orgId,
          id: id(502),
          ensembleId: id(1),
          seasonId: id(451),
          name: 'Cancelled',
          state: 'cancelled',
        },
        {
          orgId,
          id: id(503),
          ensembleId: id(1),
          seasonId: id(452),
          name: 'Next season',
          state: 'proposed',
        },
        {
          orgId,
          id: id(504),
          ensembleId: id(1),
          seasonId: id(451),
          name: 'Previous',
          state: 'completed',
        },
        {
          orgId,
          id: id(505),
          ensembleId: id(1),
          seasonId: id(451),
          name: 'No events',
          state: 'confirmed',
        },
      ]);
      const eventRows: (typeof schema.event.$inferInsert)[] = [
        [800, 500, '2026-11-01T20:00:00Z', 'scheduled', 700, 'rsvp'],
        [801, 500, EVAL_NOW.toString(), 'scheduled', 700, 'rsvp'],
        [802, 500, '2026-11-20T20:00:00Z', 'tentative', 700, 'rsvp'],
        [803, 500, '2026-12-30T20:00:00Z', 'cancelled', 700, 'rsvp'],
        [804, 500, '2026-11-21T20:00:00Z', 'scheduled', 701, null],
        [805, 500, '2026-11-19T20:00:00Z', 'scheduled', 700, 'rsvp'],
        [810, 501, '2026-11-28T20:00:00Z', 'tentative', 700, null],
        [811, 501, '2026-11-29T20:00:00Z', 'tentative', 700, null],
        [820, 502, '2026-11-23T20:00:00Z', 'scheduled', 700, null],
        [830, 503, '2027-09-10T20:00:00Z', 'scheduled', 700, null],
        [840, 504, '2026-10-01T20:00:00Z', 'scheduled', 700, null],
      ].map(([n, prod, start, status, type, override]) => ({
        orgId,
        id: id(Number(n)),
        productionId: id(Number(prod)),
        eventTypeId: id(Number(type)),
        title: 'Synthetic event',
        startsAt: instant(String(start)),
        endsAt: instant(String(start)).add({ hours: 2 }),
        timeZone: 'America/New_York',
        status: String(status),
        invitationModeOverride: override === null ? null : String(override),
      }));
      await db.insert(schema.event).values(eventRows);
      await db.insert(schema.rosterStateDef).values(
        [
          [600, 'Yes', 'on_roster'],
          [601, 'Partial', 'on_roster'],
          [602, 'Maybe', 'candidate'],
          [603, 'No', 'off_roster'],
        ].map(([n, name, category], i) => ({
          orgId,
          id: id(Number(n)),
          name: String(name),
          category: String(category),
          color: '#000000',
          sortOrder: i,
        })),
      );
      let counter = 1000;
      const entry = (
        person: number,
        production: number,
        state: number,
        from = T1,
        to: Temporal.Instant | null = null,
      ) => ({
        orgId,
        id: id(counter++),
        orgPersonId: pid(person),
        productionId: id(production),
        rosterStateDefId: id(state),
        validDuring: { from, to },
      });
      await db
        .insert(schema.rosterEntry)
        .values([
          ...[0, 9].map((p) => entry(p, 500, 600)),
          entry(6, 500, 601),
          entry(7, 500, 602, T1, T2),
          entry(7, 500, 600, T2),
          ...[2, 3, 8, 9].map((p) => entry(p, 501, 600)),
          ...[1, 5, 6].map((p) => entry(p, 501, 602)),
          entry(10, 504, 600),
        ]);
      await db.insert(schema.attendanceValueDef).values(
        [
          [610, 'Present', 'present', '1.000', false],
          [611, 'Late', 'partial', '0.500', true],
          [612, 'Partial', 'partial', '0.500', false],
          [613, 'Absent', 'absent', '0.000', false],
          [614, 'Excused', 'excused', null, false],
          [615, 'Leave', 'excused', null, false],
        ].map(([n, name, category, credit, flag], i) => ({
          orgId,
          id: id(Number(n)),
          name: String(name),
          category: String(category),
          credit: credit === null ? null : String(credit),
          flagInDebrief: Boolean(flag),
          color: '#000000',
          sortOrder: i,
        })),
      );
      const rsvps: (typeof schema.rsvp.$inferInsert)[] = [];
      const rsvp = (
        person: number,
        event: number,
        value: string,
        late = false,
        source = 'self',
      ) =>
        rsvps.push({
          orgId,
          id: id(counter++),
          orgPersonId: pid(person),
          eventId: id(event),
          value,
          source,
          recordedAt: late ? EVAL_NOW.add({ hours: 24 }) : T1,
          note: noteCanaries[2],
        });
      for (const event of [800, 801, 802, 805]) {
        rsvp(0, event, 'yes');
        rsvp(2, event, 'no');
        rsvp(9, event, event === 805 ? 'no' : 'yes');
        if (event !== 805) rsvp(8, event, 'yes');
      }
      rsvp(1, 802, 'yes');
      rsvp(3, 802, 'yes', true);
      rsvp(4, 802, 'yes', true, 'import');
      rsvp(5, 800, 'maybe');
      rsvp(6, 800, 'partial');
      rsvp(7, 800, 'virtual');
      rsvp(0, 803, 'yes');
      rsvp(11, 804, 'yes');
      await db.insert(schema.rsvp).values(rsvps);
      await db.insert(schema.leave).values({
        orgId,
        id: id(900),
        orgPersonId: pid(2),
        startsOn: Temporal.PlainDate.from('2026-11-01'),
        endsOn: Temporal.PlainDate.from('2026-12-31'),
        status: 'approved',
        approvedAt: T1,
        approverOrgPersonId: pid(0),
      });
      await db.insert(schema.attendance).values([
        {
          orgId,
          id: id(counter++),
          orgPersonId: pid(0),
          eventId: id(800),
          attendanceValueDefId: id(610),
          source: 'import',
          recordedAt: instant('2026-11-01T22:00:00Z'),
          attendanceNote: noteCanaries[1],
        },
        {
          orgId,
          id: id(counter++),
          orgPersonId: pid(1),
          eventId: id(800),
          attendanceValueDefId: id(611),
          source: 'admin',
          recordedAt: T1,
        },
        {
          orgId,
          id: id(counter++),
          orgPersonId: pid(2),
          eventId: id(800),
          attendanceValueDefId: id(615),
          source: 'leave',
          leaveId: id(900),
          recordedAt: T1,
        },
        {
          orgId,
          id: id(counter++),
          orgPersonId: pid(3),
          eventId: id(800),
          attendanceValueDefId: id(613),
          source: 'admin',
          recordedAt: EVAL_NOW.add({ hours: 24 }),
        },
      ]);
      await db.insert(schema.auditionStageDef).values([
        {
          orgId,
          id: id(620),
          name: 'Accepted',
          category: 'accepted',
          sortOrder: 1,
        },
        {
          orgId,
          id: id(621),
          name: 'Scheduled',
          category: 'scheduled',
          sortOrder: 2,
        },
      ]);
      await db.insert(schema.audition).values([
        ...[3, 4, 5].map((person) => ({
          orgId,
          id: id(counter++),
          orgPersonId: pid(person),
          ensembleId: id(1),
          seasonId: id(451),
          auditionStageDefId: id(620),
          auditionNotes: noteCanaries[0],
        })),
        {
          orgId,
          id: id(counter++),
          orgPersonId: pid(8),
          ensembleId: id(1),
          seasonId: id(452),
          auditionStageDefId: id(620),
        },
        {
          orgId,
          id: id(counter++),
          orgPersonId: pid(3),
          ensembleId: id(1),
          seasonId: id(450),
          auditionStageDefId: id(621),
        },
      ]);
      await db.insert(schema.personGroup).values([
        {
          orgId,
          id: id(640),
          name: 'Visible yes',
          kind: 'expression',
          expression: {
            version: 1,
            root: {
              kind: 'rsvp',
              target: { event: id(802) },
              values: [RSVP_VALUES[0]],
            },
          },
        },
        {
          orgId,
          id: id(641),
          name: 'Roster now',
          kind: 'expression',
          expression: {
            version: 1,
            root: {
              kind: 'roster',
              production: { kind: 'current' },
              state: { category: 'on_roster' },
            },
          },
        },
      ]);
    });
}
