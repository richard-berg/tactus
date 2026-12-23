// The `attendanceScore` dataset (#119), on top of `seedMembership()`, in both orgs. Org A rounds
// absence points with `floor`, org B with `none`; otherwise the two are the same.
import { Temporal } from '@tactus/clock';
import { schema } from '@tactus/db';
import { asTenant, ORG_A, ORG_B } from '@tactus/test-db/fixtures';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client } from 'pg';
import { EVAL_NOW, mid, peopleIds, seedMembership } from './membership.ts';

const instant = (s: string) => Temporal.Instant.from(s);

/** `current` holds every counted case; `other` is in the same season. */
export const PRODUCTIONS = { current: 500, other: 501 } as const;
export const MARKED_LATE = instant('2026-11-20T12:00:00Z');

export async function seedScores(client: Client): Promise<void> {
  await seedMembership(client);
  for (const orgId of [ORG_A, ORG_B])
    await asTenant(client, orgId, async () => {
      const db = drizzle({ client });
      const id = (n: number) => mid(orgId, n);
      const pid = (i: number) => {
        const person = peopleIds(orgId)[i];
        if (!person) throw new Error('Missing fixture person');
        return person;
      };
      let counter = 1000;
      const next = () => id(counter++);
      await db
        .update(schema.orgSettings)
        .set({ absenceRounding: orgId === ORG_A ? 'floor' : 'none' })
        .where(eq(schema.orgSettings.orgId, orgId));
      await db.insert(schema.season).values({
        orgId,
        id: id(450),
        name: '2026',
        startsOn: Temporal.PlainDate.from('2026-09-01'),
        endsOn: Temporal.PlainDate.from('2027-08-31'),
      });
      await db.insert(schema.eventType).values(
        (
          [
            [700, 'Rehearsal', true, '1.00'],
            [701, 'Retreat', true, '2.00'],
            [702, 'Social', true, '1.00'],
          ] as const
        ).map(([n, name, tracksAttendance, defaultWeight]) => ({
          orgId,
          id: id(n),
          name,
          color: '#000000',
          tracksAttendance,
          defaultWeight,
          defaultInvitationMode: 'rsvp',
        })),
      );
      await db.insert(schema.production).values(
        Object.values(PRODUCTIONS).map((n) => ({
          orgId,
          id: id(n),
          ensembleId: id(1),
          seasonId: id(450),
          name: `Production ${String(n)}`,
          state: 'confirmed',
        })),
      );
      const hourAgo = EVAL_NOW.subtract({ hours: 1 }).toString();
      await db.insert(schema.event).values(
        (
          [
            [800, 500, 700, '2026-10-01T23:00:00Z', 'scheduled'],
            [801, 500, 700, '2026-10-02T23:00:00Z', 'scheduled'],
            [802, 500, 700, '2026-10-03T23:00:00Z', 'scheduled'],
            [803, 500, 700, '2026-10-04T23:00:00Z', 'scheduled'],
            [804, 500, 701, '2026-10-05T23:00:00Z', 'scheduled'],
            [805, 500, 701, '2026-10-06T23:00:00Z', 'scheduled'],
            [806, 500, 702, '2026-10-07T23:00:00Z', 'scheduled'],
            [807, 500, 700, '2026-10-08T23:00:00Z', 'scheduled'],
            [808, 500, 700, '2026-12-01T23:00:00Z', 'scheduled'],
            // In progress at `EVAL_NOW`.
            [809, 500, 700, hourAgo, 'scheduled'],
            [820, 501, 700, '2026-10-09T23:00:00Z', 'scheduled'],
            [830, null, 700, '2026-10-10T23:00:00Z', 'scheduled'],
          ] as const
        ).map(([n, production, type, start, status]) => ({
          orgId,
          id: id(n),
          productionId: production === null ? null : id(production),
          eventTypeId: id(type),
          title: 'Synthetic event',
          startsAt: instant(start),
          endsAt: instant(start).add({ hours: 2 }),
          timeZone: 'America/New_York',
          status,
        })),
      );
      await db.insert(schema.attendanceValueDef).values(
        (
          [
            [610, 'Present', 'present', '1.000'],
            [611, 'Late', 'partial', '0.500'],
            [612, 'Partial', 'partial', '0.500'],
            [613, 'Absent', 'absent', '0.000'],
            [614, 'Excused', 'excused', null],
          ] as const
        ).map(([n, name, category, credit], i) => ({
          orgId,
          id: id(n),
          name,
          category,
          credit,
          color: '#000000',
          sortOrder: i,
        })),
      );
      const mark = (
        person: number,
        event: number,
        value: number,
        recordedAt = EVAL_NOW.subtract({ hours: 1 }),
      ) => ({
        orgId,
        id: next(),
        orgPersonId: pid(person),
        eventId: id(event),
        attendanceValueDefId: id(value),
        source: 'admin',
        recordedAt,
      });
      await db.insert(schema.attendance).values([
        // Person 0: every value, two weight-2 retreats, and marks that don't count.
        mark(0, 800, 610),
        mark(0, 801, 611),
        mark(0, 802, 613),
        mark(0, 803, 614),
        mark(0, 804, 613),
        mark(0, 805, 612),
        mark(0, 806, 613),
        mark(0, 807, 613),
        mark(0, 808, 613),
        mark(0, 820, 613),
        mark(0, 830, 613),
        // Person 6: recorded after `EVAL_NOW`.
        mark(6, 800, 610, MARKED_LATE),
        // Person 7: marked without being expected.
        mark(7, 801, 613),
      ]);
      // A mark can't be made on such an event, but the event can become one afterwards.
      await db
        .update(schema.eventType)
        .set({ tracksAttendance: false })
        .where(eq(schema.eventType.id, id(702)));
      await db
        .update(schema.event)
        .set({ status: 'cancelled' })
        .where(eq(schema.event.id, id(807)));
      await db.insert(schema.rosterStateDef).values(
        (
          [
            [600, 'Yes', 'on_roster'],
            [601, 'Partial', 'on_roster'],
            [602, 'Maybe', 'candidate'],
          ] as const
        ).map(([n, name, category], i) => ({
          orgId,
          id: id(n),
          name,
          category,
          color: '#000000',
          sortOrder: i,
        })),
      );
      /** Covers the first rehearsal's start only. */
      const first = {
        from: instant('2026-10-01T00:00:00Z'),
        to: instant('2026-10-02T00:00:00Z'),
      };
      await db.insert(schema.rosterEntry).values(
        (
          [
            [0, 600, first],
            // Unmarked at the first rehearsal.
            [2, 600, first],
            // Expected from the in-progress rehearsal on.
            [3, 600, { from: EVAL_NOW.subtract({ hours: 2 }), to: null }],
            [4, 602, first],
            [5, 601, first],
            [6, 600, first],
          ] as const
        ).map(([person, state, validDuring]) => ({
          orgId,
          id: next(),
          orgPersonId: pid(person),
          productionId: id(500),
          rosterStateDefId: id(state),
          validDuring,
        })),
      );
      await db.insert(schema.rosterEventOverride).values({
        orgId,
        id: next(),
        orgPersonId: pid(5),
        eventId: id(800),
        productionId: id(500),
        category: 'off_roster',
      });
    });
}
