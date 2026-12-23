// The history-operand dataset (#119): productions, sections, rosters, and time-ranged facts that
// differ between each production's performance and now. Both orgs get it, on top of
// `seedMembership()`; org B keeps one roster entry, so its counts differ from org A's.
import { Temporal } from '@tactus/clock';
import { schema } from '@tactus/db';
import type { Expr } from '@tactus/domain';
import { asTenant, ORG_A, ORG_B } from '@tactus/test-db/fixtures';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client } from 'pg';
import {
  memberExpression,
  mid,
  peopleIds,
  seedMembership,
} from './membership.ts';

const instant = (s: string) => Temporal.Instant.from(s);
const START = instant('2021-09-01T04:00:00Z');

/** Production numbers, for `mid(org, n)`. */
export const P = {
  old: 500,
  autumn: 501,
  winter: 502,
  cancelled: 503,
  future: 504,
  empty: 505,
} as const;

/** Event numbers. `oldShow`, `autumnShow`, and `winterShow` are the anchors of past productions. */
export const E = {
  oldRehearsal: 800,
  oldShow: 801,
  autumnRehearsal: 810,
  autumnShow: 811,
  autumnCancelled: 812,
  winterRehearsal: 820,
  winterShow: 821,
  cancelled: 830,
  future: 840,
} as const;

/** `P.old`'s anchor: exactly five years before `EVAL_NOW`. */
export const OLD_ANCHOR = instant('2021-11-15T17:00:00Z');

/** Expression groups: `rsvp`, `attended`, and `upcoming` answers, re-evaluated at each fact. */
export const G = { rsvp: 640, attended: 641, upcoming: 642 } as const;

export async function seedHistory(client: Client): Promise<void> {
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
      await db.insert(schema.ensemble).values({
        orgId,
        id: id(2),
        name: 'Orchestra',
        isDefault: false,
      });
      await db.insert(schema.section).values({
        orgId,
        id: id(15),
        ensembleId: id(2),
        name: 'Strings',
        color: '#000000',
        sortOrder: 15,
      });
      await db.insert(schema.season).values(
        [2021, 2026].map((year, i) => ({
          orgId,
          id: id(450 + i),
          name: String(year),
          startsOn: Temporal.PlainDate.from(`${String(year)}-09-01`),
          endsOn: Temporal.PlainDate.from(`${String(year + 1)}-08-31`),
        })),
      );
      await db.insert(schema.eventType).values({
        orgId,
        id: id(700),
        name: 'Rehearsal',
        color: '#000000',
        tracksAttendance: true,
        defaultWeight: '1.00',
        defaultInvitationMode: 'rsvp',
      });
      await db.insert(schema.production).values(
        (
          [
            [P.old, 450, 'completed'],
            [P.autumn, 451, 'completed'],
            [P.winter, 451, 'confirmed'],
            [P.cancelled, 451, 'cancelled'],
            [P.future, 451, 'confirmed'],
            [P.empty, 451, 'confirmed'],
          ] as const
        ).map(([n, season, state]) => ({
          orgId,
          id: id(n),
          ensembleId: id(1),
          seasonId: id(season),
          name: `Production ${String(n)}`,
          state,
        })),
      );
      await db.insert(schema.event).values(
        (
          [
            [E.oldRehearsal, P.old, '2021-10-01T23:00:00Z', 'scheduled'],
            [E.oldShow, P.old, OLD_ANCHOR.toString(), 'scheduled'],
            [E.autumnRehearsal, P.autumn, '2026-09-10T23:00:00Z', 'scheduled'],
            [E.autumnShow, P.autumn, '2026-10-01T23:00:00Z', 'scheduled'],
            [E.autumnCancelled, P.autumn, '2026-10-20T23:00:00Z', 'cancelled'],
            [E.winterRehearsal, P.winter, '2026-10-05T23:00:00Z', 'scheduled'],
            [E.winterShow, P.winter, '2026-11-01T23:00:00Z', 'scheduled'],
            [E.cancelled, P.cancelled, '2026-10-15T23:00:00Z', 'scheduled'],
            [E.future, P.future, '2027-03-01T23:00:00Z', 'scheduled'],
          ] as const
        ).map(([n, production, start, status]) => ({
          orgId,
          id: id(n),
          productionId: id(production),
          eventTypeId: id(700),
          title: 'Synthetic event',
          startsAt: instant(start),
          endsAt: instant(start).add({ hours: 2 }),
          timeZone: 'America/New_York',
          status,
        })),
      );
      await db.insert(schema.rosterStateDef).values(
        (
          [
            [600, 'Yes', 'on_roster'],
            [602, 'Maybe', 'candidate'],
            [603, 'No', 'off_roster'],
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
      const range = (from: string | Temporal.Instant, to?: string) => ({
        from: typeof from === 'string' ? instant(from) : from,
        to: to === undefined ? null : instant(to),
      });
      const entry = (
        person: number,
        production: number,
        validDuring = range(START),
        state = 600,
      ) => ({
        orgId,
        id: next(),
        orgPersonId: pid(person),
        productionId: id(production),
        rosterStateDefId: id(state),
        validDuring,
      });
      /** Covers the autumn show (10-01T23:00Z) only. */
      const atAutumnShow = range(
        '2026-09-30T04:00:00Z',
        '2026-10-02T04:00:00Z',
      );
      /** In the autumn cycle, before its show. */
      const beforeAutumnShow = range(
        '2026-09-05T04:00:00Z',
        '2026-09-30T04:00:00Z',
      );
      await db.insert(schema.rosterEntry).values(
        orgId === ORG_B
          ? [entry(3, P.old)]
          : [
              entry(2, P.old),
              entry(2, P.autumn),
              ...[
                P.old,
                P.autumn,
                P.winter,
                P.cancelled,
                P.future,
                P.empty,
              ].map((production) => entry(3, production)),
              entry(4, P.autumn),
              entry(4, P.winter),
              entry(5, P.autumn),
              entry(6, P.winter),
              entry(7, P.autumn),
              // Candidate until two days before the winter show.
              entry(8, P.winter, range(START, '2026-10-30T23:00:00Z'), 602),
              entry(8, P.winter, range('2026-10-30T23:00:00Z')),
              // Left before the winter show.
              entry(9, P.winter, range(START, '2026-10-30T23:00:00Z')),
              ...[10, 11].flatMap((person) => [
                entry(person, P.autumn),
                entry(person, P.winter),
              ]),
              entry(10, P.future, atAutumnShow),
              entry(11, P.future, beforeAutumnShow),
            ],
      );
      await db.insert(schema.rosterEventOverride).values({
        orgId,
        id: next(),
        orgPersonId: pid(7),
        eventId: id(E.autumnShow),
        productionId: id(P.autumn),
        category: 'off_roster',
      });
      const assignment = (
        person: number,
        section: number,
        validDuring = range(START),
        ensemble = 1,
      ) => ({
        orgId,
        id: next(),
        orgPersonId: pid(person),
        ensembleId: id(ensemble),
        sectionId: id(section),
        validDuring,
      });
      await db.insert(schema.sectionAssignment).values([
        assignment(2, 11, range(START, '2026-09-20T04:00:00Z')),
        assignment(2, 14, range('2026-09-20T04:00:00Z')),
        assignment(3, 12),
        assignment(4, 11),
        assignment(5, 15, range(START), 2),
        // Changes in the middle of the winter cycle.
        assignment(6, 11, range(START, '2026-10-10T04:00:00Z')),
        assignment(6, 14, range('2026-10-10T04:00:00Z')),
      ]);
      await db.insert(schema.productionSectionOverride).values({
        orgId,
        id: next(),
        orgPersonId: pid(4),
        productionId: id(P.autumn),
        ensembleId: id(1),
        sectionId: id(14),
      });
      const held = [
        [10, atAutumnShow],
        [11, beforeAutumnShow],
      ] as const;
      await db.insert(schema.positionHolder).values(
        held.map(([person, validDuring]) => ({
          orgId,
          id: next(),
          positionId: id(31),
          orgPersonId: pid(person),
          validDuring,
        })),
      );
      await db.insert(schema.roleAssignment).values(
        held.map(([person, validDuring]) => ({
          orgId,
          id: next(),
          role: 'section_leader' as const,
          orgPersonId: pid(person),
          validDuring,
        })),
      );
      await db.insert(schema.groupMembership).values(
        held.map(([person, validDuring]) => ({
          orgId,
          id: next(),
          groupId: id(20),
          orgPersonId: pid(person),
          validDuring,
        })),
      );
      await db.insert(schema.rsvp).values([
        // Recorded after the old and autumn anchors, before the winter one.
        {
          orgId,
          id: next(),
          orgPersonId: pid(3),
          eventId: id(E.autumnRehearsal),
          value: 'yes',
          source: 'self',
          recordedAt: instant('2026-10-03T12:00:00Z'),
        },
        // Imported, so visible at every instant.
        {
          orgId,
          id: next(),
          orgPersonId: pid(4),
          eventId: id(E.winterRehearsal),
          value: 'yes',
          source: 'import',
          recordedAt: instant('2026-11-10T12:00:00Z'),
        },
      ]);
      await db.insert(schema.attendanceValueDef).values({
        orgId,
        id: id(610),
        name: 'Present',
        category: 'present',
        credit: '1.000',
        color: '#000000',
        sortOrder: 0,
      });
      await db.insert(schema.attendance).values({
        orgId,
        id: next(),
        orgPersonId: pid(3),
        eventId: id(E.autumnRehearsal),
        attendanceValueDefId: id(610),
        source: 'admin',
        recordedAt: instant('2026-10-03T12:00:00Z'),
      });
      const groups: [number, Expr][] = [
        [
          G.rsvp,
          {
            kind: 'rsvp',
            target: { event: id(E.autumnRehearsal) },
            values: ['yes'],
          },
        ],
        [
          G.attended,
          {
            kind: 'attended',
            event: id(E.autumnRehearsal),
            values: { categories: ['present'] },
          },
        ],
        [
          G.upcoming,
          {
            kind: 'rsvp',
            target: {
              production: { kind: 'id', id: id(P.winter) },
              match: 'any',
              upcoming: true,
            },
            values: ['yes'],
          },
        ],
      ];
      await db.insert(schema.personGroup).values(
        groups.map(([n, root]) => ({
          orgId,
          id: id(n),
          name: `History ${String(n)}`,
          kind: 'expression',
          expression: memberExpression(root),
        })),
      );
    });
}
