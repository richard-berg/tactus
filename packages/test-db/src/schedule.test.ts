// Schedule (#32): the tables' coverage, isolation, and constraints, invariant 1's composite foreign
// keys, the SQL builders (effective weight and invitation mode, production spans, anchors, and first
// events), and `seedSchedule()`.
import { Temporal } from '@tactus/clock';
import {
  checkAuditCoverage,
  checkRlsCoverage,
  checkSchema,
  decodeInstant,
  effectiveInvitationMode,
  effectiveWeight,
  productionAnchors,
  productionFirstEvents,
  productionSpans,
  schema,
  sensitiveColumns,
  setSessionContext,
} from '@tactus/db';
import {
  allDayRange,
  effectiveInvitationMode as effectiveInvitationModeTs,
  EVENT_STATUSES,
  INVITATION_MODES,
  PRODUCTION_STATES,
  type InvitationMode,
} from '@tactus/domain';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { alias } from 'drizzle-orm/pg-core';
import type { Client } from 'pg';
import { describe, expect, test } from 'vitest';
import {
  ORG_A,
  ORG_A_ENSEMBLES,
  ORG_A_EVENT_TYPES,
  ORG_A_EVENTS,
  ORG_A_PRODUCTIONS,
  ORG_A_SEASONS,
  ORG_B,
  ORG_B_ENSEMBLES,
  ORG_B_EVENT_TYPES,
  ORG_B_PRODUCTIONS,
  ORG_B_SEASONS,
  seedSchedule,
  SYNTHETIC_ACTOR,
  SYNTHETIC_EVENT_TYPES,
  SYNTHETIC_EVENTS,
  SYNTHETIC_NOW,
  SYNTHETIC_PRODUCTIONS,
  SYNTHETIC_REQUEST_ID,
  asTenant,
} from './fixtures/index.ts';
import { dbTest, type FreshDb } from './index.ts';

const FOREIGN_KEY_VIOLATION = '23503';
const CHECK_VIOLATION = '23514';

const SCHEDULE_TABLES = ['event', 'event_type', 'production'] as const;

const NEW_ID = '01920000-0000-7000-8000-000000000af1';
const T = ORG_A_EVENT_TYPES;
const P = ORG_A_PRODUCTIONS;
const E = ORG_A_EVENTS;

async function seeded(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  await seedSchedule(migrator);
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

/** Runs `text` as the app in a rolled-back transaction and returns its error, if any. */
async function errorOf(
  app: Client,
  orgId: string,
  text: string,
  params: unknown[] = [],
): Promise<{ code?: string; constraint?: string } | undefined> {
  return asApp(app, orgId, () =>
    app.query(text, params).then(
      () => undefined,
      (error: unknown) => error as { code?: string; constraint?: string },
    ),
  );
}

const insertProduction = (
  orgId: string,
  fields: Partial<{
    ensembleId: string;
    seasonId: string;
    state: string;
    mode: string | null;
  }> = {},
) => {
  const f = {
    ensembleId: ORG_A_ENSEMBLES.chorus,
    seasonId: ORG_A_SEASONS['2026-27'],
    state: 'proposed',
    mode: null,
    ...fields,
  };
  return [
    `insert into production (org_id, id, ensemble_id, season_id, name, state, invitation_mode_override)
     values ($1, $2, $3, $4, 'Synthetic', $5, $6)`,
    [orgId, NEW_ID, f.ensembleId, f.seasonId, f.state, f.mode],
  ] as [string, unknown[]];
};

const insertEventType = (
  orgId: string,
  fields: Partial<{ weight: string; mode: string; color: string }> = {},
) => {
  const f = { weight: '1', mode: 'rsvp', color: '#123456', ...fields };
  return [
    `insert into event_type (org_id, id, name, color, tracks_attendance, default_weight,
       default_invitation_mode)
     values ($1, $2, 'Synthetic type', $3, true, $4, $5)`,
    [orgId, NEW_ID, f.color, f.weight, f.mode],
  ] as [string, unknown[]];
};

interface EventFields {
  productionId: string | null;
  eventTypeId: string;
  startsAt: string;
  endsAt: string;
  timeZone: string;
  allDay: boolean;
  startDate: string | null;
  endDate: string | null;
  callAt: string | null;
  status: string;
  weight: string | null;
  mode: string | null;
}

const insertEvent = (orgId: string, fields: Partial<EventFields> = {}) => {
  const f: EventFields = {
    productionId: P.winter,
    eventTypeId: T.rehearsal,
    startsAt: '2027-02-01T00:00:00Z',
    endsAt: '2027-02-01T02:00:00Z',
    timeZone: 'America/New_York',
    allDay: false,
    startDate: null,
    endDate: null,
    callAt: null,
    status: 'scheduled',
    weight: null,
    mode: null,
    ...fields,
  };
  return [
    `insert into event (org_id, id, production_id, event_type_id, title, starts_at, ends_at,
       time_zone, all_day, start_date, end_date, call_at, status, weight_override,
       invitation_mode_override)
     values ($1, $2, $3, $4, 'Synthetic', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
    [
      orgId,
      NEW_ID,
      f.productionId,
      f.eventTypeId,
      f.startsAt,
      f.endsAt,
      f.timeZone,
      f.allDay,
      f.startDate,
      f.endDate,
      f.callAt,
      f.status,
      f.weight,
      f.mode,
    ],
  ] as [string, unknown[]];
};

/** The quoted values a check lists, in order. */
const listed = (definition: string) =>
  [...definition.matchAll(/'((?:[^']|'')*)'::text/g)].map((m) =>
    (m[1] ?? '').replaceAll("''", "'"),
  );

describe('the schedule tables', () => {
  dbTest(
    'conform to the schema conventions, and are forced, audited, and covered on the migrated template',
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
        [[...SCHEDULE_TABLES]],
      );
      expect(rows).toEqual(
        SCHEDULE_TABLES.map((table) => ({
          table,
          forced: true,
          triggers: ['audit', 'audit_no_truncate'],
        })),
      );
    },
  );

  test('production.custom and event.custom are sensitive columns; nothing else here is', () => {
    const own = sensitiveColumns(schema).filter((c) =>
      (SCHEDULE_TABLES as readonly string[]).includes(c.table),
    );
    expect(own).toEqual([
      { table: 'event', key: 'custom', name: 'custom' },
      { table: 'production', key: 'custom', name: 'custom' },
    ]);
  });

  dbTest(
    "with org A's tenant set, select * returns only org A's rows",
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      for (const table of SCHEDULE_TABLES) {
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
        [
          "a production in org B's ensemble",
          insertProduction(ORG_A, { ensembleId: ORG_B_ENSEMBLES.chorus }),
        ],
        [
          "a production in org B's season",
          insertProduction(ORG_A, { seasonId: ORG_B_SEASONS['2026-27'] }),
        ],
        [
          "an event in org B's production",
          insertEvent(ORG_A, { productionId: ORG_B_PRODUCTIONS.winter }),
        ],
        [
          "an event of org B's type",
          insertEvent(ORG_A, { eventTypeId: ORG_B_EVENT_TYPES.rehearsal }),
        ],
      ];
      for (const [label, [text, params]] of cases) {
        expect((await errorOf(app, ORG_A, text, params))?.code, label).toBe(
          FOREIGN_KEY_VIOLATION,
        );
      }
    },
  );

  dbTest(
    'each check constraint rejects a direct insert that violates it, with 23514',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const cases: [string, [string, unknown[]]][] = [
        [
          'production_state_check',
          insertProduction(ORG_A, { state: 'archived' }),
        ],
        [
          'production_invitation_mode_override_check',
          insertProduction(ORG_A, { mode: 'optional' }),
        ],
        ['event_type_color_check', insertEventType(ORG_A, { color: 'red' })],
        [
          'event_type_default_weight_check',
          insertEventType(ORG_A, { weight: '-0.01' }),
        ],
        [
          'event_type_default_invitation_mode_check',
          insertEventType(ORG_A, { mode: 'optional' }),
        ],
        ['event_status_check', insertEvent(ORG_A, { status: 'postponed' })],
        [
          'event_invitation_mode_override_check',
          insertEvent(ORG_A, { mode: 'optional' }),
        ],
        [
          'event_range_check',
          insertEvent(ORG_A, { endsAt: '2027-02-01T00:00:00Z' }),
        ],
        [
          'event_range_check',
          insertEvent(ORG_A, { endsAt: '2027-01-31T23:00:00Z' }),
        ],
        ['event_time_zone_check', insertEvent(ORG_A, { timeZone: '' })],
        ['event_all_day_check', insertEvent(ORG_A, { allDay: true })],
        [
          'event_all_day_check',
          insertEvent(ORG_A, {
            startDate: '2027-02-01',
            endDate: '2027-02-01',
          }),
        ],
        [
          'event_all_day_check',
          insertEvent(ORG_A, { allDay: true, startDate: '2027-02-01' }),
        ],
        [
          'event_dates_check',
          insertEvent(ORG_A, {
            allDay: true,
            startDate: '2027-02-02',
            endDate: '2027-02-01',
          }),
        ],
        [
          'event_call_check',
          insertEvent(ORG_A, { callAt: '2027-02-01T00:00:01Z' }),
        ],
        [
          'event_call_check',
          insertEvent(ORG_A, {
            allDay: true,
            startDate: '2027-02-01',
            endDate: '2027-02-01',
            callAt: '2027-01-31T23:00:00Z',
          }),
        ],
        ['event_weight_override_check', insertEvent(ORG_A, { weight: '-1' })],
      ];
      for (const [constraint, [text, params]] of cases) {
        expect(await errorOf(app, ORG_A, text, params), constraint).toEqual(
          expect.objectContaining({ code: CHECK_VIOLATION, constraint }),
        );
      }
      // The valid shapes go in: a timed event with a call time at its start, an all-day one, a 0 weight.
      for (const [text, params] of [
        insertEvent(ORG_A, { callAt: '2027-02-01T00:00:00Z', weight: '0' }),
        insertEvent(ORG_A, {
          allDay: true,
          startDate: '2027-02-01',
          endDate: '2027-02-01',
        }),
        insertEventType(ORG_A, { weight: '0' }),
        insertProduction(ORG_A, { state: 'cancelled', mode: 'may_apply' }),
      ]) {
        expect(await errorOf(app, ORG_A, text, params)).toBeUndefined();
      }
    },
  );

  dbTest('each list check allows exactly its domain list', async ({ db }) => {
    const { rows } = await db.query<{ name: string; definition: string }>(
      `select k.conname as name, pg_get_constraintdef(k.oid) as definition
         from pg_constraint k
         where k.conrelid = any(array['public.event'::regclass, 'public.event_type'::regclass,
                                      'public.production'::regclass])
           and k.contype = 'c' and k.conname = any($1::text[])`,
      [
        [
          'production_state_check',
          'production_invitation_mode_override_check',
          'event_type_default_invitation_mode_check',
          'event_status_check',
          'event_invitation_mode_override_check',
        ],
      ],
    );
    expect(
      Object.fromEntries(
        rows.map(({ name, definition }) => [name, listed(definition)]),
      ),
    ).toEqual({
      production_state_check: [...PRODUCTION_STATES],
      production_invitation_mode_override_check: [...INVITATION_MODES],
      event_type_default_invitation_mode_check: [...INVITATION_MODES],
      event_status_check: [...EVENT_STATUSES],
      event_invitation_mode_override_check: [...INVITATION_MODES],
    });
  });

  dbTest('weights read back as exact decimal strings', async ({ freshDb }) => {
    const { app } = await seeded(freshDb);
    const rows = await asApp(app, ORG_A, (db) =>
      db
        .select({ id: schema.event.id, weight: schema.event.weightOverride })
        .from(schema.event)
        .where(eq(schema.event.id, E.winter.retreat)),
    );
    expect(rows).toEqual([{ id: E.winter.retreat, weight: '2.00' }]);
  });
});

describe('effectiveWeight()', () => {
  dbTest(
    "is the override when set, including 0, and else the type's default, as an exact decimal string",
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const weights = await asApp(app, ORG_A, async (db) => {
        await db
          .update(schema.event)
          .set({ weightOverride: '0' })
          .where(eq(schema.event.id, E.winter.rehearsal4));
        await db
          .update(schema.eventType)
          .set({ defaultWeight: '2' })
          .where(eq(schema.eventType.id, T.concert));
        const e = alias(schema.event, 'e');
        const t = alias(schema.eventType, 't');
        const rows = await db
          .select({ id: e.id, weight: effectiveWeight(e, t) })
          .from(e)
          .innerJoin(t, and(eq(t.orgId, e.orgId), eq(t.id, e.eventTypeId)))
          .where(
            inArray(e.id, [
              E.winter.rehearsal1,
              E.winter.retreat,
              E.winter.rehearsal4,
              E.winter.concert,
              E.social,
            ]),
          );
        return Object.fromEntries(rows.map((r) => [r.id, r.weight]));
      });
      expect(weights).toEqual({
        [E.winter.rehearsal1]: '1.00',
        [E.winter.retreat]: '2.00',
        [E.winter.rehearsal4]: '0.00',
        [E.winter.concert]: '2.00',
        [E.social]: '0.00',
      });
    },
  );
});

describe('effectiveInvitationMode()', () => {
  dbTest(
    'agrees with the TypeScript one for every combination, standalone events included',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const eventModes = [null, 'must_attend'] as const;
      // The winter production has no override; the gig gets one; null is standalone.
      const productions = [P.winter, P.gig, null] as const;
      const types = [T.rehearsal, T.board] as const;
      const combos = eventModes.flatMap((mode) =>
        productions.flatMap((productionId) =>
          types.map((eventTypeId) => ({ mode, productionId, eventTypeId })),
        ),
      );
      const ids = combos.map(
        (_, i) =>
          `01920000-0000-7000-8000-000000000b${(0xa0 + i).toString(16)}`,
      );
      const rows = await asApp(app, ORG_A, async (db) => {
        await db
          .update(schema.production)
          .set({ invitationModeOverride: 'may_apply' })
          .where(eq(schema.production.id, P.gig));
        for (const [i, combo] of combos.entries()) {
          await db.insert(schema.event).values({
            orgId: ORG_A,
            id: ids[i] ?? '',
            productionId: combo.productionId,
            eventTypeId: combo.eventTypeId,
            title: 'Synthetic',
            startsAt: Temporal.Instant.from('2027-02-01T00:00:00Z'),
            endsAt: Temporal.Instant.from('2027-02-01T02:00:00Z'),
            timeZone: 'America/New_York',
            status: 'scheduled',
            invitationModeOverride: combo.mode,
          });
        }
        const e = alias(schema.event, 'e');
        const p = alias(schema.production, 'p');
        const t = alias(schema.eventType, 't');
        return db
          .select({
            id: e.id,
            eventMode: e.invitationModeOverride,
            productionId: e.productionId,
            productionMode: p.invitationModeOverride,
            typeMode: t.defaultInvitationMode,
            effective: effectiveInvitationMode(e, p, t),
          })
          .from(e)
          .leftJoin(p, and(eq(p.orgId, e.orgId), eq(p.id, e.productionId)))
          .innerJoin(t, and(eq(t.orgId, e.orgId), eq(t.id, e.eventTypeId)))
          .where(inArray(e.id, ids));
      });
      expect(rows).toHaveLength(12);
      const byId = new Map(rows.map((r) => [r.id, r]));
      for (const [i, combo] of combos.entries()) {
        const row = byId.get(ids[i] ?? '');
        const expected =
          combo.mode ??
          (combo.productionId === P.gig
            ? 'may_apply'
            : combo.eventTypeId === T.rehearsal
              ? 'rsvp'
              : 'calendar_only');
        const ts = effectiveInvitationModeTs({
          event: { invitationModeOverride: combo.mode },
          production:
            row?.productionId == null
              ? null
              : {
                  invitationModeOverride:
                    row.productionMode as InvitationMode | null,
                },
          eventType: {
            defaultInvitationMode: (row?.typeMode ?? '') as InvitationMode,
          },
        });
        expect([row?.effective, ts], JSON.stringify(combo)).toEqual([
          expected,
          expected,
        ]);
      }
    },
  );
});

interface Edge {
  production_id: string;
  event_id: string;
  starts_at: string;
  ends_at: string;
}

describe('production spans, anchors, and first events', () => {
  /** Each builder's rows, keyed by production, as the app with org A as the tenant. */
  const read = (
    app: Client,
    setup?: (db: NodePgDatabase<typeof schema>) => Promise<unknown>,
  ) =>
    asApp(app, ORG_A, async (db) => {
      await setup?.(db);
      const query = async <R extends { production_id: string }>(
        from: ReturnType<typeof productionSpans>,
      ) => {
        const { rows } = await db.execute<R>(
          sql`select s.* from ${from} s order by s.production_id`,
        );
        return Object.fromEntries(rows.map((r) => [r.production_id, r]));
      };
      return {
        spans: await query<Omit<Edge, 'event_id'>>(productionSpans()),
        anchors: await query<Edge>(productionAnchors()),
        firsts: await query<Edge>(productionFirstEvents()),
      };
    });

  const at = (value: string) => decodeInstant(value).toString();
  const edge = (r: Edge | undefined) =>
    r && { eventId: r.event_id, startsAt: at(r.starts_at) };

  const byId = (eventId: string) => {
    const row = SYNTHETIC_EVENTS.find((e) => e.id === eventId);
    if (!row) throw new Error(`no fixture event ${eventId}`);
    return row;
  };

  dbTest(
    "span: the min start and max end over all a production's events, cancelled and all-day ones included",
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const { spans } = await read(app, (db) =>
        // An all-day, cancelled event after the concert extends the span.
        db.insert(schema.event).values({
          orgId: ORG_A,
          id: NEW_ID,
          productionId: P.winter,
          eventTypeId: T.social,
          title: 'Synthetic',
          startsAt: Temporal.Instant.from('2026-12-12T05:00:00Z'),
          endsAt: Temporal.Instant.from('2026-12-13T05:00:00Z'),
          timeZone: 'America/New_York',
          allDay: true,
          startDate: Temporal.PlainDate.from('2026-12-12'),
          endDate: Temporal.PlainDate.from('2026-12-12'),
          status: 'cancelled',
        }),
      );
      expect(Object.keys(spans).sort()).toEqual(
        [P.spring, P.winter, P.gig].sort(),
      );
      const span = (id: string) => {
        const s = spans[id];
        return s && { startsAt: at(s.starts_at), endsAt: at(s.ends_at) };
      };
      // From the cancelled first rehearsal to the end of the cancelled all-day event.
      expect(span(P.winter)).toEqual({
        startsAt: byId(E.winter.cancelledRehearsal).startsAt.toString(),
        endsAt: '2026-12-13T05:00:00Z',
      });
      expect(span(P.spring)).toEqual({
        startsAt: byId(E.spring.rehearsal1).startsAt.toString(),
        endsAt: byId(E.spring.concert).endsAt.toString(),
      });
    },
  );

  dbTest(
    'span, anchor, and first event: a production with no events has no row',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const result = await read(app, (db) =>
        db.insert(schema.production).values({
          orgId: ORG_A,
          id: NEW_ID,
          ensembleId: ORG_A_ENSEMBLES.chorus,
          seasonId: ORG_A_SEASONS['2026-27'],
          name: 'Synthetic',
          state: 'proposed',
        }),
      );
      for (const rows of Object.values(result)) {
        expect(rows[NEW_ID]).toBeUndefined();
      }
    },
  );

  dbTest(
    'anchor: the last non-cancelled event; a polling gig counts; a cancelled final concert falls back',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const before = await read(app);
      expect(edge(before.anchors[P.winter])).toEqual({
        eventId: E.winter.concert,
        startsAt: byId(E.winter.concert).startsAt.toString(),
      });
      expect(edge(before.anchors[P.gig])?.eventId).toBe(E.gig.second);
      expect(edge(before.anchors[P.spring])?.eventId).toBe(E.spring.concert);
      expect(before.anchors[P.winter]?.ends_at).toBeDefined();

      const after = await read(app, (db) =>
        db
          .update(schema.event)
          .set({ status: 'cancelled' })
          .where(eq(schema.event.id, E.winter.concert)),
      );
      expect(edge(after.anchors[P.winter])?.eventId).toBe(E.winter.rehearsal4);
    },
  );

  dbTest(
    'first event: the first non-cancelled event, skipping a cancelled first rehearsal',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const { firsts } = await read(app);
      expect(edge(firsts[P.winter])).toEqual({
        eventId: E.winter.rehearsal1,
        startsAt: byId(E.winter.rehearsal1).startsAt.toString(),
      });
      expect(edge(firsts[P.gig])?.eventId).toBe(E.gig.first);
      expect(edge(firsts[P.spring])?.eventId).toBe(E.spring.rehearsal1);
    },
  );

  dbTest(
    'anchor and first event: ties on starts_at are broken by id',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const low = '01920000-0000-7000-8000-000000000a40';
      const high = '01920000-0000-7000-8000-000000000ae2';
      const { anchors, firsts } = await read(app, async (db) => {
        // Two events at the gig's last start, and two at its first.
        for (const [id, source] of [
          [high, E.gig.second],
          [low, E.gig.first],
        ] as const) {
          const row = byId(source);
          await db.insert(schema.event).values({ ...row, id, custom: {} });
        }
      });
      expect(edge(anchors[P.gig])?.eventId).toBe(
        [E.gig.second, high].sort().at(-1),
      );
      expect(edge(firsts[P.gig])?.eventId).toBe([E.gig.first, low].sort()[0]);
    },
  );

  dbTest(
    'anchor and first event: a production whose events are all cancelled has no row',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const { spans, anchors, firsts } = await read(app, (db) =>
        db
          .update(schema.event)
          .set({ status: 'cancelled' })
          .where(eq(schema.event.productionId, P.gig)),
      );
      expect(spans[P.gig]).toBeDefined();
      expect(anchors[P.gig]).toBeUndefined();
      expect(firsts[P.gig]).toBeUndefined();
    },
  );
});

describe('seedSchedule()', () => {
  dbTest('is idempotent, and writes what it exports', async ({ freshDb }) => {
    const migrator = await freshDb.migrator();
    await seedSchedule(migrator);
    await seedSchedule(migrator);
    const db = drizzle({ client: migrator, schema });
    for (const orgId of [ORG_A, ORG_B]) {
      const own = <R extends { orgId: string; id: string }>(
        rows: readonly R[],
      ) =>
        rows
          .filter((row) => row.orgId === orgId)
          .sort((a, b) => (a.id < b.id ? -1 : 1));
      const read = await asTenant(migrator, orgId, async () => ({
        eventTypes: await db
          .select()
          .from(schema.eventType)
          .orderBy(schema.eventType.id),
        productions: await db
          .select()
          .from(schema.production)
          .orderBy(schema.production.id),
        events: await db.select().from(schema.event).orderBy(schema.event.id),
      }));
      expect(read.eventTypes).toEqual(own(SYNTHETIC_EVENT_TYPES));
      expect(read.productions).toEqual(own(SYNTHETIC_PRODUCTIONS));
      expect(read.events).toEqual(own(SYNTHETIC_EVENTS));
    }
  });

  test('the all-day fixture is where allDayRange() puts it', () => {
    const row = SYNTHETIC_EVENTS.find((e) => e.id === E.winter.allDay);
    expect(row?.startDate && row.endDate).toBeTruthy();
    const range = allDayRange(
      row?.startDate ?? Temporal.PlainDate.from('1970-01-01'),
      row?.endDate ?? Temporal.PlainDate.from('1970-01-01'),
      row?.timeZone ?? '',
    );
    expect([row?.startsAt.toString(), row?.endsAt.toString()]).toEqual([
      range.from.toString(),
      range.to.toString(),
    ]);
  });

  test('every org-A main production has four rehearsals (one a weighted retreat) and a concert', () => {
    for (const productionId of [
      P.spring,
      P.winter,
      ORG_B_PRODUCTIONS.spring,
      ORG_B_PRODUCTIONS.winter,
    ]) {
      const events = SYNTHETIC_EVENTS.filter(
        (e) => e.productionId === productionId && e.status === 'scheduled',
      );
      const rehearsals = events.filter((e) =>
        [T.rehearsal, ORG_B_EVENT_TYPES.rehearsal].includes(e.eventTypeId),
      );
      expect(rehearsals.filter((e) => !e.allDay)).toHaveLength(4);
      expect(
        rehearsals.filter(
          (e) => e.title === 'Synthetic retreat' && e.weightOverride === '2.00',
        ),
      ).toHaveLength(1);
      expect(
        events.filter((e) =>
          [T.concert, ORG_B_EVENT_TYPES.concert].includes(e.eventTypeId),
        ),
      ).toHaveLength(1);
    }
  });
});
