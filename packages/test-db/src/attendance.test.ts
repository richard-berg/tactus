// RSVPs and attendance (#34): coverage, isolation, invariant 1, the checks, invariant 4, the guard
// trigger (invariants 5, 6, and 19, including a concurrent cancellation), the exact arithmetic in SQL
// against @tactus/domain, `countedAttendance()`, `recordedAsOf()`, and `seedAttendance()`.
import { Temporal } from '@tactus/clock';
import {
  absencePointsSql,
  checkAuditCoverage,
  checkRlsCoverage,
  checkSchema,
  countedAttendance,
  recordedAsOf,
  schema,
  setSessionContext,
  weightedCreditSql,
} from '@tactus/db';
import {
  absencePoints,
  ATTENDANCE_CATEGORIES,
  ATTENDANCE_SOURCES,
  RSVP_SOURCES,
  RSVP_VALUES,
  weightedCredit,
} from '@tactus/domain';
import { and, eq, sql, type SQL } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { alias } from 'drizzle-orm/pg-core';
import type { Client } from 'pg';
import { describe, expect } from 'vitest';
import {
  asTenant,
  ATTENDANCE_IMPORTED_AT,
  ORG_A,
  ORG_A_ATTENDANCE_VALUES,
  ORG_A_EVENT_TYPES,
  ORG_A_EVENTS,
  ORG_A_PEOPLE,
  ORG_B,
  ORG_B_ATTENDANCE_VALUES,
  ORG_B_EVENTS,
  ORG_B_PEOPLE,
  seedAttendance,
  SYNTHETIC_ACTOR,
  SYNTHETIC_ATTENDANCE,
  SYNTHETIC_ATTENDANCE_VALUES,
  SYNTHETIC_EVENTS,
  SYNTHETIC_NOW,
  SYNTHETIC_REQUEST_ID,
  SYNTHETIC_RSVPS,
} from './fixtures/index.ts';
import { dbTest, type FreshDb } from './index.ts';

const FOREIGN_KEY_VIOLATION = '23503';
const CHECK_VIOLATION = '23514';
const UNIQUE_VIOLATION = '23505';
const RAISE_EXCEPTION = 'P0001';
const NOT_TRACKED = 'tactus_attendance: event type does not track attendance';
const CANCELLED = 'tactus_attendance: event is cancelled';
const LEAVE = 'tactus_attendance: a leave mark cannot replace a recorded mark';
const CANARY = 'tactus-canary-attendance-note-7f3a';

const TABLES = ['attendance', 'attendance_value_def', 'rsvp'] as const;
const NEW_ID = '01920000-0000-7000-8000-0000000009f1';
const LEAVE_ID = '01920000-0000-7000-8000-0000000039f3';
const [A_LIN, A_ALTO, A_TENOR, A_BASS] = ORG_A_PEOPLE.map((p) => p.id) as [
  string,
  string,
  string,
  string,
];
const [B_LIN] = ORG_B_PEOPLE.map((p) => p.id) as [string];
const V = ORG_A_ATTENDANCE_VALUES;
const SPRING = ORG_A_EVENTS.spring;
const WINTER = ORG_A_EVENTS.winter;

async function seeded(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  await seedAttendance(migrator);
  return { migrator, app: await freshDb.app() };
}

async function begin(app: Client, orgId: string) {
  await app.query('begin');
  await setSessionContext(app, {
    orgId,
    actor: { kind: 'person', id: SYNTHETIC_ACTOR },
    requestId: SYNTHETIC_REQUEST_ID,
    now: SYNTHETIC_NOW,
  });
}

/** Runs `fn` as the app in a transaction with `orgId` as the tenant, then rolls back. */
async function asApp<T>(
  app: Client,
  orgId: string,
  fn: (db: NodePgDatabase<typeof schema>) => Promise<T>,
): Promise<T> {
  await begin(app, orgId);
  try {
    return await fn(drizzle({ client: app, schema }));
  } finally {
    await app.query('rollback');
  }
}

type PgError = { code?: string; constraint?: string; message?: string };

/** Runs statements as the app in one rolled-back transaction and returns the last one's error. */
async function errorOf(
  app: Client,
  orgId: string,
  ...statements: [string, unknown[]][]
): Promise<PgError | undefined> {
  return asApp(app, orgId, async () => {
    for (const [i, [text, params]] of statements.entries()) {
      const error = await app.query(text, params).then(
        () => undefined,
        (e: unknown) => e as PgError,
      );
      if (i === statements.length - 1) return error;
      if (error) throw error as Error;
    }
    return undefined;
  });
}

const insertRsvp = (
  fields: Partial<{
    person: string;
    event: string;
    value: string;
    source: string;
  }> = {},
): [string, unknown[]] => [
  `insert into rsvp (org_id, id, org_person_id, event_id, value, source, recorded_at)
   values ($1, $2, $3, $4, $5, $6, now())`,
  [
    ORG_A,
    NEW_ID,
    fields.person ?? A_BASS,
    fields.event ?? WINTER.rehearsal4,
    fields.value ?? 'yes',
    fields.source ?? 'self',
  ],
];

const insertMark = (
  fields: Partial<{
    person: string;
    event: string;
    value: string;
    source: string;
    note: string;
    leave: string;
  }> = {},
): [string, unknown[]] => [
  `insert into attendance (org_id, id, org_person_id, event_id, attendance_value_def_id, source,
     attendance_note, recorded_at, leave_id)
   values ($1, $2, $3, $4, $5, $6, $7, now(), $8)`,
  [
    ORG_A,
    NEW_ID,
    fields.person ?? A_BASS,
    fields.event ?? SPRING.rehearsal1,
    fields.value ?? V.present,
    fields.source ?? 'admin',
    fields.note ?? null,
    fields.leave ?? null,
  ],
];

/** A synthetic approved leave for the bass in spring (#117), for leave marks. */
const insertLeave: [string, unknown[]] = [
  `insert into leave (org_id, id, org_person_id, starts_on, ends_on, status, approved_at)
   values ($1, $2, $3, '2026-03-01', '2026-03-31', 'approved', now())`,
  [ORG_A, LEAVE_ID, A_BASS],
];

const insertValue = (
  fields: Partial<{ category: string; credit: string | null; color: string }>,
): [string, unknown[]] => [
  `insert into attendance_value_def (org_id, id, name, color, sort_order, category, credit)
   values ($1, $2, 'Synthetic', $3, 9, $4, $5)`,
  [
    ORG_A,
    NEW_ID,
    fields.color ?? '#123456',
    fields.category ?? 'present',
    fields.credit === undefined ? '1' : fields.credit,
  ],
];

const cancel = (eventId: string): [string, unknown[]] => [
  `update event set status = 'cancelled' where id = $1`,
  [eventId],
];

/** The quoted values a check lists, in order. */
const listed = (definition: string) =>
  [...definition.matchAll(/'((?:[^']|'')*)'::text/g)].map((m) =>
    (m[1] ?? '').replaceAll("''", "'"),
  );

describe('the attendance tables', () => {
  dbTest(
    'conform to the conventions, and are forced, audited, and covered; attendance has its guard',
    async ({ db }) => {
      expect(checkSchema(schema)).toEqual([]);
      expect(await checkRlsCoverage(db)).toEqual([]);
      expect(await checkAuditCoverage(db)).toEqual([]);
      const { rows } = await db.query<{
        table: string;
        forced: boolean;
        triggers: string[];
      }>(
        `select c.relname as table, c.relforcerowsecurity as forced,
           array(select t.tgname::text from pg_trigger t
                 where t.tgrelid = c.oid and not t.tgisinternal order by 1) as triggers
         from pg_class c where c.relname = any($1::text[]) and c.relnamespace = 'public'::regnamespace
         order by 1`,
        [[...TABLES]],
      );
      expect(rows).toEqual([
        {
          table: 'attendance',
          forced: true,
          triggers: ['attendance_guard', 'audit', 'audit_no_truncate'],
        },
        {
          table: 'attendance_value_def',
          forced: true,
          triggers: ['audit', 'audit_no_truncate'],
        },
        {
          table: 'rsvp',
          forced: true,
          triggers: ['audit', 'audit_no_truncate'],
        },
      ]);
      const { rows: fn } = await db.query<{
        definer: boolean;
        config: string[];
        public_execute: boolean;
      }>(
        `select p.prosecdef as definer, p.proconfig as config,
           has_function_privilege('public', p.oid, 'execute') as public_execute
         from pg_proc p where p.proname = 'tactus_attendance_guard'`,
      );
      expect(fn).toEqual([
        { definer: false, config: ['search_path=""'], public_execute: false },
      ]);
    },
  );

  dbTest(
    "with org A's tenant set, select * returns only org A's rows",
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      for (const table of TABLES) {
        const orgs = await asApp(app, ORG_A, async () => {
          const { rows } = await app.query<{ org_id: string }>(
            `select * from ${table}`,
          );
          return rows.map((row) => row.org_id);
        });
        expect(orgs.length, table).toBeGreaterThan(0);
        expect(new Set(orgs), table).toEqual(new Set([ORG_A]));
      }
    },
  );

  dbTest(
    'invariant 1: a reference to an org-B row from org A fails with 23503',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const cases: [string, [string, unknown[]]][] = [
        ["an RSVP for org B's person", insertRsvp({ person: B_LIN })],
        [
          "an RSVP to org B's event",
          insertRsvp({ event: ORG_B_EVENTS.winter.concert }),
        ],
        ["a mark for org B's person", insertMark({ person: B_LIN })],
        [
          "a mark at org B's event",
          insertMark({ event: ORG_B_EVENTS.spring.rehearsal1 }),
        ],
        [
          "a mark with org B's value",
          insertMark({ value: ORG_B_ATTENDANCE_VALUES.present }),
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
    'the checks reject bad values, sources, categories, colors, and credits outside [0, 1]',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const cases: [string, [string, unknown[]]][] = [
        ['rsvp_value_check', insertRsvp({ value: 'perhaps' })],
        ['rsvp_source_check', insertRsvp({ source: 'kiosk' })],
        ['attendance_source_check', insertMark({ source: 'self' })],
        [
          'attendance_value_def_category_check',
          insertValue({ category: 'late' }),
        ],
        ['attendance_value_def_credit_check', insertValue({ credit: '1.001' })],
        [
          'attendance_value_def_credit_check',
          insertValue({ credit: '-0.001' }),
        ],
        ['attendance_value_def_color_check', insertValue({ color: '#ABCDEF' })],
      ];
      for (const [constraint, statement] of cases) {
        expect(await errorOf(app, ORG_A, statement), constraint).toEqual(
          expect.objectContaining({ code: CHECK_VIOLATION, constraint }),
        );
      }
      for (const statement of [
        insertValue({ credit: null, category: 'excused' }),
        insertValue({ credit: '0' }),
      ]) {
        expect(await errorOf(app, ORG_A, statement)).toBeUndefined();
      }
    },
  );

  dbTest('each list check allows exactly its domain list', async ({ db }) => {
    const { rows } = await db.query<{ name: string; definition: string }>(
      `select k.conname as name, pg_get_constraintdef(k.oid) as definition
         from pg_constraint k where k.contype = 'c' and k.conname = any($1::text[])`,
      [
        [
          'rsvp_value_check',
          'rsvp_source_check',
          'attendance_value_def_category_check',
          'attendance_source_check',
        ],
      ],
    );
    expect(
      Object.fromEntries(
        rows.map(({ name, definition }) => [name, listed(definition)]),
      ),
    ).toEqual({
      rsvp_value_check: [...RSVP_VALUES],
      rsvp_source_check: [...RSVP_SOURCES],
      attendance_value_def_category_check: [...ATTENDANCE_CATEGORIES],
      attendance_source_check: [...ATTENDANCE_SOURCES],
    });
  });

  dbTest(
    'invariant 4: a second RSVP or mark for one (person, event) fails with 23505',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      expect(
        await errorOf(
          app,
          ORG_A,
          insertRsvp({ person: A_LIN, event: WINTER.rehearsal1 }),
        ),
      ).toEqual(
        expect.objectContaining({
          code: UNIQUE_VIOLATION,
          constraint: 'rsvp_key',
        }),
      );
      expect(
        await errorOf(
          app,
          ORG_A,
          insertMark({ person: A_LIN, event: SPRING.rehearsal1 }),
        ),
      ).toEqual(
        expect.objectContaining({
          code: UNIQUE_VIOLATION,
          constraint: 'attendance_key',
        }),
      );
    },
  );
});

describe('the attendance guard (invariants 5, 6, and 19)', () => {
  dbTest(
    'refuses a non-tracking event, a cancelled one, and a leave mark over a real one, with literal messages',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const note = { note: CANARY };
      const cases: [string, [string, unknown[]][]][] = [
        [NOT_TRACKED, [insertMark({ event: WINTER.allDay, ...note })]],
        [NOT_TRACKED, [insertMark({ event: ORG_A_EVENTS.social, ...note })]],
        [
          CANCELLED,
          [insertMark({ event: WINTER.cancelledRehearsal, ...note })],
        ],
        [
          CANCELLED,
          [
            cancel(SPRING.rehearsal1),
            [
              `update attendance set attendance_note = $2 where org_person_id = $1 and event_id = $3`,
              [A_LIN, CANARY, SPRING.rehearsal1],
            ],
          ],
        ],
        [
          LEAVE,
          [
            [
              `update attendance set source = 'leave', attendance_note = $2
               where org_person_id = $1 and event_id = $3`,
              [A_LIN, CANARY, SPRING.rehearsal1],
            ],
          ],
        ],
      ];
      for (const [message, statements] of cases) {
        const error = await errorOf(app, ORG_A, ...statements);
        expect(error, message).toEqual(
          expect.objectContaining({ code: RAISE_EXCEPTION, message }),
        );
        expect(JSON.stringify(error)).not.toContain(CANARY);
      }
      // A type that stops tracking also refuses updates to existing marks.
      expect(
        await errorOf(
          app,
          ORG_A,
          [
            'update event_type set tracks_attendance = false where id = $1',
            [ORG_A_EVENT_TYPES.rehearsal],
          ],
          [
            `update attendance set source = 'admin' where org_person_id = $1 and event_id = $2`,
            [A_LIN, SPRING.rehearsal1],
          ],
        ),
      ).toEqual(expect.objectContaining({ message: NOT_TRACKED }));
      // A leave mark may become a real one, and a real mark may change.
      expect(
        await errorOf(
          app,
          ORG_A,
          insertLeave,
          insertMark({ source: 'leave', leave: LEAVE_ID }),
          [
            `update attendance set source = 'admin', leave_id = null where id = $1`,
            [NEW_ID],
          ],
        ),
      ).toBeUndefined();
    },
  );

  dbTest(
    'a cancellation and a mark on the same event never both commit against the old status',
    async ({ freshDb }) => {
      await seeded(freshDb);
      const [canceller, marker] = [await freshDb.app(), await freshDb.app()];
      // The cancellation first: the mark waits for it, then sees it.
      await begin(canceller, ORG_A);
      await begin(marker, ORG_A);
      await canceller.query(...cancel(SPRING.rehearsal1));
      const blocked = marker.query(...insertMark()).then(
        () => undefined,
        (e: unknown) => e as PgError,
      );
      await canceller.query('commit');
      expect(await blocked).toEqual(
        expect.objectContaining({ code: RAISE_EXCEPTION, message: CANCELLED }),
      );
      await marker.query('rollback');
      // The mark first: the cancellation waits until it commits, so the mark predates it.
      await begin(marker, ORG_A);
      await begin(canceller, ORG_A);
      await marker.query(...insertMark({ event: SPRING.rehearsal2 }));
      let cancelled = false;
      const waiting = canceller.query(...cancel(SPRING.rehearsal2)).then(() => {
        cancelled = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(cancelled).toBe(false);
      await marker.query('commit');
      await waiting;
      await canceller.query('commit');
    },
  );
});

/** A small seeded PRNG (mulberry32), so failures reproduce. */
function random(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A decimal string without trailing zeros: `'1.500'` → `'1.5'`, `'2.00'` → `'2'`. */
const normalize = (value: string | null) =>
  value === null
    ? null
    : value.includes('.')
      ? value.replace(/\.?0+$/, '')
      : value;

describe('exact arithmetic', () => {
  dbTest(
    'absencePoints() and weightedCredit() equal their SQL twins for random credits and weights',
    async ({ db }) => {
      const next = random(34);
      const credits: (string | null)[] = [];
      const weights: string[] = [];
      for (let i = 0; i < 400; i++) {
        credits.push(
          next() < 0.1 ? null : (Math.floor(next() * 1001) / 1000).toFixed(3),
        );
        weights.push((Math.floor(next() * 100_000) / 100).toFixed(2));
      }
      // The edges.
      credits.push('0.900', '0.000', '1.000', null);
      weights.push('10.00', '999.99', '0.00', '2.00');
      const d = drizzle({ client: db });
      const arrayLiteral = (values: (string | null)[]) =>
        `{${values.map((v) => v ?? 'NULL').join(',')}}`;
      for (const rounding of ['none', 'floor'] as const) {
        const c = sql`x.c`;
        const w = sql`x.w`;
        const { rows } = await d.execute<{
          points: string;
          credit: string | null;
        }>(
          sql`select ${absencePointsSql(c, w, rounding)}::text as points,
                ${weightedCreditSql(c, w)}::text as credit
              from unnest(${arrayLiteral(credits)}::numeric(4,3)[], ${arrayLiteral(weights)}::numeric(5,2)[])
                with ordinality as x(c, w, n)
              order by x.n`,
        );
        rows.forEach((row, i) => {
          const args = {
            credit: credits[i] ?? null,
            weight: weights[i] ?? '0',
          };
          const label = `${String(args.credit)} × ${args.weight} (${rounding})`;
          expect(normalize(row.points), label).toBe(
            absencePoints({ ...args, rounding }),
          );
          expect(normalize(row.credit), label).toBe(weightedCredit(args));
        });
        expect(rows).toHaveLength(credits.length);
      }
    },
  );
});

describe('countedAttendance()', () => {
  type Counted = {
    org_person_id: string;
    event_id: string;
    credit: string | null;
    weight: string;
    absence_points: string;
    weighted_credit: string | null;
    flag_in_debrief: boolean;
  };
  const counted = (
    app: Client,
    setup?: (db: NodePgDatabase<typeof schema>) => Promise<unknown>,
    opts?: Parameters<typeof countedAttendance>[0],
  ) =>
    asApp(app, ORG_A, async (db) => {
      await setup?.(db);
      const { rows } = await db.execute<Counted>(
        sql`select c.* from ${countedAttendance(opts)} c`,
      );
      return new Map(
        rows.map((r) => [`${r.org_person_id}/${r.event_id}`, r] as const),
      );
    });
  const key = (person: string, eventId: string) => `${person}/${eventId}`;

  dbTest(
    "uses the effective weight and the org's rounding (org A floors), or a given rounding",
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const floored = await counted(app);
      const exact = await counted(app, undefined, { rounding: 'none' });
      const pick = (
        map: Map<string, Counted>,
        person: string,
        eventId: string,
      ) => {
        const r = map.get(key(person, eventId));
        return (
          r && {
            weight: r.weight,
            points: normalize(r.absence_points),
            credit: normalize(r.weighted_credit),
            flag: r.flag_in_debrief,
          }
        );
      };
      // Partial at the weight-2 retreat costs one absence either way.
      expect(pick(floored, A_LIN, SPRING.retreat)).toEqual({
        weight: '2.00',
        points: '1',
        credit: '1',
        flag: false,
      });
      // Late at a weight-1 rehearsal costs nothing when floored, half otherwise.
      expect(pick(floored, A_ALTO, SPRING.rehearsal1)).toMatchObject({
        weight: '1.00',
        points: '0',
        flag: true,
      });
      expect(pick(exact, A_ALTO, SPRING.rehearsal1)?.points).toBe('0.5');
      expect(pick(floored, A_TENOR, SPRING.retreat)).toEqual({
        weight: '2.00',
        points: '0',
        credit: null,
        flag: false,
      });
      expect(pick(floored, A_TENOR, SPRING.rehearsal2)?.points).toBe('1');
      // The person with no marks has no rows; org B's marks aren't visible.
      expect([...floored.keys()].some((k) => k.startsWith(A_BASS))).toBe(false);
      expect(floored.size).toBe(
        SYNTHETIC_ATTENDANCE.filter((m) => m.orgId === ORG_A).length,
      );
      const one = await counted(app, undefined, {
        eventId: SPRING.retreat,
        orgPersonId: A_LIN,
      });
      expect([...one.keys()]).toEqual([key(A_LIN, SPRING.retreat)]);
    },
  );

  dbTest(
    "honors a zero weight override for partial credit and restores the type's default when cleared",
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      await asApp(app, ORG_A, async (db) => {
        const eventId = SPRING.retreat;
        const marks = countedAttendance({
          orgId: sql`${ORG_A}::uuid`,
          eventId,
          orgPersonId: A_LIN,
          rounding: 'none',
        });
        const scoreWithOverride = async (weightOverride: string | null) => {
          await db
            .update(schema.event)
            .set({ weightOverride })
            .where(
              and(eq(schema.event.orgId, ORG_A), eq(schema.event.id, eventId)),
            );
          const { rows } = await db.execute<Counted>(
            sql`select c.* from ${marks} c`,
          );
          return rows.map((mark) => ({
            credit: mark.credit,
            weight: mark.weight,
            points: normalize(mark.absence_points),
            weightedCredit: normalize(mark.weighted_credit),
          }));
        };

        expect(await scoreWithOverride('0.00')).toEqual([
          { credit: '0.500', weight: '0.00', points: '0', weightedCredit: '0' },
        ]);
        expect(await scoreWithOverride(null)).toEqual([
          {
            credit: '0.500',
            weight: '1.00',
            points: '0.5',
            weightedCredit: '0.5',
          },
        ]);
      });
    },
  );

  dbTest(
    'skips marks on cancelled events and on events whose type stopped tracking attendance (decision 6)',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const rows = await counted(app, async (db) => {
        await db
          .update(schema.event)
          .set({ status: 'cancelled' })
          .where(eq(schema.event.id, SPRING.rehearsal4));
        await db
          .update(schema.eventType)
          .set({ tracksAttendance: false })
          .where(eq(schema.eventType.id, ORG_A_EVENT_TYPES.concert));
      });
      const events = new Set([...rows.values()].map((r) => r.event_id));
      expect(events.has(SPRING.rehearsal4)).toBe(false);
      expect(events.has(SPRING.concert)).toBe(false);
      expect(events.has(SPRING.rehearsal1)).toBe(true);
    },
  );
});

describe('recordedAsOf()', () => {
  dbTest(
    'aliased RSVPs preserve the import exemption and attendance stays time-filtered',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const r = alias(schema.rsvp, 'r');
      const a = alias(schema.attendance, 'a');
      const at = ATTENDANCE_IMPORTED_AT.subtract({ hours: 24 * 365 });
      await asApp(app, ORG_A, async (db) => {
        expect(
          (
            await db
              .select({ id: r.id })
              .from(r)
              .where(
                and(
                  eq(r.orgPersonId, A_LIN),
                  eq(r.eventId, SPRING.rehearsal1),
                  recordedAsOf(r, at),
                ),
              )
          ).length,
        ).toBe(1);
        expect(
          (
            await db
              .select({ id: a.id })
              .from(a)
              .where(
                and(
                  eq(a.orgPersonId, A_LIN),
                  eq(a.eventId, SPRING.rehearsal1),
                  recordedAsOf(a, at),
                ),
              )
          ).length,
        ).toBe(0);
      });
    },
  );
  dbTest(
    'hides rows recorded after the instant; imported RSVPs show at every instant',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const visible = (
        table: typeof schema.rsvp | typeof schema.attendance,
        at: Temporal.Instant,
        where: SQL | undefined,
      ) =>
        asApp(
          app,
          ORG_A,
          async (db) =>
            (
              await db
                .select({ id: table.id })
                .from(table)
                .where(and(where, recordedAsOf(table, at)))
            ).length,
        );
      const memberRsvp = and(
        eq(schema.rsvp.orgPersonId, A_LIN),
        eq(schema.rsvp.eventId, WINTER.rehearsal1),
      );
      const answeredAt = Temporal.Instant.from('2026-10-21T12:00:00Z');
      expect(
        await visible(
          schema.rsvp,
          answeredAt.subtract({ seconds: 1 }),
          memberRsvp,
        ),
      ).toBe(0);
      expect(await visible(schema.rsvp, answeredAt, memberRsvp)).toBe(1);
      const importedRsvp = and(
        eq(schema.rsvp.orgPersonId, A_LIN),
        eq(schema.rsvp.eventId, SPRING.rehearsal1),
      );
      expect(
        await visible(
          schema.rsvp,
          ATTENDANCE_IMPORTED_AT.subtract({ hours: 24 * 365 }),
          importedRsvp,
        ),
      ).toBe(1);
      const end = SYNTHETIC_EVENTS.find(
        (e) => e.id === SPRING.rehearsal1,
      )?.endsAt;
      if (!end) throw new Error('no fixture event');
      const mark = and(
        eq(schema.attendance.orgPersonId, A_LIN),
        eq(schema.attendance.eventId, SPRING.rehearsal1),
      );
      expect(
        await visible(schema.attendance, end.subtract({ seconds: 1 }), mark),
      ).toBe(0);
      expect(await visible(schema.attendance, end, mark)).toBe(1);
      // An SQL instant works too.
      expect(
        await asApp(
          app,
          ORG_A,
          async (db) =>
            (
              await db
                .select({ id: schema.attendance.id })
                .from(schema.attendance)
                .where(and(mark, recordedAsOf(schema.attendance, sql`now()`)))
            ).length,
        ),
      ).toBe(1);
    },
  );
});

describe('seedAttendance()', () => {
  dbTest('is idempotent, and writes what it exports', async ({ freshDb }) => {
    const migrator = await freshDb.migrator();
    await seedAttendance(migrator);
    await seedAttendance(migrator);
    const db = drizzle({ client: migrator, schema });
    for (const orgId of [ORG_A, ORG_B]) {
      const own = <R extends { orgId: string; id: string }>(
        rows: readonly R[],
      ) =>
        rows
          .filter((row) => row.orgId === orgId)
          .sort((a, b) => (a.id < b.id ? -1 : 1));
      const read = await asTenant(migrator, orgId, async () => ({
        values: await db
          .select()
          .from(schema.attendanceValueDef)
          .orderBy(schema.attendanceValueDef.id),
        rsvps: await db.select().from(schema.rsvp).orderBy(schema.rsvp.id),
        marks: await db
          .select()
          .from(schema.attendance)
          .orderBy(schema.attendance.id),
      }));
      expect(read.values).toEqual(own(SYNTHETIC_ATTENDANCE_VALUES));
      expect(read.rsvps).toEqual(own(SYNTHETIC_RSVPS));
      expect(read.marks).toEqual(own(SYNTHETIC_ATTENDANCE));
    }
    // Every reference value is used in org A's spring production.
    const used = new Set(
      SYNTHETIC_ATTENDANCE.filter((m) => m.orgId === ORG_A).map(
        (m) => m.attendanceValueDefId,
      ),
    );
    expect(used).toEqual(new Set(Object.values(V)));
  });
});
