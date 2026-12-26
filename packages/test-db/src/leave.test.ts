// Leave (#117): the table's coverage, isolation, and constraints, invariant 1, invariant 46 (one
// active leave per date), `attendance.leave_id`, `org_settings.leave_attendance_value_id`, the
// builders (covered events, including across a DST change; on approved leave as of an instant, K8),
// the reason in constraint errors, and `seedLeave()`.
import { Temporal } from '@tactus/clock';
import {
  approvedLeaves,
  checkAuditCoverage,
  checkRlsCoverage,
  checkSchema,
  decodeInstant,
  leaveCoveredEvents,
  onApprovedLeave,
  schema,
  setSessionContext,
  type InstantRange,
} from '@tactus/db';
import { dateRangeToInstants, LEAVE_STATUSES } from '@tactus/domain';
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Client } from 'pg';
import { describe, expect } from 'vitest';
import {
  asTenant,
  LEAVE_APPROVED_AT,
  ORG_A,
  ORG_A_ATTENDANCE_VALUES,
  ORG_A_EVENT_TYPES,
  ORG_A_EVENTS,
  ORG_A_LEAVES,
  ORG_A_PEOPLE,
  ORG_A_PRODUCTIONS,
  ORG_B,
  ORG_B_ATTENDANCE_VALUES,
  ORG_B_LEAVES,
  ORG_B_PEOPLE,
  seedLeave,
  SYNTHETIC_ACTOR,
  SYNTHETIC_LEAVE_MARKS,
  SYNTHETIC_LEAVES,
  SYNTHETIC_NOW,
  SYNTHETIC_REQUEST_ID,
} from './fixtures/index.ts';
import { dbTest, type FreshDb } from './index.ts';

const FOREIGN_KEY_VIOLATION = '23503';
const CHECK_VIOLATION = '23514';
const EXCLUSION_VIOLATION = '23P01';
const ZONE = 'America/New_York';
/** A stand-in for a sensitive reason (this package can't use @tactus/observability's canary()). */
const CANARY = 'tactus-canary-leave-reason-5e1f0a2b';

const [A_LIN, A_ALTO, A_TENOR, A_BASS] = ORG_A_PEOPLE.map((p) => p.id) as [
  string,
  string,
  string,
  string,
];
const [B_LIN] = ORG_B_PEOPLE.map((p) => p.id) as [string];
const W = ORG_A_EVENTS.winter;
const id = (n: number) =>
  `01920000-0000-7000-8000-0000000034${n.toString(16).padStart(2, '0')}`;

async function seeded(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  await seedLeave(migrator);
  return { migrator, app: await freshDb.app() };
}

/** Runs `fn` as the app in a transaction with `orgId` as the tenant, then rolls back. */
async function asApp<T>(
  app: Client,
  orgId: string,
  fn: (db: NodePgDatabase<typeof schema>) => Promise<T>,
): Promise<T> {
  await app.query('begin');
  try {
    await setSessionContext(app, {
      orgId,
      actor: { kind: 'person', id: SYNTHETIC_ACTOR },
      requestId: SYNTHETIC_REQUEST_ID,
      now: SYNTHETIC_NOW,
    });
    return await fn(drizzle({ client: app, schema }));
  } finally {
    await app.query('rollback');
  }
}

type PgError = { code?: string; constraint?: string };

/** Runs `statements` as the app in one rolled-back transaction and returns the first error, if any. */
async function errorOf(
  app: Client,
  orgId: string,
  ...statements: [string, unknown[]][]
): Promise<(PgError & Record<string, unknown>) | undefined> {
  return asApp(app, orgId, async () => {
    for (const [text, params] of statements) {
      const error = await app.query(text, params).then(
        () => undefined,
        (e: unknown) => e as PgError & Record<string, unknown>,
      );
      if (error) return error;
    }
    return undefined;
  });
}

const insertLeave = (
  orgId: string,
  leaveId: string,
  fields: {
    person: string;
    startsOn: string;
    endsOn: string;
    status?: string;
    reason?: string;
    approver?: string;
  },
): [string, unknown[]] => [
  `insert into leave (org_id, id, org_person_id, starts_on, ends_on, status, leave_reason,
     approver_org_person_id, approved_at)
   values ($1, $2, $3, $4, $5, $6, $7, $8, case when $6 = 'approved' then now() end)`,
  [
    orgId,
    leaveId,
    fields.person,
    fields.startsOn,
    fields.endsOn,
    fields.status ?? 'requested',
    fields.reason ?? null,
    fields.approver ?? null,
  ],
];

/** The local day `date` in org A's zone, as instants. */
const day = (date: string): InstantRange => {
  const d = Temporal.PlainDate.from(date);
  return dateRangeToInstants({ startsOn: d, endsOn: d }, ZONE);
};

describe('the leave table', () => {
  dbTest(
    'conforms to the schema conventions, and is forced, audited, and covered; the exclusion constraint is partial',
    async ({ db }) => {
      expect(checkSchema(schema)).toEqual([]);
      expect(await checkRlsCoverage(db)).toEqual([]);
      expect(await checkAuditCoverage(db)).toEqual([]);
      const { rows } = await db.query<{
        forced: boolean;
        triggers: string[];
        exclusion: string;
      }>(
        `select c.relforcerowsecurity as forced,
           array(select t.tgname::text from pg_trigger t
                 where t.tgrelid = c.oid and not t.tgisinternal order by 1) as triggers,
           (select pg_get_constraintdef(k.oid) from pg_constraint k
            where k.conrelid = c.oid and k.conname = 'leave_active_no_overlap') as exclusion
         from pg_class c where c.oid = 'public.leave'::regclass`,
      );
      expect(rows[0]?.forced).toBe(true);
      expect(rows[0]?.triggers).toEqual(['audit', 'audit_no_truncate']);
      expect(rows[0]?.exclusion).toMatch(/^EXCLUDE USING gist .* WHERE/);
    },
  );

  dbTest(
    "with org A's tenant set, select * returns only org A's leaves",
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const orgs = await asApp(app, ORG_A, async () => {
        const { rows } = await app.query<{ org_id: string }>(
          'select * from leave',
        );
        return rows.map((r) => r.org_id);
      });
      expect(orgs.length).toBeGreaterThan(0);
      expect(new Set(orgs)).toEqual(new Set([ORG_A]));
    },
  );

  dbTest(
    "invariant 1: a leave's person or approver, a mark's leave, or the leave value from org B fails with 23503",
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const cases: [string, [string, unknown[]]][] = [
        [
          "org B's person",
          insertLeave(ORG_A, id(1), {
            person: B_LIN,
            startsOn: '2027-01-01',
            endsOn: '2027-01-02',
          }),
        ],
        [
          "org B's approver",
          insertLeave(ORG_A, id(1), {
            person: A_ALTO,
            startsOn: '2027-01-01',
            endsOn: '2027-01-02',
            approver: B_LIN,
          }),
        ],
        [
          "org B's leave on a mark",
          [
            `update attendance set leave_id = $1 where leave_id = $2`,
            [ORG_B_LEAVES.linApproved, ORG_A_LEAVES.linApproved],
          ],
        ],
        [
          "org B's attendance value as the leave value",
          [
            'update org_settings set leave_attendance_value_id = $1',
            [ORG_B_ATTENDANCE_VALUES.excused],
          ],
        ],
      ];
      for (const [label, statement] of cases) {
        expect((await errorOf(app, ORG_A, statement))?.code, label).toBe(
          FOREIGN_KEY_VIOLATION,
        );
      }
    },
  );

  dbTest(
    'invariant 46: two active leaves over one date fail with 23P01; denied, withdrawn, and adjacent ones are fine',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      // The tenor's requested leave is 2026-11-20 to 2026-11-22.
      const overlapping = (status: string) =>
        insertLeave(ORG_A, id(1), {
          person: A_TENOR,
          startsOn: '2026-11-22',
          endsOn: '2026-11-25',
          status,
        });
      for (const status of ['requested', 'approved']) {
        expect(await errorOf(app, ORG_A, overlapping(status)), status).toEqual(
          expect.objectContaining({
            code: EXCLUSION_VIOLATION,
            constraint: 'leave_active_no_overlap',
          }),
        );
      }
      for (const status of ['denied', 'withdrawn']) {
        expect(
          await errorOf(app, ORG_A, overlapping(status)),
          status,
        ).toBeUndefined();
      }
      // Adjacent dates, and another person over the same dates.
      expect(
        await errorOf(
          app,
          ORG_A,
          insertLeave(ORG_A, id(1), {
            person: A_TENOR,
            startsOn: '2026-11-23',
            endsOn: '2026-11-25',
          }),
          insertLeave(ORG_A, id(2), {
            person: A_ALTO,
            startsOn: '2026-11-20',
            endsOn: '2026-11-22',
          }),
        ),
      ).toBeUndefined();
      // The bass's withdrawn leave doesn't block a new one over its dates.
      expect(
        await errorOf(
          app,
          ORG_A,
          insertLeave(ORG_A, id(1), {
            person: A_BASS,
            startsOn: '2026-11-30',
            endsOn: '2026-12-01',
          }),
        ),
      ).toBeUndefined();
    },
  );

  dbTest(
    'the checks: leave_id exactly for leave marks, dates in order, ended only after approval, the status list',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const cases: [string, [string, unknown[]]][] = [
        [
          'attendance_leave_check',
          [
            `update attendance set leave_id = null where leave_id = $1`,
            [ORG_A_LEAVES.linApproved],
          ],
        ],
        [
          'attendance_leave_check',
          [
            `update attendance set leave_id = $1 where source = 'admin' and org_person_id = $2`,
            [ORG_A_LEAVES.linApproved, A_LIN],
          ],
        ],
        [
          'leave_dates_check',
          insertLeave(ORG_A, id(1), {
            person: A_ALTO,
            startsOn: '2027-01-02',
            endsOn: '2027-01-01',
          }),
        ],
        [
          'leave_status_check',
          insertLeave(ORG_A, id(1), {
            person: A_ALTO,
            startsOn: '2027-01-01',
            endsOn: '2027-01-01',
            status: 'cancelled',
          }),
        ],
        [
          'leave_ended_check',
          [
            `update leave set status = 'withdrawn', ended_at = now() where id = $1`,
            [ORG_A_LEAVES.tenorRequested],
          ],
        ],
      ];
      for (const [constraint, statement] of cases) {
        expect(await errorOf(app, ORG_A, statement), constraint).toEqual(
          expect.objectContaining({ code: CHECK_VIOLATION, constraint }),
        );
      }
      const definition = await asApp(app, ORG_A, async () => {
        const { rows } = await app.query<{ d: string }>(
          `select pg_get_constraintdef(oid) as d from pg_constraint where conname = 'leave_status_check'`,
        );
        return rows[0]?.d ?? '';
      });
      expect(
        [...definition.matchAll(/'([^']*)'::text/g)].map((m) => m[1]),
      ).toEqual([...LEAVE_STATUSES]);
    },
  );

  dbTest(
    'a canary reason never appears in a constraint error the app sees',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const reason = CANARY;
      const errors = [
        await errorOf(
          app,
          ORG_A,
          insertLeave(ORG_A, id(1), {
            person: A_TENOR,
            startsOn: '2026-11-21',
            endsOn: '2026-11-21',
            reason,
          }),
        ),
        await errorOf(
          app,
          ORG_A,
          insertLeave(ORG_A, id(1), {
            person: A_ALTO,
            startsOn: '2027-01-02',
            endsOn: '2027-01-01',
            reason,
          }),
        ),
        await errorOf(
          app,
          ORG_A,
          insertLeave(ORG_A, id(1), {
            person: B_LIN,
            startsOn: '2027-01-01',
            endsOn: '2027-01-01',
            reason,
          }),
        ),
      ];
      expect(errors.map((e) => e?.code)).toEqual([
        EXCLUSION_VIOLATION,
        CHECK_VIOLATION,
        FOREIGN_KEY_VIOLATION,
      ]);
      for (const error of errors) {
        const text = `${String(error?.['message'])} ${String(error?.['detail'])} ${JSON.stringify(error)}`;
        expect(text).not.toContain(reason);
      }
    },
  );

  dbTest(
    'seedLeave() writes every fixture row and the leave values, and is idempotent',
    async ({ freshDb }) => {
      const { migrator } = await seeded(freshDb);
      await seedLeave(migrator);
      for (const [orgId, excused] of [
        [ORG_A, ORG_A_ATTENDANCE_VALUES.excused],
        [ORG_B, ORG_B_ATTENDANCE_VALUES.excused],
      ] as const) {
        const counts = await asTenant(migrator, orgId, async () => {
          const { rows } = await migrator.query<{
            leaves: number;
            marks: number;
            value: string;
          }>(
            `select (select count(*)::int from leave) as leaves,
               (select count(*)::int from attendance where source = 'leave') as marks,
               (select leave_attendance_value_id from org_settings) as value`,
          );
          return rows[0];
        });
        expect(counts).toEqual({
          leaves: SYNTHETIC_LEAVES.filter((r) => r.orgId === orgId).length,
          marks: SYNTHETIC_LEAVE_MARKS.filter(
            (r) => r.orgId === orgId && r.source === 'leave',
          ).length,
          value: excused,
        });
      }
    },
  );
});

/** The events `leave` covers, as the app in org A. */
const covered = (app: Client, leaveId: string) =>
  asApp(app, ORG_A, async (db) => {
    const { rows } = await db.execute<{ event_id: string }>(
      sql`select c.event_id from ${leaveCoveredEvents(leaveId, ZONE)} c order by c.event_id`,
    );
    return rows.map((r) => r.event_id);
  });

describe('leaveCoveredEvents()', () => {
  dbTest(
    'covers on-roster, tracking, non-cancelled production events overlapping the range, ends included',
    async ({ freshDb }) => {
      const { migrator, app } = await seeded(freshDb);
      // Denied leaves, so they don't collide with the fixture's active ones; coverage ignores status.
      const leaves: [string, Parameters<typeof insertLeave>[2], string[]][] = [
        // The fixture's leave: winter rehearsals 1 and 2 (Nov 9 and Nov 16, local evenings).
        [
          'fixture',
          { person: A_LIN, startsOn: '', endsOn: '' },
          [W.rehearsal1, W.rehearsal2],
        ],
        // Rehearsal 4 starts on Nov 30 at 19:00 local (Dec 1 UTC): the last day counts.
        [
          id(1),
          { person: A_LIN, startsOn: '2026-11-30', endsOn: '2026-11-30' },
          [W.rehearsal4],
        ],
        // The concert starts on Dec 4 at 20:00 local: the first day counts.
        [
          id(2),
          { person: A_LIN, startsOn: '2026-12-04', endsOn: '2026-12-10' },
          [W.concert],
        ],
        // The all-day Social doesn't track attendance; the standalone Social isn't covered either.
        [
          id(3),
          { person: A_LIN, startsOn: '2026-11-25', endsOn: '2026-11-28' },
          [],
        ],
        [
          id(4),
          { person: A_LIN, startsOn: '2026-12-18', endsOn: '2026-12-18' },
          [],
        ],
        // The alto (Partial) is off for rehearsal 2 by override, on for rehearsal 1.
        [
          id(5),
          { person: A_ALTO, startsOn: '2026-11-09', endsOn: '2026-11-16' },
          [W.rehearsal1],
        ],
        // The tenor is a candidate until 11-12, and the Nov 2 rehearsal is cancelled.
        [
          id(6),
          { person: A_TENOR, startsOn: '2026-11-01', endsOn: '2026-11-11' },
          [],
        ],
        // The bass has no winter entry; his concert override puts him on for it alone.
        [
          id(7),
          { person: A_BASS, startsOn: '2026-11-01', endsOn: '2026-12-10' },
          [W.concert],
        ],
        // Outside every event.
        [
          id(8),
          { person: A_LIN, startsOn: '2026-10-01', endsOn: '2026-10-02' },
          [],
        ],
      ];
      for (const [leaveId, fields] of leaves) {
        if (leaveId === 'fixture') continue;
        await asTenant(migrator, ORG_A, () =>
          migrator.query(
            ...insertLeave(ORG_A, leaveId, { ...fields, status: 'denied' }),
          ),
        );
      }
      for (const [leaveId, , expected] of leaves) {
        const key = leaveId === 'fixture' ? ORG_A_LEAVES.linApproved : leaveId;
        expect(await covered(app, key), leaveId).toEqual([...expected].sort());
      }
    },
  );

  dbTest(
    'a leave ending on the day DST ends covers that night, not the next morning',
    async ({ freshDb }) => {
      const { migrator, app } = await seeded(freshDb);
      // 2026-11-01 is 25 hours long in New York; its end is 2026-11-02T05:00Z.
      const event = (eventId: string, startsAt: string) =>
        asTenant(migrator, ORG_A, () =>
          migrator.query(
            `insert into event (org_id, id, production_id, event_type_id, title, starts_at, ends_at,
               time_zone, status)
             values ($1, $2, $3, $4, 'Synthetic DST rehearsal', $5::timestamptz,
               $5::timestamptz + interval '1 hour', 'America/New_York', 'scheduled')`,
            [
              ORG_A,
              eventId,
              ORG_A_PRODUCTIONS.winter,
              ORG_A_EVENT_TYPES.rehearsal,
              startsAt,
            ],
          ),
        );
      await event(id(20), '2026-11-02T04:30:00Z'); // 23:30 EST on Nov 1
      await event(id(21), '2026-11-02T05:00:00Z'); // 00:00 EST on Nov 2
      await event(id(22), '2026-11-02T13:00:00Z'); // 08:00 EST on Nov 2
      await asTenant(migrator, ORG_A, () =>
        migrator.query(
          ...insertLeave(ORG_A, id(1), {
            person: A_LIN,
            startsOn: '2026-10-31',
            endsOn: '2026-11-01',
            status: 'denied',
          }),
        ),
      );
      expect(await covered(app, id(1))).toEqual([id(20)]);
    },
  );
});

describe('repeated midnight in America/Havana', () => {
  const timeZone = 'America/Havana';
  const firstHour = {
    from: Temporal.Instant.from('2024-11-03T04:00:00Z'),
    to: Temporal.Instant.from('2024-11-03T05:00:00Z'),
  };

  for (const [date, includesFirstHour] of [
    ['2024-11-03', true],
    ['2024-11-02', false],
  ] as const) {
    dbTest(
      `leave on ${date} ${includesFirstHour ? 'includes' : 'excludes'} the first midnight hour`,
      async ({ freshDb }) => {
        const { app } = await seeded(freshDb);
        const day = Temporal.PlainDate.from(date);
        const dates = { startsOn: day, endsOn: day };
        const range = dateRangeToInstants(dates, timeZone);
        const asOf = firstHour.from;
        const leaveId = id(1);
        const eventId = id(20);
        const productionId = ORG_A_PRODUCTIONS.winter;

        await asApp(app, ORG_A, async (db) => {
          await db.insert(schema.leave).values({
            orgId: ORG_A,
            id: leaveId,
            orgPersonId: A_LIN,
            ...dates,
            status: 'approved',
            approverOrgPersonId: A_BASS,
            approvedAt: asOf,
          });
          await db.insert(schema.event).values({
            orgId: ORG_A,
            id: eventId,
            productionId,
            eventTypeId: ORG_A_EVENT_TYPES.rehearsal,
            title: 'Synthetic midnight rehearsal',
            startsAt: firstHour.from,
            endsAt: firstHour.to,
            timeZone,
            status: 'scheduled',
          });
          // The rehearsal predates the fixture's production roster.
          await db.insert(schema.rosterEventOverride).values({
            orgId: ORG_A,
            id: id(21),
            orgPersonId: A_LIN,
            eventId,
            productionId,
            category: 'on_roster',
          });

          const { rows } = await db.execute<{
            starts_at: string;
            ends_at: string;
            on_leave: boolean;
            covered: boolean;
          }>(sql`select l.starts_at, l.ends_at,
              ${onApprovedLeave(A_LIN, firstHour, timeZone, asOf)} as on_leave,
              exists (select from ${leaveCoveredEvents(leaveId, timeZone)} c
                where c.event_id = ${eventId}) as covered
            from ${approvedLeaves({ timeZone, asOf, orgPersonId: A_LIN })} l
            where l.leave_id = ${leaveId}`);
          expect(
            rows.map((row) => ({
              from: decodeInstant(row.starts_at).toString(),
              to: decodeInstant(row.ends_at).toString(),
              onLeave: row.on_leave,
              covered: row.covered,
            })),
          ).toEqual([
            {
              from: range.from.toString(),
              to: range.to.toString(),
              onLeave: includesFirstHour,
              covered: includesFirstHour,
            },
          ]);
        });
      },
    );
  }
});

describe('on approved leave (K8)', () => {
  const on = (
    app: Client,
    person: string,
    during: InstantRange,
    asOf: Temporal.Instant,
  ) =>
    asApp(app, ORG_A, async (db) => {
      const { rows } = await db.execute<{ on: boolean }>(
        sql`select ${onApprovedLeave(person, during, ZONE, asOf)} as on`,
      );
      return rows[0]?.on;
    });

  const listed = (app: Client, asOf: Temporal.Instant) =>
    asApp(app, ORG_A, async (db) => {
      const { rows } = await db.execute<{ leave_id: string }>(
        sql`select l.leave_id from ${approvedLeaves({ timeZone: ZONE, asOf })} l order by l.leave_id`,
      );
      return rows.map((r) => r.leave_id);
    });

  dbTest(
    'true inside an approved leave; false for requested, denied, or withdrawn ones, and the day after',
    async ({ freshDb }) => {
      const { migrator, app } = await seeded(freshDb);
      await asTenant(migrator, ORG_A, () =>
        migrator.query(
          ...insertLeave(ORG_A, id(1), {
            person: A_ALTO,
            startsOn: '2026-11-09',
            endsOn: '2026-11-16',
            status: 'denied',
          }),
        ),
      );
      const now = SYNTHETIC_NOW;
      expect(await on(app, A_LIN, day('2026-11-09'), now)).toBe(true);
      expect(await on(app, A_LIN, day('2026-11-16'), now)).toBe(true);
      expect(await on(app, A_LIN, day('2026-11-17'), now)).toBe(false);
      expect(await on(app, A_LIN, day('2026-11-08'), now)).toBe(false);
      expect(await on(app, A_TENOR, day('2026-11-21'), now)).toBe(false);
      expect(await on(app, A_ALTO, day('2026-11-10'), now)).toBe(false);
      expect(await on(app, A_BASS, day('2026-11-30'), now)).toBe(false);
    },
  );

  dbTest(
    'a leave approved at T1 and withdrawn at T2 is on leave for asOf in [T1, T2) only, in both builders',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      // The bass's leave: approved 2026-10-20T12:00Z, withdrawn 2026-10-28T12:00Z.
      const t1 = Temporal.Instant.from('2026-10-20T12:00:00Z');
      const t2 = Temporal.Instant.from('2026-10-28T12:00:00Z');
      const during = day('2026-11-30');
      const cases: [Temporal.Instant, boolean][] = [
        [t1.subtract({ seconds: 1 }), false],
        [t1, true],
        [t2.subtract({ microseconds: 1 }), true],
        [t2, false],
        [SYNTHETIC_NOW, false],
      ];
      for (const [asOf, expected] of cases) {
        expect(await on(app, A_BASS, during, asOf), asOf.toString()).toBe(
          expected,
        );
        expect(
          (await listed(app, asOf)).includes(ORG_A_LEAVES.bassWithdrawn),
          asOf.toString(),
        ).toBe(expected);
      }
      // Lin's leave was approved at LEAVE_APPROVED_AT: still requested just before it.
      const linDay = day('2026-11-10');
      expect(
        await on(
          app,
          A_LIN,
          linDay,
          LEAVE_APPROVED_AT.subtract({ seconds: 1 }),
        ),
      ).toBe(false);
      expect(await on(app, A_LIN, linDay, LEAVE_APPROVED_AT)).toBe(true);
      expect(await listed(app, SYNTHETIC_NOW)).toEqual([
        ORG_A_LEAVES.linApproved,
      ]);
    },
  );
});
