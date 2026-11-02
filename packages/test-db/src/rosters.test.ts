// Rosters (#33): the tables' coverage, isolation, and constraints, invariant 1's composite foreign
// keys, invariants 3 and 42 for roster_entry, invariant 11 and the override cascades, the effective
// roster status and effective section builders, and `seedRosters()`.
import { Temporal } from '@tactus/clock';
import {
  checkAuditCoverage,
  checkRlsCoverage,
  checkSchema,
  checkTimeRangeCoverage,
  effectiveRosterCategory,
  effectiveRosterStatuses,
  effectiveSection,
  effectiveSections,
  eventSections,
  rosterEntriesAt,
  schema,
  setSessionContext,
} from '@tactus/db';
import { OVERRIDE_CATEGORIES, ROSTER_CATEGORIES } from '@tactus/domain';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Client } from 'pg';
import { describe, expect } from 'vitest';
import {
  asTenant,
  ORG_A,
  ORG_A_ENSEMBLES,
  ORG_A_EVENTS,
  ORG_A_PEOPLE,
  ORG_A_PRODUCTIONS,
  ORG_A_ROSTER_STATES,
  ORG_A_SECTIONS,
  ORG_B,
  ORG_B_ENSEMBLES,
  ORG_B_EVENTS,
  ORG_B_PEOPLE,
  ORG_B_PRODUCTIONS,
  ORG_B_ROSTER_STATES,
  ORG_B_SECTIONS,
  seedRosters,
  seedSchedule,
  SPRING_ROSTER_CHANGE,
  SYNTHETIC_ACTOR,
  SYNTHETIC_EVENTS,
  SYNTHETIC_NOW,
  SYNTHETIC_PRODUCTIONS,
  SYNTHETIC_REQUEST_ID,
  SYNTHETIC_ROSTER_ENTRIES,
  SYNTHETIC_ROSTER_EVENT_OVERRIDES,
  SYNTHETIC_ROSTER_STATES,
  SYNTHETIC_SECTION_OVERRIDES,
} from './fixtures/index.ts';
import { dbTest, describeNoOverlap, type FreshDb } from './index.ts';

const FOREIGN_KEY_VIOLATION = '23503';
const NOT_NULL_VIOLATION = '23502';
const CHECK_VIOLATION = '23514';
const EXCLUSION_VIOLATION = '23P01';

const ROSTER_TABLES = [
  'production_section_override',
  'roster_entry',
  'roster_event_override',
  'roster_state_def',
] as const;

const [A_LIN, A_ALTO, A_TENOR, A_BASS] = ORG_A_PEOPLE.map((p) => p.id) as [
  string,
  string,
  string,
  string,
];
const [B_LIN, B_SOPRANO] = ORG_B_PEOPLE.map((p) => p.id) as [string, string];
const NEW_ID = '01920000-0000-7000-8000-0000000014f1';
const NEW_ID_2 = '01920000-0000-7000-8000-0000000014f2';
const P = ORG_A_PRODUCTIONS;
const E = ORG_A_EVENTS;
const S = ORG_A_SECTIONS;
const A = ORG_A_ROSTER_STATES;
const ORG_A_PEOPLE_IDS = [A_LIN, A_ALTO, A_TENOR, A_BASS];
const ORG_A_EVENT_IDS = SYNTHETIC_EVENTS.filter((e) => e.orgId === ORG_A).map(
  (e) => e.id,
);

async function seeded(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  await seedRosters(migrator);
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

/** Runs `text` as the app in a rolled-back transaction and returns its error, if any. */
async function errorOf(
  app: Client,
  orgId: string,
  text: string,
  params: unknown[] = [],
): Promise<PgError | undefined> {
  return asApp(app, orgId, () =>
    app.query(text, params).then(
      () => undefined,
      (error: unknown) => error as PgError,
    ),
  );
}

/** Runs `text` as the migrator with `orgId` as the tenant, and commits. */
const write = (
  migrator: Client,
  text: string,
  params: unknown[] = [],
  orgId = ORG_A,
) => asTenant(migrator, orgId, () => migrator.query(text, params));

type Statement = [string, unknown[]];

const insertEntry = (
  orgId: string,
  id: string,
  orgPersonId: string,
  productionId: string,
  stateId: string,
  range = '[2027-01-01 00:00:00+00,)',
): Statement => [
  `insert into roster_entry (org_id, id, org_person_id, production_id, roster_state_def_id, valid_during)
   values ($1, $2, $3, $4, $5, $6::tstzrange)`,
  [orgId, id, orgPersonId, productionId, stateId, range],
];

const insertEventOverride = (
  orgId: string,
  id: string,
  orgPersonId: string,
  eventId: string,
  productionId: string,
  category = 'on_roster',
): Statement => [
  `insert into roster_event_override (org_id, id, org_person_id, event_id, production_id, category)
   values ($1, $2, $3, $4, $5, $6)`,
  [orgId, id, orgPersonId, eventId, productionId, category],
];

const insertSectionOverride = (
  orgId: string,
  id: string,
  orgPersonId: string,
  productionId: string,
  ensembleId: string,
  sectionId: string,
): Statement => [
  `insert into production_section_override (org_id, id, org_person_id, production_id, ensemble_id, section_id)
   values ($1, $2, $3, $4, $5, $6)`,
  [orgId, id, orgPersonId, productionId, ensembleId, sectionId],
];

const listed = (definition: string) =>
  [...definition.matchAll(/'((?:[^']|'')*)'::text/g)].map((m) =>
    (m[1] ?? '').replaceAll("''", "'"),
  );

describe('the roster tables', () => {
  dbTest(
    'conform to the schema conventions, and are forced, audited, and covered on the migrated template',
    async ({ db }) => {
      expect(checkSchema(schema)).toEqual([]);
      expect(await checkRlsCoverage(db)).toEqual([]);
      expect(await checkAuditCoverage(db)).toEqual([]);
      expect(await checkTimeRangeCoverage(db)).toEqual([]);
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
        [[...ROSTER_TABLES]],
      );
      const audited = ['audit', 'audit_no_truncate'];
      expect(rows).toEqual([
        {
          table: 'production_section_override',
          forced: true,
          triggers: audited,
        },
        {
          table: 'roster_entry',
          forced: true,
          triggers: [...audited, 'fact_guard'],
        },
        { table: 'roster_event_override', forced: true, triggers: audited },
        { table: 'roster_state_def', forced: true, triggers: audited },
      ]);
    },
  );

  dbTest(
    "with org A's tenant set, select * returns only org A's rows",
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      for (const table of ROSTER_TABLES) {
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
      const cases: [string, Statement][] = [
        [
          "an entry for org B's person",
          insertEntry(ORG_A, NEW_ID, B_LIN, P.winter, A.yes),
        ],
        [
          "an entry on org B's production",
          insertEntry(ORG_A, NEW_ID, A_BASS, ORG_B_PRODUCTIONS.winter, A.yes),
        ],
        [
          "an entry in org B's roster state",
          insertEntry(ORG_A, NEW_ID, A_BASS, P.winter, ORG_B_ROSTER_STATES.yes),
        ],
        [
          "an event override for org B's person",
          insertEventOverride(
            ORG_A,
            NEW_ID,
            B_LIN,
            E.winter.rehearsal1,
            P.winter,
          ),
        ],
        [
          "an event override on org B's event",
          insertEventOverride(
            ORG_A,
            NEW_ID,
            A_BASS,
            ORG_B_EVENTS.winter.rehearsal1,
            ORG_B_PRODUCTIONS.winter,
          ),
        ],
        [
          "a section override for org B's person",
          insertSectionOverride(
            ORG_A,
            NEW_ID,
            B_SOPRANO,
            P.winter,
            ORG_A_ENSEMBLES.chorus,
            S.s1,
          ),
        ],
        [
          "a section override in org B's production",
          insertSectionOverride(
            ORG_A,
            NEW_ID,
            A_BASS,
            ORG_B_PRODUCTIONS.winter,
            ORG_B_ENSEMBLES.chorus,
            ORG_B_SECTIONS.s1,
          ),
        ],
        [
          "a section override to org B's section",
          insertSectionOverride(
            ORG_A,
            NEW_ID,
            A_BASS,
            P.winter,
            ORG_A_ENSEMBLES.chorus,
            ORG_B_SECTIONS.s1,
          ),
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
    'the checks: lower-case hex colors, the category lists; names are unique per org',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const insertState = (name: string, color: string, category: string) =>
        errorOf(
          app,
          ORG_A,
          `insert into roster_state_def (org_id, id, name, color, sort_order, category)
           values ($1, $2, $3, $4, 9, $5)`,
          [ORG_A, NEW_ID, name, color, category],
        );
      expect(await insertState('X', '#ABCDEF', 'on_roster')).toEqual(
        expect.objectContaining({
          code: CHECK_VIOLATION,
          constraint: 'roster_state_def_color_check',
        }),
      );
      expect(await insertState('X', '#abcdef', 'maybe')).toEqual(
        expect.objectContaining({
          code: CHECK_VIOLATION,
          constraint: 'roster_state_def_category_check',
        }),
      );
      expect(await insertState('Yes', '#abcdef', 'on_roster')).toEqual(
        expect.objectContaining({ code: '23505' }),
      );
      // Another org may use the same name.
      expect(
        await errorOf(
          app,
          ORG_B,
          `insert into roster_state_def (org_id, id, name, color, sort_order, category)
           values ($1, $2, 'Waitlist', '#abcdef', 9, 'candidate')`,
          [ORG_B, NEW_ID],
        ),
      ).toBeUndefined();
    },
  );

  dbTest('each list check allows exactly its domain list', async ({ db }) => {
    const { rows } = await db.query<{ name: string; definition: string }>(
      `select k.conname as name, pg_get_constraintdef(k.oid) as definition
         from pg_constraint k
         where k.conrelid = any(array['public.roster_state_def'::regclass,
                                      'public.roster_event_override'::regclass])
           and k.contype = 'c' and k.conname like '%category_check'`,
    );
    expect(
      Object.fromEntries(
        rows.map(({ name, definition }) => [name, listed(definition)]),
      ),
    ).toEqual({
      roster_state_def_category_check: [...ROSTER_CATEGORIES],
      roster_event_override_category_check: [...OVERRIDE_CATEGORIES],
    });
  });

  dbTest(
    'seedRosters() writes every fixture row and is idempotent',
    async ({ freshDb }) => {
      const { migrator } = await seeded(freshDb);
      await seedRosters(migrator);
      const count = async (table: string, orgId: string) =>
        asTenant(migrator, orgId, async () => {
          const { rows } = await migrator.query<{ n: number }>(
            `select count(*)::int as n from ${table}`,
          );
          return rows[0]?.n;
        });
      const fixtures: [string, readonly { orgId: string }[]][] = [
        ['roster_state_def', SYNTHETIC_ROSTER_STATES],
        ['roster_entry', SYNTHETIC_ROSTER_ENTRIES],
        ['roster_event_override', SYNTHETIC_ROSTER_EVENT_OVERRIDES],
        ['production_section_override', SYNTHETIC_SECTION_OVERRIDES],
      ];
      for (const [table, rows] of fixtures) {
        for (const orgId of [ORG_A, ORG_B]) {
          expect(await count(table, orgId), `${table} ${orgId}`).toBe(
            rows.filter((r) => r.orgId === orgId).length,
          );
        }
      }
    },
  );
});

describeNoOverlap('roster_entry', {
  table: 'roster_entry',
  async setup(migrator) {
    await seedSchedule(migrator);
    for (const [orgId, rows] of [
      [ORG_A, SYNTHETIC_ROSTER_STATES.filter((r) => r.orgId === ORG_A)],
      [ORG_B, SYNTHETIC_ROSTER_STATES.filter((r) => r.orgId === ORG_B)],
    ] as const) {
      await asTenant(migrator, orgId, () =>
        drizzle({ client: migrator })
          .insert(schema.rosterStateDef)
          .values(rows),
      );
    }
  },
  keys: [
    { org_person_id: A_ALTO, production_id: P.winter },
    { org_person_id: A_TENOR, production_id: P.winter },
  ],
  otherOrgKey: {
    org_person_id: B_LIN,
    production_id: ORG_B_PRODUCTIONS.winter,
  },
  async insert(app, row) {
    await drizzle({ client: app })
      .insert(schema.rosterEntry)
      .values({
        orgId: row.orgId,
        id: row.id,
        orgPersonId: row.key['org_person_id'] as string,
        productionId: row.key['production_id'] as string,
        rosterStateDefId: row.orgId === ORG_A ? A.yes : ORG_B_ROSTER_STATES.yes,
        validDuring: row.validDuring,
      });
  },
  otherColumn: { name: 'roster_state_def_id', value: A.no },
});

describe('roster entries', () => {
  dbTest(
    'invariant 3: overlap for one (person, production) fails with 23P01; adjacent ranges and other productions succeed',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const run = (statements: Statement[]) =>
        asApp(app, ORG_A, async () => {
          for (const [text, params] of statements) {
            await app.query(text, params);
          }
        }).then(
          () => undefined,
          (error: unknown) => (error as PgError).code,
        );
      const bass = (id: string, productionId: string, range: string) =>
        insertEntry(ORG_A, id, A_BASS, productionId, A.yes, range);
      expect(
        await run([
          bass(
            NEW_ID,
            P.winter,
            '[2026-11-01 00:00:00+00,2026-11-20 00:00:00+00)',
          ),
          bass(NEW_ID_2, P.winter, '[2026-11-19 00:00:00+00,)'),
        ]),
      ).toBe(EXCLUSION_VIOLATION);
      expect(
        await run([
          bass(
            NEW_ID,
            P.winter,
            '[2026-11-01 00:00:00+00,2026-11-20 00:00:00+00)',
          ),
          bass(NEW_ID_2, P.winter, '[2026-11-20 00:00:00+00,)'),
        ]),
      ).toBeUndefined();
      expect(
        await run([
          bass(NEW_ID, P.winter, '[2026-11-01 00:00:00+00,)'),
          bass(NEW_ID_2, P.gig, '[2026-11-01 00:00:00+00,)'),
        ]),
      ).toBeUndefined();
    },
  );

  dbTest(
    'rosterEntriesAt() returns the entries active at an instant, with their category',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const at = (instant: Temporal.Instant) =>
        asApp(app, ORG_A, async (db) => {
          const { rows } = await db.execute<{
            org_person_id: string;
            roster_state_def_id: string;
            category: string;
          }>(
            sql`select r.org_person_id, r.roster_state_def_id, r.category
                from ${rosterEntriesAt(instant)} r where r.production_id = ${P.winter}
                order by r.org_person_id`,
          );
          return rows;
        });
      expect(await at(Temporal.Instant.from('2026-11-10T00:00:00Z'))).toEqual([
        {
          org_person_id: A_LIN,
          roster_state_def_id: A.yes,
          category: 'on_roster',
        },
        {
          org_person_id: A_ALTO,
          roster_state_def_id: A.partial,
          category: 'on_roster',
        },
        {
          org_person_id: A_TENOR,
          roster_state_def_id: A.maybe,
          category: 'candidate',
        },
      ]);
      expect(
        (await at(Temporal.Instant.from('2026-11-17T00:00:00Z'))).find(
          (r) => r.org_person_id === A_TENOR,
        ),
      ).toEqual({
        org_person_id: A_TENOR,
        roster_state_def_id: A.yes,
        category: 'on_roster',
      });
      expect(await at(Temporal.Instant.from('2026-08-01T00:00:00Z'))).toEqual(
        [],
      );
    },
  );
});

describe('invariant 11 and override integrity', () => {
  dbTest(
    'a section override whose section is in another ensemble fails with 23503',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const [text, params] = insertSectionOverride(
        ORG_A,
        NEW_ID,
        A_ALTO,
        P.winter,
        ORG_A_ENSEMBLES.chorus,
        S.upper,
      );
      expect(await errorOf(app, ORG_A, text, params)).toEqual(
        expect.objectContaining({
          code: FOREIGN_KEY_VIOLATION,
          constraint: 'production_section_override_section_fkey',
        }),
      );
      // Claiming the section's own ensemble doesn't help: that isn't the production's.
      const [text2, params2] = insertSectionOverride(
        ORG_A,
        NEW_ID,
        A_ALTO,
        P.winter,
        ORG_A_ENSEMBLES.chamber,
        S.upper,
      );
      expect(await errorOf(app, ORG_A, text2, params2)).toEqual(
        expect.objectContaining({
          code: FOREIGN_KEY_VIOLATION,
          constraint: 'production_section_override_production_fkey',
        }),
      );
    },
  );

  dbTest(
    "changing a production's ensemble fails with 23503 while it has a section override, and succeeds without one",
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const move = (productionId: string) =>
        errorOf(
          app,
          ORG_A,
          'update production set ensemble_id = $2 where id = $1',
          [productionId, ORG_A_ENSEMBLES.chamber],
        );
      expect(await move(P.winter)).toEqual(
        expect.objectContaining({
          code: FOREIGN_KEY_VIOLATION,
          constraint: 'production_section_override_section_fkey',
        }),
      );
      expect(await move(P.gig)).toBeUndefined();
    },
  );

  dbTest(
    'an event override on a standalone event fails with 23503; a candidate override fails with 23514',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const standalone = insertEventOverride(
        ORG_A,
        NEW_ID,
        A_LIN,
        E.social,
        P.winter,
      );
      expect((await errorOf(app, ORG_A, ...standalone))?.code).toBe(
        FOREIGN_KEY_VIOLATION,
      );
      // Naming another production than the event's fails the same way.
      const mismatched = insertEventOverride(
        ORG_A,
        NEW_ID,
        A_LIN,
        E.winter.rehearsal1,
        P.gig,
      );
      expect((await errorOf(app, ORG_A, ...mismatched))?.code).toBe(
        FOREIGN_KEY_VIOLATION,
      );
      const candidate = insertEventOverride(
        ORG_A,
        NEW_ID,
        A_LIN,
        E.winter.rehearsal1,
        P.winter,
        'candidate',
      );
      expect(await errorOf(app, ORG_A, ...candidate)).toEqual(
        expect.objectContaining({
          code: CHECK_VIOLATION,
          constraint: 'roster_event_override_category_check',
        }),
      );
      expect(
        await errorOf(
          app,
          ORG_A,
          ...insertEventOverride(
            ORG_A,
            NEW_ID,
            A_ALTO,
            E.winter.rehearsal2,
            P.winter,
          ),
        ),
      ).toEqual(expect.objectContaining({ code: '23505' }));
    },
  );

  dbTest(
    'moving an event to another production carries its overrides along, and they still apply; making it standalone fails with 23502',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      expect(
        await errorOf(
          app,
          ORG_A,
          'update event set production_id = null where id = $1',
          [E.winter.rehearsal2],
        ),
      ).toEqual(expect.objectContaining({ code: NOT_NULL_VIOLATION }));
      const rows = await asApp(app, ORG_A, async (db) => {
        await db.execute(
          sql`update event set production_id = ${P.gig} where id = ${E.winter.rehearsal2}`,
        );
        const { rows: overrides } = await db.execute<{ production_id: string }>(
          sql`select production_id from roster_event_override where event_id = ${E.winter.rehearsal2}`,
        );
        const { rows: statuses } = await db.execute<{
          org_person_id: string;
          category: string;
          source: string;
        }>(
          sql`select s.org_person_id, s.category, s.source
              from ${effectiveRosterStatuses({ eventId: E.winter.rehearsal2 })} s
              where s.org_person_id = ${A_ALTO}`,
        );
        // The cascade is audited like any write, as the session's role (invariant 39).
        const { rows: audit } = await db.execute<{
          op: string;
          changed_columns: string[];
          db_role: string;
        }>(
          sql`select op, changed_columns, db_role from audit_log
              where table_name = 'roster_event_override'
                and xact_id = pg_current_xact_id()::text::bigint`,
        );
        return { overrides, statuses, audit };
      });
      expect(rows.overrides).toEqual([{ production_id: P.gig }]);
      // The override applies on the gig, where the alto is a Maybe.
      expect(rows.statuses).toEqual([
        { org_person_id: A_ALTO, category: 'off_roster', source: 'override' },
      ]);
      expect(rows.audit).toEqual([
        {
          op: 'update',
          changed_columns: ['production_id'],
          db_role: 'tactus_app',
        },
      ]);
    },
  );
});

type Status = {
  category: string;
  source: string;
  roster_state_def_id: string | null;
} | null;

/** Every org A `(person, event)` pair's status, from the set builder and from the scalar one. */
async function statuses(
  app: Client,
  at?: Temporal.Instant,
): Promise<{
  set: Map<string, Status>;
  scalar: Map<string, string | null>;
}> {
  return asApp(app, ORG_A, async (db) => {
    const { rows } = await db.execute<{
      org_person_id: string;
      event_id: string;
      category: string;
      source: string;
      roster_state_def_id: string | null;
    }>(
      sql`select s.org_person_id, s.event_id, s.category, s.source, s.roster_state_def_id
          from ${effectiveRosterStatuses(at === undefined ? {} : { at })} s`,
    );
    const set = new Map<string, Status>(
      rows.map((r) => [
        `${r.org_person_id} ${r.event_id}`,
        {
          category: r.category,
          source: r.source,
          roster_state_def_id: r.roster_state_def_id,
        },
      ]),
    );
    const scalar = new Map<string, string | null>();
    for (const person of ORG_A_PEOPLE_IDS) {
      for (const eventId of ORG_A_EVENT_IDS) {
        const {
          rows: [row],
        } = await db.execute<{ category: string | null }>(
          sql`select ${effectiveRosterCategory(person, eventId, at)} as category`,
        );
        scalar.set(`${person} ${eventId}`, row?.category ?? null);
      }
    }
    return { set, scalar };
  });
}

const key = (person: string, eventId: string) => `${person} ${eventId}`;

describe('effective roster status', () => {
  dbTest(
    'override, else entry; no row with neither, and none for standalone events',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const { set, scalar } = await statuses(app);
      const cases: [string, string, string, Status][] = [
        [
          'an entry with no override',
          A_LIN,
          E.winter.rehearsal1,
          {
            category: 'on_roster',
            source: 'entry',
            roster_state_def_id: A.yes,
          },
        ],
        [
          'an on-roster (Partial) entry with an off-roster override',
          A_ALTO,
          E.winter.rehearsal2,
          {
            category: 'off_roster',
            source: 'override',
            roster_state_def_id: A.partial,
          },
        ],
        [
          'the same entry without the override',
          A_ALTO,
          E.winter.rehearsal1,
          {
            category: 'on_roster',
            source: 'entry',
            roster_state_def_id: A.partial,
          },
        ],
        [
          'a candidate entry with an on-roster override',
          A_ALTO,
          E.gig.first,
          {
            category: 'on_roster',
            source: 'override',
            roster_state_def_id: A.maybe,
          },
        ],
        [
          'the same candidate entry without one',
          A_ALTO,
          E.gig.second,
          {
            category: 'candidate',
            source: 'entry',
            roster_state_def_id: A.maybe,
          },
        ],
        [
          'an off-roster entry',
          A_TENOR,
          E.gig.first,
          {
            category: 'off_roster',
            source: 'entry',
            roster_state_def_id: A.no,
          },
        ],
        [
          'an override with no entry',
          A_BASS,
          E.winter.concert,
          {
            category: 'on_roster',
            source: 'override',
            roster_state_def_id: null,
          },
        ],
        ['neither', A_BASS, E.winter.rehearsal1, null],
        ['neither, on the gig', A_BASS, E.gig.second, null],
        ['a standalone event', A_LIN, E.social, null],
      ];
      for (const [label, person, eventId, expected] of cases) {
        expect(set.get(key(person, eventId)) ?? null, label).toEqual(expected);
        expect(scalar.get(key(person, eventId)), label).toBe(
          expected?.category ?? null,
        );
      }
      expect(
        [...set.keys()].filter((k) => k.endsWith(E.social)),
        'no rows for a standalone event',
      ).toEqual([]);
    },
  );

  dbTest(
    "by default each event's status is as of its start",
    async ({ freshDb }) => {
      const { migrator, app } = await seeded(freshDb);
      const before = await statuses(app);
      // The tenor moved from Maybe to Yes between winter rehearsals 1 and 2.
      expect(before.scalar.get(key(A_TENOR, E.winter.rehearsal1))).toBe(
        'candidate',
      );
      expect(before.scalar.get(key(A_TENOR, E.winter.rehearsal2))).toBe(
        'on_roster',
      );
      expect(before.scalar.get(key(A_TENOR, E.winter.concert))).toBe(
        'on_roster',
      );
      // The bass, likewise in spring.
      expect(before.scalar.get(key(A_BASS, E.spring.rehearsal1))).toBe(
        'candidate',
      );
      expect(before.scalar.get(key(A_BASS, E.spring.rehearsal2))).toBe(
        'on_roster',
      );
      // Someone added to the spring roster after rehearsal 1 isn't expected at it.
      await write(
        migrator,
        'delete from roster_entry where org_person_id = $1 and production_id = $2',
        [A_ALTO, P.spring],
      );
      await write(
        migrator,
        ...insertEntry(
          ORG_A,
          NEW_ID,
          A_ALTO,
          P.spring,
          A.yes,
          `[${SPRING_ROSTER_CHANGE.toString()},)`,
        ),
      );
      const after = await statuses(app);
      expect(after.scalar.get(key(A_ALTO, E.spring.rehearsal1))).toBeNull();
      expect(after.set.has(key(A_ALTO, E.spring.rehearsal1))).toBe(false);
      expect(after.scalar.get(key(A_ALTO, E.spring.rehearsal2))).toBe(
        'on_roster',
      );
    },
  );

  dbTest(
    'with an explicit instant both forms use it, and the two forms agree on every pair',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const byDefault = await statuses(app);
      const early = await statuses(
        app,
        Temporal.Instant.from('2026-11-01T00:00:00Z'),
      );
      // On 2026-11-01 the tenor was still a Maybe, for every winter event.
      expect(early.scalar.get(key(A_TENOR, E.winter.concert))).toBe(
        'candidate',
      );
      expect(early.set.get(key(A_TENOR, E.winter.concert))?.category).toBe(
        'candidate',
      );
      // And the bass was already Yes in spring, rehearsal 1 included.
      expect(early.scalar.get(key(A_BASS, E.spring.rehearsal1))).toBe(
        'on_roster',
      );
      for (const { set, scalar } of [byDefault, early]) {
        for (const person of ORG_A_PEOPLE_IDS) {
          for (const eventId of ORG_A_EVENT_IDS) {
            expect(scalar.get(key(person, eventId)), key(person, eventId)).toBe(
              set.get(key(person, eventId))?.category ?? null,
            );
          }
        }
      }
    },
  );

  dbTest(
    'the builders compose: one statement with `at` bound to a column expression matches the scalar form per pair',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const at: SQL = sql`ev.starts_at + interval '3 days'`;
      const { composed, perPair } = await asApp(app, ORG_A, async (db) => {
        const { rows: composed } = await db.execute<{
          event_id: string;
          org_person_id: string;
          category: string;
        }>(
          sql`select ev.id as event_id, s.org_person_id, s.category
              from event ev
              join lateral ${effectiveRosterStatuses({ productionId: P.winter, at })} s
                on s.event_id = ev.id
              where ev.production_id = ${P.winter}
              order by 1, 2`,
        );
        const { rows: perPair } = await db.execute<{
          event_id: string;
          org_person_id: string;
          category: string | null;
        }>(
          sql`select ev.id as event_id, op.id as org_person_id,
                ${effectiveRosterCategory(sql`op.id`, sql`ev.id`, at)} as category
              from event ev cross join org_person op
              where ev.production_id = ${P.winter}
              order by 1, 2`,
        );
        return { composed, perPair };
      });
      expect(composed.length).toBeGreaterThan(0);
      expect(composed).toEqual(perPair.filter((r) => r.category !== null));
      // Three days after rehearsal 1 starts, the tenor is already a Yes.
      expect(composed).toContainEqual({
        event_id: E.winter.rehearsal1,
        org_person_id: A_TENOR,
        category: 'on_roster',
      });
    },
  );
});

type SectionRow = { section_id: string; source: string };

/** Every org A production's effective sections, by production then person. */
async function sections(
  app: Client,
  productionIds: string[] = Object.values(P),
): Promise<Record<string, Record<string, SectionRow>>> {
  return asApp(app, ORG_A, async (db) => {
    const result: Record<string, Record<string, SectionRow>> = {};
    for (const productionId of productionIds) {
      const { rows } = await db.execute<{
        org_person_id: string;
        production_id: string;
        section_id: string;
        source: string;
      }>(
        sql`select s.* from ${effectiveSections({ productionId })} s order by s.org_person_id`,
      );
      const byPerson: Record<string, SectionRow> = Object.fromEntries(
        rows.map((r) => {
          expect(r.production_id).toBe(productionId);
          return [
            r.org_person_id,
            { section_id: r.section_id, source: r.source },
          ];
        }),
      );
      result[productionId] = byPerson;
      // The scalar form agrees for every person.
      for (const person of ORG_A_PEOPLE_IDS) {
        const {
          rows: [one],
        } = await db.execute<{ section_id: string | null }>(
          sql`select ${effectiveSection(person, productionId)} as section_id`,
        );
        expect(one?.section_id ?? null).toBe(
          byPerson[person]?.section_id ?? null,
        );
      }
    }
    return result;
  });
}

const anchor = (sectionId: string) => ({
  section_id: sectionId,
  source: 'anchor',
});
const span = (sectionId: string) => ({ section_id: sectionId, source: 'span' });

describe('effective section', () => {
  dbTest(
    'the override wins; otherwise the assignment at the anchor',
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      expect(await sections(app)).toEqual({
        // Lin moved from S1 to S2 at the 2026-27 boundary.
        [P.spring]: {
          [A_LIN]: anchor(S.s1),
          [A_ALTO]: anchor(S.a1),
          [A_TENOR]: anchor(S.t2),
          [A_BASS]: anchor(S.bass),
        },
        [P.winter]: {
          [A_LIN]: anchor(S.s2),
          [A_ALTO]: anchor(S.a1),
          [A_TENOR]: { section_id: S.t1, source: 'override' },
          [A_BASS]: anchor(S.bass),
        },
        // The gig's anchor is its second tentative option.
        [P.gig]: {
          [A_LIN]: anchor(S.s2),
          [A_ALTO]: anchor(S.a1),
          [A_TENOR]: anchor(S.t2),
          [A_BASS]: anchor(S.bass),
        },
      });
    },
  );

  dbTest(
    'a mid-production change gives the section at the concert; joining mid-production gives the joining section',
    async ({ freshDb }) => {
      const { migrator, app } = await seeded(freshDb);
      // The alto moves from A1 to A2 between winter rehearsals.
      await write(
        migrator,
        `update section_assignment set valid_during = tstzrange(lower(valid_during), '2026-11-15 00:00:00+00')
         where org_person_id = $1 and ensemble_id = $2`,
        [A_ALTO, ORG_A_ENSEMBLES.chorus],
      );
      await write(
        migrator,
        `insert into section_assignment (org_id, id, org_person_id, ensemble_id, section_id, valid_during)
         values ($1, $2, $3, $4, $5, '[2026-11-15 00:00:00+00,)')`,
        [ORG_A, NEW_ID, A_ALTO, ORG_A_ENSEMBLES.chorus, S.a2],
      );
      // The bass joins the chorus mid-production, in B1.
      await write(
        migrator,
        'delete from section_assignment where org_person_id = $1 and ensemble_id = $2',
        [A_BASS, ORG_A_ENSEMBLES.chorus],
      );
      await write(
        migrator,
        `insert into section_assignment (org_id, id, org_person_id, ensemble_id, section_id, valid_during)
         values ($1, $2, $3, $4, $5, '[2026-11-15 00:00:00+00,)')`,
        [ORG_A, NEW_ID_2, A_BASS, ORG_A_ENSEMBLES.chorus, S.b1],
      );
      const { [P.winter]: winter } = await sections(app, [P.winter]);
      expect(winter?.[A_ALTO]).toEqual(anchor(S.a2));
      expect(winter?.[A_BASS]).toEqual(anchor(S.b1));
    },
  );

  dbTest(
    'with no assignment at the anchor, the latest-starting one overlapping the span; all-cancelled productions use the span; no events, no row',
    async ({ freshDb }) => {
      const { migrator, app } = await seeded(freshDb);
      // Lin leaves before the winter concert: S2 until 11-12, then S1 until 11-20.
      await write(
        migrator,
        `update section_assignment set valid_during = tstzrange(lower(valid_during), '2026-11-12 00:00:00+00')
         where org_person_id = $1 and ensemble_id = $2 and upper_inf(valid_during)`,
        [A_LIN, ORG_A_ENSEMBLES.chorus],
      );
      await write(
        migrator,
        `insert into section_assignment (org_id, id, org_person_id, ensemble_id, section_id, valid_during)
         values ($1, $2, $3, $4, $5, '[2026-11-12 00:00:00+00,2026-11-20 00:00:00+00)')`,
        [ORG_A, NEW_ID, A_LIN, ORG_A_ENSEMBLES.chorus, S.s1],
      );
      // Every gig option is cancelled, so it has a span but no anchor.
      await write(
        migrator,
        "update event set status = 'cancelled' where production_id = $1",
        [P.gig],
      );
      // A production with no events.
      await write(
        migrator,
        `insert into production (org_id, id, ensemble_id, season_id, name, state)
         values ($1, $2, $3, $4, 'Synthetic Empty', 'proposed')`,
        [
          ORG_A,
          NEW_ID_2,
          ORG_A_ENSEMBLES.chorus,
          SYNTHETIC_PRODUCTIONS.find((p) => p.id === P.winter)?.seasonId,
        ],
      );
      await write(
        migrator,
        ...insertSectionOverride(
          ORG_A,
          '01920000-0000-7000-8000-0000000014f3',
          A_ALTO,
          NEW_ID_2,
          ORG_A_ENSEMBLES.chorus,
          S.a2,
        ),
      );
      const result = await sections(app, [P.winter, P.gig, NEW_ID_2]);
      expect(result[P.winter]?.[A_LIN]).toEqual(span(S.s1));
      // Lin has no assignment left by January, so no row there.
      expect(result[P.gig]).toEqual({
        [A_ALTO]: span(S.a1),
        [A_TENOR]: span(S.t2),
        [A_BASS]: span(S.bass),
      });
      expect(result[NEW_ID_2]).toEqual({});
    },
  );

  dbTest(
    'a person with no override and no assignment gets no row',
    async ({ freshDb }) => {
      const { migrator, app } = await seeded(freshDb);
      await write(
        migrator,
        'delete from section_assignment where org_person_id = $1 and ensemble_id = $2',
        [A_BASS, ORG_A_ENSEMBLES.chorus],
      );
      const result = await sections(app);
      for (const productionId of Object.values(P)) {
        expect(result[productionId]?.[A_BASS], productionId).toBeUndefined();
      }
    },
  );

  dbTest(
    "where an assignment is active at the anchor and there's no override, it's the assignment @> the anchor's starts_at (#119's rule)",
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const result = await sections(app);
      const { rows } = await asApp(app, ORG_A, (db) =>
        db.execute<{
          production_id: string;
          org_person_id: string;
          section_id: string;
        }>(
          sql`select p.id as production_id, a.org_person_id, a.section_id
              from production p
              join lateral (
                select e.starts_at from event e
                where e.production_id = p.id and e.status <> 'cancelled'
                order by e.starts_at desc, e.id desc limit 1
              ) anchor on true
              join section_assignment a on a.ensemble_id = p.ensemble_id
                and a.valid_during @> anchor.starts_at
              where not exists (select from production_section_override o
                where o.production_id = p.id and o.org_person_id = a.org_person_id)`,
        ),
      );
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        expect(result[row.production_id]?.[row.org_person_id]).toEqual(
          anchor(row.section_id),
        );
      }
    },
  );

  dbTest(
    "eventSections(): a production event's effective sections; a standalone event's default-ensemble assignment at its start",
    async ({ freshDb }) => {
      const { app } = await seeded(freshDb);
      const read = (eventId: string, at?: Temporal.Instant) =>
        asApp(app, ORG_A, async (db) => {
          const { rows } = await db.execute<{
            org_person_id: string;
            event_id: string;
            section_id: string;
          }>(
            sql`select s.* from ${eventSections({ eventId, ...(at ? { at } : {}) })} s`,
          );
          return Object.fromEntries(
            rows.map((r) => {
              expect(r.event_id).toBe(eventId);
              return [r.org_person_id, r.section_id];
            }),
          );
        });
      expect(await read(E.winter.rehearsal1)).toEqual({
        [A_LIN]: S.s2,
        [A_ALTO]: S.a1,
        [A_TENOR]: S.t1,
        [A_BASS]: S.bass,
      });
      expect(await read(E.social)).toEqual({
        [A_LIN]: S.s2,
        [A_ALTO]: S.a1,
        [A_TENOR]: S.t2,
        [A_BASS]: S.bass,
      });
      // At an instant in 2025-26, Lin was in S1.
      expect(
        (await read(E.social, Temporal.Instant.from('2026-01-01T00:00:00Z')))[
          A_LIN
        ],
      ).toBe(S.s1);
      // Every event gets rows from the unfiltered form too.
      const all = await asApp(app, ORG_A, async (db) => {
        const { rows } = await db.execute<{ event_id: string }>(
          sql`select distinct s.event_id from ${eventSections()} s`,
        );
        return rows.map((r) => r.event_id).sort();
      });
      expect(all).toEqual([...ORG_A_EVENT_IDS].sort());
    },
  );
});
