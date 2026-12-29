// Structure commands (#31), run through runCommand() as tactus_app after seedStructure().
import { Temporal } from '@tactus/clock';
import { schema, type Actor } from '@tactus/db';
import {
  seasonRange,
  type AssignSectionInput,
  type DomainEvent,
} from '@tactus/domain';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_ENSEMBLES,
  ORG_A_PEOPLE,
  ORG_A_SEASON_STARTS,
  ORG_A_SEASONS,
  ORG_A_SECTIONS,
  ORG_B,
  ORG_B_ENSEMBLES,
  ORG_B_PEOPLE,
  ORG_B_SEASONS,
  ORG_B_SECTIONS,
  PERSON_LINKED,
  seedOrgs,
  seedStructure,
  SYNTHETIC_NOW,
  SYNTHETIC_OPERATOR,
} from '@tactus/test-db/fixtures';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client, Pool } from 'pg';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import type { CommandContext } from '../context.ts';
import { defineCommand, type CommandDefinition } from '../define.ts';
import {
  CommandForbidden,
  CommandNotFound,
  CommandRejected,
} from '../errors.ts';
import { commands } from '../registry.ts';
import { runCommand } from '../run.ts';
import { systemActor } from '../system.ts';
import { context } from '../testing/fixtures.ts';
import {
  assignSection,
  assignSectionCommand,
  createEnsemble,
  createEnsembleCommand,
  createSeason,
  createSeasonCommand,
  createSection,
  createSectionCommand,
  recordSectionHistory,
  structureCommands,
  updateEnsembleCommand,
  updateSeasonCommand,
  updateSectionCommand,
} from './index.ts';

const OPERATOR: Actor = { kind: 'person', id: SYNTHETIC_OPERATOR };
const NON_OPERATOR: Actor = { kind: 'person', id: PERSON_LINKED };
const ANONYMOUS: Actor = { kind: 'anonymous' };
const S = ORG_A_SECTIONS;
const E = ORG_A_ENSEMBLES;
const [A_LIN, A_ALTO, A_TENOR, A_BASS] = ORG_A_PEOPLE.map((p) => p.id) as [
  string,
  string,
  string,
  string,
];
const B_SOPRANO = ORG_B_PEOPLE[1]?.id ?? '';
const NOW = SYNTHETIC_NOW;

const inOrg = (actor: Actor = OPERATOR): CommandContext =>
  context({ orgId: ORG_A, actor });
const asSystem = (purpose: string) =>
  context({ orgId: ORG_A, actor: systemActor(purpose), source: 'system' });

async function seeded(freshDb: FreshDb, { structure = true } = {}) {
  const migrator = await freshDb.migrator();
  if (structure) await seedStructure(migrator);
  else await seedOrgs(migrator);
  return { migrator, pool: freshDb.appPool() };
}

/** Rows of `sql` as the migrator, with org A as the tenant. */
const rowsOf = <T>(migrator: Client, sql: string, params: unknown[] = []) =>
  asTenant(migrator, ORG_A, async () => {
    const { rows } = await migrator.query(sql, params);
    return rows as T[];
  });

interface EventRow {
  type: string;
  payload: Record<string, unknown>;
  command: string;
  actor_purpose: string | null;
  xact_id: string;
}

const eventsOf = (migrator: Client) =>
  rowsOf<EventRow>(
    migrator,
    `select type, payload, command, actor_purpose, xact_id::text from domain_event
     order by domain_event.xact_id, seq`,
  );

const auditOf = (migrator: Client, table: string) =>
  rowsOf<{
    op: string;
    row_id: string;
    changed_columns: string[] | null;
    xact_id: string;
  }>(
    migrator,
    `select op, row_id, changed_columns, xact_id::text from audit_log
     where table_name = $1 order by audit_log.xact_id, xact_seq`,
    [table],
  );

const STATE_TABLES = [
  'domain_event',
  'audit_log',
  'ensemble',
  'section',
  'section_assignment',
  'season',
] as const;

/** Row counts of org A's structure tables, events, and audit rows. */
const snapshot = (migrator: Client) =>
  rowsOf<{ counts: Record<string, number> }>(
    migrator,
    `select json_build_object(${STATE_TABLES.map(
      (t) => `'${t}', (select count(*) from ${t})`,
    ).join(', ')}) as counts`,
  ).then((rows) => rows[0]?.counts);

/** A person's assignments in an ensemble, in time order. */
const assignments = (
  migrator: Client,
  orgPersonId: string,
  ensembleId: string = E.chorus,
) =>
  asTenant(migrator, ORG_A, () =>
    drizzle({ client: migrator, schema })
      .select()
      .from(schema.sectionAssignment)
      .where(
        and(
          eq(schema.sectionAssignment.orgPersonId, orgPersonId),
          eq(schema.sectionAssignment.ensembleId, ensembleId),
        ),
      )
      .orderBy(schema.sectionAssignment.validDuring),
  ).then((rows) =>
    rows.map((r) => ({
      sectionId: r.sectionId,
      from: r.validDuring.from.toString(),
      to: r.validDuring.to?.toString() ?? null,
    })),
  );

const run = (pool: Pool, command: unknown, input: unknown, ctx = inOrg()) =>
  runCommand(pool, ctx, command as CommandDefinition, input);

const rejection = async (promise: Promise<unknown>) => {
  const error: unknown = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(CommandRejected);
  return error as CommandRejected;
};

interface Case {
  command: CommandDefinition;
  event: string;
  table: string;
  /** Whether it lists `seed.synthetic`. */
  seeds: boolean;
  /** A valid input; `n` keeps repeated runs distinct. */
  input: (n: number) => unknown;
  /** An input naming an org-B row. */
  orgB?: unknown;
  /** The output's new-row ID key, for create commands. */
  created?: string;
}

const CASES: Case[] = [
  {
    command: createEnsembleCommand,
    event: 'ensemble.defined',
    table: 'ensemble',
    seeds: true,
    input: (n) => ({ name: `Synthetic Youth ${String(n)}` }),
    created: 'ensembleId',
  },
  {
    command: updateEnsembleCommand,
    event: 'ensemble.changed',
    table: 'ensemble',
    seeds: false,
    input: (n) => ({ ensembleId: E.chamber, name: `Chamber ${String(n)}` }),
    orgB: { ensembleId: ORG_B_ENSEMBLES.chorus, name: 'Renamed' },
  },
  {
    command: createSectionCommand,
    event: 'section.defined',
    table: 'section',
    seeds: true,
    input: (n) => ({
      ensembleId: E.chorus,
      name: `Section ${String(n)}`,
      color: '#123456',
    }),
    orgB: { ensembleId: ORG_B_ENSEMBLES.chorus, name: 'X', color: '#123456' },
    created: 'sectionId',
  },
  {
    command: updateSectionCommand,
    event: 'section.changed',
    table: 'section',
    seeds: false,
    input: (n) => ({ sectionId: S.upper, name: `Upper ${String(n)}` }),
    orgB: { sectionId: ORG_B_SECTIONS.s1, name: 'Renamed' },
  },
  {
    command: assignSectionCommand,
    event: 'section.assigned',
    table: 'section_assignment',
    seeds: true,
    input: (n) => ({
      orgPersonId: A_TENOR,
      ensembleId: E.chorus,
      sectionId: n % 2 === 1 ? S.t1 : S.t2,
      at: `2026-11-0${String(n)}T00:00:00Z`,
    }),
    orgB: { orgPersonId: B_SOPRANO, ensembleId: E.chorus, sectionId: S.s1 },
    created: 'sectionAssignmentId',
  },
  {
    command: createSeasonCommand,
    event: 'season.defined',
    table: 'season',
    seeds: true,
    input: (n) => ({
      name: `Season ${String(n)}`,
      startsOn: `20${String(30 + n)}-09-01`,
      endsOn: `20${String(30 + n)}-12-31`,
    }),
    created: 'seasonId',
  },
  {
    command: updateSeasonCommand,
    event: 'season.changed',
    table: 'season',
    seeds: false,
    input: (n) => ({
      seasonId: ORG_A_SEASONS['2026-27'],
      name: `2026-27 (${String(n)})`,
    }),
    orgB: { seasonId: ORG_B_SEASONS['2026-27'], name: 'Renamed' },
  },
];

describe('the registry', () => {
  test('lists every structure command', () => {
    expect(commands).toEqual(expect.arrayContaining([...structureCommands]));
    expect(CASES.map((c) => c.command)).toEqual([...structureCommands]);
    expect(
      structureCommands.filter((c) => c.system.length > 0).map((c) => c.type),
    ).toEqual([
      'ensemble.create',
      'section.create',
      'section.assign',
      'season.create',
    ]);
    for (const command of structureCommands) {
      expect(command.system).toEqual(
        command.system.length ? ['seed.synthetic'] : [],
      );
    }
  });
});

describe.each(CASES)('$event', (c) => {
  dbTest(
    'authorization for the operator, a person without roles and system purposes',
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      await run(pool, c.command, c.input(1));
      const refused = [
        inOrg(NON_OPERATOR),
        inOrg(ANONYMOUS),
        asSystem('import.commit'),
        ...(c.seeds ? [] : [asSystem('seed.synthetic')]),
      ];
      for (const ctx of refused) {
        await expect(
          run(pool, c.command, c.input(2), ctx),
        ).rejects.toBeInstanceOf(CommandForbidden);
      }
      if (c.seeds)
        await run(pool, c.command, c.input(2), asSystem('seed.synthetic'));
      if (c.orgB !== undefined) {
        await expect(run(pool, c.command, c.orgB)).rejects.toBeInstanceOf(
          CommandNotFound,
        );
      }
    },
  );

  dbTest(
    'emits exactly its event, in the same transaction as its audit rows; a create returns the new ID',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const output = (await run(pool, c.command, c.input(1))) as Record<
        string,
        unknown
      >;
      const events = await eventsOf(migrator);
      expect(events.map((e) => [e.type, e.command])).toEqual([
        [c.event, c.command.type],
      ]);
      const xact = events[0]?.xact_id;
      const audit = await auditOf(migrator, c.table);
      const written = audit.filter((r) => r.xact_id === xact);
      expect(written.length).toBeGreaterThan(0);
      expect(
        (await auditOf(migrator, 'domain_event')).map((r) => r.xact_id),
      ).toEqual([xact]);
      if (c.created !== undefined) {
        const id = output[c.created];
        expect(typeof id).toBe('string');
        expect(written).toContainEqual(
          expect.objectContaining({ op: 'insert', row_id: id }),
        );
        expect(
          await rowsOf(migrator, `select id from ${c.table} where id = $1`, [
            id,
          ]),
        ).toEqual([{ id }]);
      }
    },
  );
});

describe('rejections', () => {
  const cases: [
    string,
    CommandDefinition,
    Record<string, unknown>,
    string,
    number?,
  ][] = [
    [
      'ensemble.create: a taken name',
      createEnsembleCommand,
      { name: 'Synthetic Chamber' },
      'name_taken',
    ],
    [
      'ensemble.update: unsetting the default',
      updateEnsembleCommand,
      { ensembleId: E.chorus, isDefault: false },
      'default_required',
    ],
    [
      'ensemble.update: a taken name',
      updateEnsembleCommand,
      { ensembleId: E.chamber, name: 'Synthetic Chorus' },
      'name_taken',
    ],
    [
      'section.create: a parent in another ensemble',
      createSectionCommand,
      {
        ensembleId: E.chamber,
        name: 'Middle',
        color: '#123456',
        parentSectionId: S.soprano,
      },
      'ensemble_mismatch',
    ],
    [
      'section.create: a taken name',
      createSectionCommand,
      {
        ensembleId: E.chorus,
        name: 'Soprano 1',
        color: '#123456',
        parentSectionId: S.soprano,
      },
      'name_taken',
    ],
    [
      'section.update: a parent in another ensemble',
      updateSectionCommand,
      { sectionId: S.upper, parentSectionId: S.soprano },
      'ensemble_mismatch',
    ],
    [
      'section.update: itself as its parent',
      updateSectionCommand,
      { sectionId: S.soprano, parentSectionId: S.soprano },
      'section_cycle',
    ],
    [
      'section.update: a two-step cycle',
      updateSectionCommand,
      { sectionId: S.soprano, parentSectionId: S.s1 },
      'section_cycle',
    ],
    [
      'section.update: a taken name',
      updateSectionCommand,
      { sectionId: S.s1, name: 'Soprano 2' },
      'name_taken',
    ],
    [
      'section.assign: a section in another ensemble',
      assignSectionCommand,
      { orgPersonId: A_TENOR, ensembleId: E.chamber, sectionId: S.s1 },
      'ensemble_mismatch',
    ],
    [
      'section.assign: a retired section',
      assignSectionCommand,
      { orgPersonId: A_TENOR, ensembleId: E.chorus, sectionId: S.s3 },
      'section_retired',
    ],
    [
      'section.assign: inside a closed past assignment',
      assignSectionCommand,
      {
        orgPersonId: A_LIN,
        ensembleId: E.chorus,
        sectionId: S.a1,
        at: '2026-01-01T00:00:00Z',
      },
      'fact_overlap',
    ],
    [
      'season.create: one inside another',
      createSeasonCommand,
      { name: 'Winter', startsOn: '2026-12-01', endsOn: '2027-02-28' },
      'season_overlap',
    ],
    [
      'season.create: one sharing a boundary day',
      createSeasonCommand,
      { name: 'Next', startsOn: '2027-08-31', endsOn: '2028-08-31' },
      'season_overlap',
    ],
    [
      'season.create: ending before it starts',
      createSeasonCommand,
      { name: 'Backwards', startsOn: '2030-09-01', endsOn: '2030-08-31' },
      'invalid_range',
      422,
    ],
    [
      'season.create: a taken name',
      createSeasonCommand,
      { name: '2025-26', startsOn: '2030-09-01', endsOn: '2031-08-31' },
      'name_taken',
    ],
    [
      'season.update: an overlap',
      updateSeasonCommand,
      { seasonId: ORG_A_SEASONS['2025-26'], endsOn: '2026-09-01' },
      'season_overlap',
    ],
    [
      'season.update: ending before it starts',
      updateSeasonCommand,
      { seasonId: ORG_A_SEASONS['2026-27'], endsOn: '2026-08-31' },
      'invalid_range',
      422,
    ],
    [
      'season.update: starting after it ends',
      updateSeasonCommand,
      { seasonId: ORG_A_SEASONS['2026-27'], startsOn: '2027-09-01' },
      'invalid_range',
      422,
    ],
    [
      'season.update: a taken name',
      updateSeasonCommand,
      { seasonId: ORG_A_SEASONS['2026-27'], name: '2025-26' },
      'name_taken',
    ],
  ];

  dbTest(
    'each has its code and status, writes no state, event, or audit row, and quotes no input value',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const before = await snapshot(migrator);
      for (const [label, command, input, code, status = 409] of cases) {
        const error = await rejection(run(pool, command, input));
        expect({ code: error.code, status: error.status }, label).toEqual({
          code,
          status,
        });
        const text = `${error.message} ${JSON.stringify(error)}`;
        for (const value of Object.values(input)) {
          if (typeof value === 'string' && !value.startsWith('#')) {
            expect(text, label).not.toContain(value);
          }
        }
        expect(await snapshot(migrator), label).toEqual(before);
      }
      // Every code in the spec's table has a case.
      expect(new Set(cases.map((c) => c[3]))).toEqual(
        new Set([
          'name_taken',
          'default_required',
          'ensemble_mismatch',
          'section_cycle',
          'section_retired',
          'fact_overlap',
          'season_overlap',
          'invalid_range',
        ]),
      );
    },
  );
});

describe('ensembles', () => {
  async function concurrentChanges<I, O>(
    pool: Pool,
    command: CommandDefinition<string, I, O, DomainEvent>,
    first: I,
    second: I,
  ) {
    const written = Promise.withResolvers<undefined>();
    const holdFirst = defineCommand({
      ...command,
      async handler(tx, ctx, input) {
        const result = await command.handler(tx, ctx, input);
        written.resolve(undefined);
        // Release the first write only once the second is waiting on its lock.
        const waiters = async () => {
          const { rows } = await tx.execute(sql`
            select 1 from pg_locks where locktype = 'advisory' and not granted
              and pg_backend_pid() = any(pg_blocking_pids(pid))
          `);
          return rows;
        };
        await expect.poll(waiters, { timeout: 5000 }).toHaveLength(1);
        return result;
      },
    });
    return Promise.all([
      runCommand(pool, inOrg(), holdFirst, first),
      written.promise.then(() => runCommand(pool, inOrg(), command, second)),
    ]);
  }

  dbTest(
    'a concurrent second creation with isDefault false preserves the first ensemble as default',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb, { structure: false });
      const [first, second] = await concurrentChanges(
        pool,
        createEnsembleCommand,
        { name: 'First', isDefault: true },
        { name: 'Second', isDefault: false },
      );
      expect(
        await rowsOf(
          migrator,
          'select id, is_default from ensemble where org_id=$1 order by name',
          [ORG_A],
        ),
      ).toEqual([
        { id: first.ensembleId, is_default: true },
        { id: second.ensembleId, is_default: false },
      ]);
      expect(await eventsOf(migrator)).toMatchObject([
        {
          type: 'ensemble.defined',
          payload: { ...first, isDefault: true, previousDefaultId: null },
        },
        {
          type: 'ensemble.defined',
          payload: { ...second, isDefault: false, previousDefaultId: null },
        },
      ]);
    },
  );

  dbTest(
    'a waiting switch to the same default returns unchanged without another write or event',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const input = { ensembleId: E.chamber, isDefault: true };
      const before = (await auditOf(migrator, 'ensemble')).length;
      expect(
        await concurrentChanges(pool, updateEnsembleCommand, input, input),
      ).toEqual([{ changed: ['is_default'] }, { changed: [] }]);
      expect((await auditOf(migrator, 'ensemble')).slice(before)).toMatchObject(
        [
          { op: 'update', row_id: E.chorus },
          { op: 'update', row_id: E.chamber },
        ],
      );
      expect(await eventsOf(migrator)).toMatchObject([
        {
          type: 'ensemble.changed',
          payload: {
            ensembleId: E.chamber,
            changedFields: ['is_default'],
            previousDefaultId: E.chorus,
          },
        },
      ]);
    },
  );

  dbTest(
    'the first is the default even with isDefault: false; a new default clears the old one in the same transaction',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb, { structure: false });
      const { ensembleId: first } = (await run(pool, createEnsembleCommand, {
        name: 'First',
        isDefault: false,
      })) as { ensembleId: string };
      const { ensembleId: second } = (await run(pool, createEnsembleCommand, {
        name: 'Second',
        isDefault: true,
      })) as { ensembleId: string };
      const { ensembleId: third } = (await run(pool, createEnsembleCommand, {
        name: 'Third',
      })) as { ensembleId: string };
      const defaults = () =>
        rowsOf<{ id: string; is_default: boolean }>(
          migrator,
          'select id, is_default from ensemble order by name',
        );
      expect(await defaults()).toEqual([
        { id: first, is_default: false },
        { id: second, is_default: true },
        { id: third, is_default: false },
      ]);
      const events = await eventsOf(migrator);
      expect(events.map((e) => e.payload)).toEqual([
        {
          ensembleId: first,
          name: 'First',
          isDefault: true,
          previousDefaultId: null,
        },
        {
          ensembleId: second,
          name: 'Second',
          isDefault: true,
          previousDefaultId: first,
        },
        {
          ensembleId: third,
          name: 'Third',
          isDefault: false,
          previousDefaultId: null,
        },
      ]);
      const audit = await auditOf(migrator, 'ensemble');
      expect(
        audit
          .filter((r) => r.xact_id === events[1]?.xact_id)
          .map((r) => [r.op, r.row_id, r.changed_columns]),
      ).toEqual([
        ['update', first, ['is_default']],
        ['insert', second, null],
      ]);

      expect(
        await run(pool, updateEnsembleCommand, {
          ensembleId: first,
          isDefault: true,
        }),
      ).toEqual({ changed: ['is_default'] });
      expect(await defaults()).toEqual([
        { id: first, is_default: true },
        { id: second, is_default: false },
        { id: third, is_default: false },
      ]);
      expect((await eventsOf(migrator)).at(-1)?.payload).toEqual({
        ensembleId: first,
        changedFields: ['is_default'],
        previousDefaultId: second,
      });
      // Already the default, and already not: nothing changes.
      expect(
        await run(pool, updateEnsembleCommand, {
          ensembleId: first,
          isDefault: true,
        }),
      ).toEqual({ changed: [] });
      expect(
        await run(pool, updateEnsembleCommand, {
          ensembleId: second,
          isDefault: false,
        }),
      ).toEqual({ changed: [] });
      expect(await eventsOf(migrator)).toHaveLength(4);
    },
  );
});

describe('section UUID casing', () => {
  const treble = { name: 'Treble', color: '#123456' };
  const child = { name: 'Treble 1', color: '#abcdef' };

  async function withSection(freshDb: FreshDb) {
    const { migrator, pool } = await seeded(freshDb);
    const { ensembleId } = await runCommand(
      pool,
      inOrg(),
      createEnsembleCommand,
      { name: 'Synthetic Youth' },
    );
    const { sectionId } = await runCommand(
      pool,
      inOrg(),
      createSectionCommand,
      {
        ensembleId,
        ...treble,
      },
    );
    // The seeded ensemble and section IDs are all digits. UUIDv7s at SYNTHETIC_NOW have letters in the timestamp.
    expect(ensembleId).toMatch(/[a-f]/);
    expect(sectionId).toMatch(/[a-f]/);
    return { migrator, pool, ensembleId, sectionId };
  }

  function sectionRefs(migrator: Client, sectionId: string) {
    const { section } = schema;
    return asTenant(migrator, ORG_A, () =>
      drizzle({ client: migrator })
        .select({
          ensembleId: section.ensembleId,
          parentSectionId: section.parentSectionId,
        })
        .from(section)
        .where(and(eq(section.orgId, ORG_A), eq(section.id, sectionId))),
    );
  }

  dbTest(
    'section.create accepts mixed-case references and emits lowercase IDs',
    async ({ freshDb }) => {
      const {
        migrator,
        pool,
        ensembleId,
        sectionId: parentSectionId,
      } = await withSection(freshDb);
      const { sectionId } = await runCommand(
        pool,
        inOrg(),
        createSectionCommand,
        {
          ...child,
          ensembleId: ensembleId.toUpperCase(),
          parentSectionId: parentSectionId.replace(/[a-f]/, (c) =>
            c.toUpperCase(),
          ),
        },
      );
      expect(await sectionRefs(migrator, sectionId)).toEqual([
        { ensembleId, parentSectionId },
      ]);
      expect((await eventsOf(migrator)).at(-1)).toMatchObject({
        type: 'section.defined',
        payload: { sectionId, ensembleId, parentSectionId, name: child.name },
      });
    },
  );

  dbTest(
    'section.update sets a parent by uppercase ID and emits nothing for the same parent again',
    async ({ freshDb }) => {
      const {
        migrator,
        pool,
        ensembleId,
        sectionId: parentSectionId,
      } = await withSection(freshDb);
      const { sectionId } = await runCommand(
        pool,
        inOrg(),
        createSectionCommand,
        {
          ...child,
          ensembleId,
        },
      );
      const input = {
        sectionId: sectionId.toUpperCase(),
        parentSectionId: parentSectionId.toUpperCase(),
      };
      expect(await run(pool, updateSectionCommand, input)).toEqual({
        changed: ['parent_section_id'],
      });
      expect(await sectionRefs(migrator, sectionId)).toEqual([
        { ensembleId, parentSectionId },
      ]);
      expect((await eventsOf(migrator)).at(-1)).toMatchObject({
        type: 'section.changed',
        payload: { sectionId, changedFields: ['parent_section_id'] },
      });
      const before = await snapshot(migrator);
      expect(await run(pool, updateSectionCommand, input)).toEqual({
        changed: [],
      });
      expect(await snapshot(migrator)).toEqual(before);
    },
  );

  dbTest(
    'section.assign accepts uppercase references and emits lowercase IDs',
    async ({ freshDb }) => {
      const { migrator, pool, ensembleId, sectionId } =
        await withSection(freshDb);
      const at = ORG_A_SEASON_STARTS['2026-27'].toString();
      await run(pool, assignSectionCommand, {
        orgPersonId: A_TENOR.toUpperCase(),
        ensembleId: ensembleId.toUpperCase(),
        sectionId: sectionId.toUpperCase(),
        at,
      });
      expect(await assignments(migrator, A_TENOR, ensembleId)).toEqual([
        { sectionId, from: at, to: null },
      ]);
      expect((await eventsOf(migrator)).at(-1)).toMatchObject({
        type: 'section.assigned',
        payload: {
          orgPersonId: A_TENOR,
          ensembleId,
          fromSectionId: null,
          toSectionId: sectionId,
          at,
        },
      });
    },
  );

  dbTest(
    'section.assign leaves the open assignment untouched when only the section UUID case differs',
    async ({ freshDb }) => {
      const { migrator, pool, ensembleId, sectionId } =
        await withSection(freshDb);
      const at = ORG_A_SEASON_STARTS['2026-27'].toString();
      const key = { orgPersonId: A_TENOR, ensembleId };
      await run(pool, assignSectionCommand, { ...key, sectionId, at });
      const before = await snapshot(migrator);
      expect(
        await run(pool, assignSectionCommand, {
          ...key,
          sectionId: sectionId.toUpperCase(),
        }),
      ).toEqual({ changed: false, sectionAssignmentId: null });
      expect(await snapshot(migrator)).toEqual(before);
      expect(await assignments(migrator, A_TENOR, ensembleId)).toEqual([
        { sectionId, from: at, to: null },
      ]);
    },
  );

  dbTest(
    'uppercase section IDs retain ensemble_mismatch within the org and not_found across orgs',
    async ({ freshDb }) => {
      const { migrator, pool, sectionId } = await withSection(freshDb);
      const foreign = await runCommand(
        pool,
        context({ orgId: ORG_B, actor: OPERATOR }),
        createSectionCommand,
        { ...treble, ensembleId: ORG_B_ENSEMBLES.chorus },
      );
      const before = await snapshot(migrator);
      for (const [id, error] of [
        [sectionId, { code: 'ensemble_mismatch', status: 409 }],
        [foreign.sectionId, { code: 'not_found', name: 'CommandNotFound' }],
      ] as const) {
        const parentSectionId = id.toUpperCase();
        await expect(
          run(pool, createSectionCommand, {
            ...child,
            ensembleId: E.chorus,
            parentSectionId,
          }),
        ).rejects.toMatchObject(error);
        await expect(
          run(pool, updateSectionCommand, { sectionId: S.s1, parentSectionId }),
        ).rejects.toMatchObject(error);
        await expect(
          run(pool, assignSectionCommand, {
            orgPersonId: A_TENOR,
            ensembleId: E.chorus,
            sectionId: parentSectionId,
          }),
        ).rejects.toMatchObject(error);
      }
      expect(await snapshot(migrator)).toEqual(before);
    },
  );
});

describe('sections', () => {
  dbTest(
    'create: sortOrder defaults to one past the last sibling; the color is lower-cased',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const create = (input: Record<string, unknown>) =>
        run(pool, createSectionCommand, {
          ensembleId: E.chorus,
          color: '#ABCDEF',
          ...input,
        }) as Promise<{ sectionId: string }>;
      const { sectionId: s4 } = await create({
        name: 'Soprano 4',
        parentSectionId: S.soprano,
      });
      const { sectionId: top } = await create({ name: 'Children' });
      const { sectionId: chamber } = (await run(pool, createSectionCommand, {
        ensembleId: E.chamber,
        name: 'Middle',
        abbreviation: 'M',
        color: '#000000',
        sortOrder: 0,
      })) as { sectionId: string };
      const rows = await rowsOf(
        migrator,
        `select id, sort_order, color, abbreviation, parent_section_id, retired_at from section
         where id = any($1::uuid[]) order by array_position($1::uuid[], id)`,
        [[s4, top, chamber]],
      );
      expect(rows).toEqual([
        {
          id: s4,
          sort_order: 4,
          color: '#abcdef',
          abbreviation: null,
          parent_section_id: S.soprano,
          retired_at: null,
        },
        {
          id: top,
          sort_order: 5,
          color: '#abcdef',
          abbreviation: null,
          parent_section_id: null,
          retired_at: null,
        },
        {
          id: chamber,
          sort_order: 0,
          color: '#000000',
          abbreviation: 'M',
          parent_section_id: null,
          retired_at: null,
        },
      ]);
      expect((await eventsOf(migrator))[0]?.payload).toEqual({
        sectionId: s4,
        ensembleId: E.chorus,
        name: 'Soprano 4',
        parentSectionId: S.soprano,
      });
    },
  );

  dbTest(
    'update: changes only what differs; a three-step cycle is section_cycle; moves within the tree are fine',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      expect(
        await run(pool, updateSectionCommand, {
          sectionId: S.s1,
          name: 'Soprano 1',
          color: '#EF9A9A',
          abbreviation: 'S1',
        }),
      ).toEqual({ changed: [] });
      expect(await eventsOf(migrator)).toEqual([]);
      const { sectionId: grandchild } = (await run(pool, createSectionCommand, {
        ensembleId: E.chorus,
        name: 'Soprano 1a',
        color: '#123456',
        parentSectionId: S.s1,
      })) as { sectionId: string };
      const error = await rejection(
        run(pool, updateSectionCommand, {
          sectionId: S.soprano,
          parentSectionId: grandchild,
        }),
      );
      expect(error.code).toBe('section_cycle');
      expect(
        await run(pool, updateSectionCommand, {
          sectionId: grandchild,
          parentSectionId: S.s2,
          abbreviation: 'S2a',
          sortOrder: 7,
        }),
      ).toEqual({
        changed: ['abbreviation', 'sort_order', 'parent_section_id'],
      });
      expect(
        await run(pool, updateSectionCommand, {
          sectionId: S.s2,
          parentSectionId: null,
        }),
      ).toEqual({ changed: ['parent_section_id'] });
      expect((await eventsOf(migrator)).map((e) => e.payload)).toEqual([
        {
          sectionId: grandchild,
          ensembleId: E.chorus,
          name: 'Soprano 1a',
          parentSectionId: S.s1,
        },
        {
          sectionId: grandchild,
          changedFields: ['abbreviation', 'sort_order', 'parent_section_id'],
        },
        { sectionId: S.s2, changedFields: ['parent_section_id'] },
      ]);
    },
  );

  dbTest(
    "retiring sets retired_at to the clock's instant; assigning to it then fails; existing assignments stay",
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const before = await assignments(migrator, A_TENOR);
      expect(
        await run(pool, updateSectionCommand, {
          sectionId: S.t2,
          retired: true,
        }),
      ).toEqual({ changed: ['retired_at'] });
      const retiredAt = () =>
        rowsOf<{ retired_at: string | null }>(
          migrator,
          `select to_char(retired_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as retired_at
           from section where id = $1`,
          [S.t2],
        ).then((rows) => rows[0]?.retired_at);
      expect(await retiredAt()).toBe(NOW.toString());
      expect(
        await run(pool, updateSectionCommand, {
          sectionId: S.t2,
          retired: true,
        }),
      ).toEqual({ changed: [] });
      for (const at of [undefined, NOW.toString(), '2027-01-01T00:00:00Z']) {
        const error = await rejection(
          run(pool, assignSectionCommand, {
            orgPersonId: A_BASS,
            ensembleId: E.chorus,
            sectionId: S.t2,
            ...(at === undefined ? {} : { at }),
          }),
        );
        expect(error.code).toBe('section_retired');
      }
      expect(await assignments(migrator, A_TENOR)).toEqual(before);
      expect(
        await run(pool, updateSectionCommand, {
          sectionId: S.t2,
          retired: false,
        }),
      ).toEqual({ changed: ['retired_at'] });
      expect(await retiredAt()).toBeNull();
    },
  );
});

describe('section assignments', () => {
  dbTest(
    'section.assign closes the current assignment at `at` and opens the new one, in one audited transaction with one event',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const result = (await run(pool, assignSectionCommand, {
        orgPersonId: A_TENOR,
        ensembleId: E.chorus,
        sectionId: S.t1,
      })) as { changed: boolean; sectionAssignmentId: string };
      expect(result.changed).toBe(true);
      expect(await assignments(migrator, A_TENOR)).toEqual([
        {
          sectionId: S.t2,
          from: ORG_A_SEASON_STARTS['2025-26'].toString(),
          to: NOW.toString(),
        },
        { sectionId: S.t1, from: NOW.toString(), to: null },
      ]);
      const events = await eventsOf(migrator);
      expect(events.map((e) => [e.type, e.payload])).toEqual([
        [
          'section.assigned',
          {
            orgPersonId: A_TENOR,
            ensembleId: E.chorus,
            fromSectionId: S.t2,
            toSectionId: S.t1,
            at: NOW.toString(),
          },
        ],
      ]);
      const audit = (await auditOf(migrator, 'section_assignment')).filter(
        (r) => r.xact_id === events[0]?.xact_id,
      );
      expect(audit.map((r) => r.op)).toEqual(['update', 'insert']);
      expect(audit[1]?.row_id).toBe(result.sectionAssignmentId);
    },
  );

  dbTest(
    'repeating a section at its exact start preserves the row, audit trail and single event',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const input = {
        orgPersonId: A_TENOR,
        ensembleId: E.chorus,
        sectionId: S.t1,
      };
      const first = await runCommand(
        pool,
        inOrg(),
        assignSectionCommand,
        input,
      );
      expect(first.changed).toBe(true);
      const before = await snapshot(migrator);
      for (const repeat of [input, { ...input, at: NOW.toString() }]) {
        expect(
          await runCommand(pool, inOrg(), assignSectionCommand, repeat),
        ).toEqual({
          changed: false,
          sectionAssignmentId: null,
        });
      }
      expect(await snapshot(migrator)).toEqual(before);
      expect(
        await rowsOf(
          migrator,
          `select id from section_assignment
           where org_id = $1 and org_person_id = $2 and ensemble_id = $3 and section_id = $4`,
          [ORG_A, A_TENOR, E.chorus, S.t1],
        ),
      ).toEqual([{ id: first.sectionAssignmentId }]);
      expect(await eventsOf(migrator)).toHaveLength(1);
    },
  );

  dbTest(
    'the current section again changes nothing; null only closes the current assignment',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const before = await snapshot(migrator);
      expect(
        await run(pool, assignSectionCommand, {
          orgPersonId: A_TENOR,
          ensembleId: E.chorus,
          sectionId: S.t2,
        }),
      ).toEqual({ changed: false, sectionAssignmentId: null });
      expect(await snapshot(migrator)).toEqual(before);

      const close = () =>
        run(pool, assignSectionCommand, {
          orgPersonId: A_BASS,
          ensembleId: E.chorus,
          sectionId: null,
        });
      expect(await close()).toEqual({
        changed: true,
        sectionAssignmentId: null,
      });
      expect(await assignments(migrator, A_BASS)).toEqual([
        {
          sectionId: S.bass,
          from: ORG_A_SEASON_STARTS['2025-26'].toString(),
          to: NOW.toString(),
        },
      ]);
      expect((await eventsOf(migrator)).map((e) => e.payload)).toEqual([
        {
          orgPersonId: A_BASS,
          ensembleId: E.chorus,
          fromSectionId: S.bass,
          toSectionId: null,
          at: NOW.toString(),
        },
      ]);
      expect(await close()).toEqual({
        changed: false,
        sectionAssignmentId: null,
      });
      expect(await eventsOf(migrator)).toHaveLength(1);
    },
  );

  dbTest(
    'assigning the same section before its scheduled start still replaces the future row',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const assign = (at: string) =>
        runCommand(pool, inOrg(), assignSectionCommand, {
          orgPersonId: A_TENOR,
          ensembleId: E.chamber,
          sectionId: S.upper,
          at,
        });
      const scheduled = await assign(NOW.add({ microseconds: 1 }).toString());
      const earlier = await assign(NOW.toString());
      expect(earlier.changed).toBe(true);
      expect(earlier.sectionAssignmentId).not.toBe(
        scheduled.sectionAssignmentId,
      );
      expect(await assignments(migrator, A_TENOR, E.chamber)).toEqual([
        { sectionId: S.upper, from: NOW.toString(), to: null },
      ]);
      expect(await eventsOf(migrator)).toHaveLength(2);
    },
  );

  dbTest(
    'section.assign before a future-dated assignment deletes it (C6) and emits one event',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const future = '2027-01-01T00:00:00Z';
      await run(pool, assignSectionCommand, {
        orgPersonId: A_TENOR,
        ensembleId: E.chamber,
        sectionId: S.upper,
        at: future,
      });
      expect(await assignments(migrator, A_TENOR, E.chamber)).toEqual([
        { sectionId: S.upper, from: future, to: null },
      ]);
      await run(pool, assignSectionCommand, {
        orgPersonId: A_TENOR,
        ensembleId: E.chamber,
        sectionId: S.lower,
      });
      expect(await assignments(migrator, A_TENOR, E.chamber)).toEqual([
        { sectionId: S.lower, from: NOW.toString(), to: null },
      ]);
      const events = await eventsOf(migrator);
      expect(events).toHaveLength(2);
      expect(events[1]?.payload).toEqual({
        orgPersonId: A_TENOR,
        ensembleId: E.chamber,
        fromSectionId: null,
        toSectionId: S.lower,
        at: NOW.toString(),
      });
      expect(
        (await auditOf(migrator, 'section_assignment'))
          .filter((r) => r.xact_id === events[1]?.xact_id)
          .map((r) => r.op),
      ).toEqual(['delete', 'insert']);
    },
  );
});

describe('competing section assignments', () => {
  const key = { orgPersonId: A_TENOR, ensembleId: E.chamber };
  const at = NOW.toString();
  const later = NOW.add({ seconds: 1 }).toString();
  const first = { ...key, sectionId: S.upper, at };
  const assigned = { ...key, fromSectionId: null, toSectionId: S.upper, at };

  async function assignWhilePending<I, O>(
    pool: Pool,
    command: CommandDefinition<string, I, O, DomainEvent>,
    input: I,
    next: AssignSectionInput,
  ) {
    const written = Promise.withResolvers<undefined>();
    const holdFirst = defineCommand({
      ...command,
      async handler(tx, ctx, patch) {
        const result = await command.handler(tx, ctx, patch);
        written.resolve(undefined);
        // Keep the first write uncommitted until the other connection waits on it.
        const waiters = async () => {
          const { rows } = await tx.execute(sql`
            select 1 from pg_locks
            where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))
          `);
          return rows;
        };
        await expect.poll(waiters, { timeout: 5000 }).toHaveLength(1);
        return result;
      },
    });
    return Promise.all([
      runCommand(pool, inOrg(), holdFirst, input),
      written.promise.then(() =>
        runCommand(pool, inOrg(), assignSectionCommand, next),
      ),
    ]);
  }

  dbTest(
    'identical first assignments produce one row and one event',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const before = (await auditOf(migrator, 'section_assignment')).length;
      const [created, repeat] = await assignWhilePending(
        pool,
        assignSectionCommand,
        first,
        first,
      );
      expect(created.changed).toBe(true);
      expect(repeat).toEqual({ changed: false, sectionAssignmentId: null });
      expect(
        (await auditOf(migrator, 'section_assignment')).slice(before),
      ).toMatchObject([{ op: 'insert', row_id: created.sectionAssignmentId }]);
      expect(await assignments(migrator, A_TENOR, E.chamber)).toEqual([
        { sectionId: S.upper, from: at, to: null },
      ]);
      expect(await eventsOf(migrator)).toMatchObject([
        { type: 'section.assigned', payload: assigned },
      ]);
    },
  );

  dbTest(
    'a waiting move reports the committed section as its previous section',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      await assignWhilePending(pool, assignSectionCommand, first, {
        ...key,
        sectionId: S.lower,
        at: later,
      });
      expect(await assignments(migrator, A_TENOR, E.chamber)).toEqual([
        { sectionId: S.upper, from: at, to: later },
        { sectionId: S.lower, from: later, to: null },
      ]);
      expect((await eventsOf(migrator)).map((e) => e.payload)).toEqual([
        assigned,
        { ...key, fromSectionId: S.upper, toSectionId: S.lower, at: later },
      ]);
    },
  );

  dbTest(
    'closing an empty timeline waits for a pending history insert',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const history = defineCommand({
        type: 'synthetic.open_history',
        scope: 'org',
        input: z.object({}),
        authorize: () => Promise.resolve(),
        handler: (tx, ctx) =>
          recordSectionHistory(tx, ctx, {
            ...key,
            sectionId: S.upper,
            validDuring: { from: NOW, to: null },
          }),
      });
      const [, closed] = await assignWhilePending(
        pool,
        history,
        {},
        {
          ...key,
          sectionId: null,
          at: later,
        },
      );
      expect(closed).toEqual({ changed: true, sectionAssignmentId: null });
      expect(await assignments(migrator, A_TENOR, E.chamber)).toEqual([
        { sectionId: S.upper, from: at, to: later },
      ]);
      expect((await eventsOf(migrator)).map((e) => e.payload)).toEqual([
        assigned,
        { ...key, fromSectionId: S.upper, toSectionId: null, at: later },
      ]);
    },
  );
});

describe('the transaction-level operations', () => {
  const seedAll = defineCommand({
    type: 'synthetic.seed_structure',
    scope: 'org',
    input: z.object({}),
    authorize: () => Promise.resolve(),
    async handler(tx, ctx) {
      const { ensembleId } = await createEnsemble(tx, ctx, {
        name: 'Synthetic Youth',
      });
      const { sectionId } = await createSection(tx, ctx, {
        ensembleId,
        name: 'Treble',
        color: '#123456',
      });
      const dates = {
        startsOn: Temporal.PlainDate.from('2024-09-01'),
        endsOn: Temporal.PlainDate.from('2025-08-31'),
      };
      const { seasonId } = await createSeason(tx, ctx, {
        name: '2024-25',
        startsOn: dates.startsOn.toString(),
        endsOn: dates.endsOn.toString(),
      });
      const { sectionAssignmentId } = await recordSectionHistory(tx, ctx, {
        orgPersonId: A_ALTO,
        ensembleId,
        sectionId,
        validDuring: seasonRange(dates, 'America/New_York'),
      });
      await assignSection(tx, ctx, {
        orgPersonId: A_ALTO,
        ensembleId,
        sectionId,
      });
      return { ensembleId, sectionId, seasonId, sectionAssignmentId };
    },
  });

  const history = defineCommand({
    type: 'synthetic.record_history',
    scope: 'org',
    input: z.object({ from: z.string(), to: z.string() }),
    authorize: () => Promise.resolve(),
    handler: (tx, ctx, input) =>
      recordSectionHistory(tx, ctx, {
        orgPersonId: A_LIN,
        ensembleId: E.chorus,
        sectionId: S.s2,
        validDuring: {
          from: Temporal.Instant.from(input.from),
          to: Temporal.Instant.from(input.to),
        },
      }),
  });

  dbTest(
    'run together in one command, with the same rows and events, in one transaction',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const ids = await runCommand(pool, inOrg(), seedAll, {});
      const events = await eventsOf(migrator);
      expect(events.map((e) => e.type)).toEqual([
        'ensemble.defined',
        'section.defined',
        'season.defined',
        'section.assigned',
        'section.assigned',
      ]);
      expect(new Set(events.map((e) => e.xact_id)).size).toBe(1);
      expect(events[3]?.payload).toEqual({
        orgPersonId: A_ALTO,
        ensembleId: ids.ensembleId,
        fromSectionId: null,
        toSectionId: ids.sectionId,
        at: '2024-09-01T04:00:00Z',
      });
      expect(await assignments(migrator, A_ALTO, ids.ensembleId)).toEqual([
        {
          sectionId: ids.sectionId,
          from: '2024-09-01T04:00:00Z',
          to: '2025-09-01T04:00:00Z',
        },
        { sectionId: ids.sectionId, from: NOW.toString(), to: null },
      ]);
      expect(
        await rowsOf(
          migrator,
          'select id from section_assignment where id = $1',
          [ids.sectionAssignmentId],
        ),
      ).toEqual([{ id: ids.sectionAssignmentId }]);
      expect(
        await rowsOf(migrator, 'select id from season where id = $1', [
          ids.seasonId,
        ]),
      ).toEqual([{ id: ids.seasonId }]);
    },
  );

  dbTest(
    'recordSectionHistory() inserts a closed range; an overlapping one is fact_overlap and writes nothing',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb, { structure: true });
      // Before any of the seeds' assignments.
      const { sectionAssignmentId } = await runCommand(pool, inOrg(), history, {
        from: '2024-09-01T04:00:00Z',
        to: '2025-09-01T04:00:00Z',
      });
      expect((await assignments(migrator, A_LIN))[0]).toEqual({
        sectionId: S.s2,
        from: '2024-09-01T04:00:00Z',
        to: '2025-09-01T04:00:00Z',
      });
      expect(
        await rowsOf(
          migrator,
          'select id from section_assignment where id = $1',
          [sectionAssignmentId],
        ),
      ).toEqual([{ id: sectionAssignmentId }]);
      const before = await snapshot(migrator);
      const error = await rejection(
        runCommand(pool, inOrg(), history, {
          from: '2025-01-01T00:00:00Z',
          to: '2025-10-01T00:00:00Z',
        }),
      );
      expect(error.code).toBe('fact_overlap');
      expect(await snapshot(migrator)).toEqual(before);
    },
  );
});

describe('seasons', () => {
  dbTest(
    'create and update: adjacent seasons are fine; only changed fields are written',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const { seasonId } = (await run(pool, createSeasonCommand, {
        name: ' 2027-28 ',
        startsOn: '2027-09-01',
        endsOn: '2028-08-31',
      })) as { seasonId: string };
      expect(
        await rowsOf(
          migrator,
          `select name, starts_on::text, ends_on::text from season where id = $1`,
          [seasonId],
        ),
      ).toEqual([
        { name: '2027-28', starts_on: '2027-09-01', ends_on: '2028-08-31' },
      ]);
      expect(
        await run(pool, updateSeasonCommand, {
          seasonId,
          name: '2027-28',
          startsOn: '2027-09-01',
          endsOn: '2028-09-15',
        }),
      ).toEqual({ changed: ['ends_on'] });
      const before = await snapshot(migrator);
      expect(
        await run(pool, updateSeasonCommand, {
          seasonId,
          endsOn: '2028-09-15',
        }),
      ).toEqual({ changed: [] });
      expect(await snapshot(migrator)).toEqual(before);
      expect((await eventsOf(migrator)).map((e) => e.payload)).toEqual([
        {
          seasonId,
          name: '2027-28',
          startsOn: '2027-09-01',
          endsOn: '2028-08-31',
        },
        { seasonId, changedFields: ['ends_on'] },
      ]);
    },
  );

  dbTest(
    'event and audit readers sort transaction IDs numerically across 999 and 1000',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      for (const endsOn of ['2027-08-28', '2027-08-29', '2027-08-30']) {
        await runCommand(pool, inOrg(), updateSeasonCommand, {
          seasonId: ORG_A_SEASONS['2026-27'],
          endsOn,
        });
      }
      // Project the three real edits onto fixed IDs for this connection only. The cluster's
      // transaction counter depends on which other tests have run.
      const db = drizzle({ client: migrator });
      await db.execute(sql`
        create temporary view domain_event as
        select type, payload, command, actor_purpose, seq,
               997 + dense_rank() over (order by xact_id) as xact_id
        from public.domain_event where org_id = current_setting('tactus.org_id')::uuid
      `);
      await db.execute(sql`
        create temporary view audit_log as
        select table_name, op, row_id, changed_columns, xact_seq,
               997 + dense_rank() over (order by xact_id) as xact_id
        from public.audit_log where org_id = current_setting('tactus.org_id')::uuid
          and table_name = 'season' and op = 'update'
      `);
      const events = await eventsOf(migrator);
      const audit = await auditOf(migrator, 'season');
      const expected = ['998', '999', '1000'];
      expect({
        events: events.map((row) => row.xact_id),
        audit: audit.map((row) => row.xact_id),
      }).toEqual({ events: expected, audit: expected });
    },
  );

  const september = { startsOn: '2027-09-01', endsOn: '2027-09-30' };
  const lateStart = { startsOn: '2027-09-20' };
  const earlyEnd = { endsOn: '2027-09-10' };
  const middle = { startsOn: '2027-09-10', endsOn: '2027-09-20' };

  for (const { label, first, second, winner, next, expected } of [
    {
      label: 'reject an end before the committed start',
      first: lateStart,
      second: earlyEnd,
      winner: 'starts_on',
      next: 'invalid_range',
      expected: { ...september, ...lateStart },
    },
    {
      label: 'reject a start after the committed end',
      first: earlyEnd,
      second: lateStart,
      winner: 'ends_on',
      next: 'invalid_range',
      expected: { ...september, ...earlyEnd },
    },
    {
      label: 'keep a compatible end after a start change',
      first: { startsOn: middle.startsOn },
      second: { endsOn: middle.endsOn },
      winner: 'starts_on',
      next: 'ends_on',
      expected: middle,
    },
    {
      label: 'keep a compatible start after an end change',
      first: { endsOn: middle.endsOn },
      second: { startsOn: middle.startsOn },
      winner: 'ends_on',
      next: 'starts_on',
      expected: middle,
    },
    {
      label: 'treat the same change twice as a single write',
      first: lateStart,
      second: lateStart,
      winner: 'starts_on',
      next: 'unchanged',
      expected: { ...september, ...lateStart },
    },
  ] as const) {
    dbTest(`concurrent season edits: ${label}`, async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const { seasonId } = await runCommand(
        pool,
        inOrg(),
        createSeasonCommand,
        {
          name: 'September',
          ...september,
        },
      );
      const written = Promise.withResolvers<undefined>();
      const holdFirst = defineCommand({
        ...updateSeasonCommand,
        async handler(tx, ctx, input) {
          const result = await updateSeasonCommand.handler(tx, ctx, input);
          written.resolve(undefined);
          // Keep the first edit uncommitted until Postgres sees the second waiting on it.
          const waiters = async () => {
            const { rows } = await tx.execute(sql`
              select 1 from pg_locks
              where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))
            `);
            return rows;
          };
          await expect.poll(waiters, { timeout: 5000 }).toHaveLength(1);
          return result;
        },
      });
      const [firstResult, secondResult] = await Promise.all([
        runCommand(pool, inOrg(), holdFirst, { seasonId, ...first }),
        written.promise.then(() =>
          runCommand(pool, inOrg(), updateSeasonCommand, {
            seasonId: seasonId.toUpperCase(),
            ...second,
          }).catch((error: unknown) => error),
        ),
      ]);

      expect(firstResult).toEqual({ changed: [winner] });
      const fields = [winner];
      if (next === 'invalid_range') {
        expect(secondResult).toBeInstanceOf(CommandRejected);
        expect(secondResult).toMatchObject({
          code: 'invalid_range',
          status: 422,
        });
      } else {
        expect(secondResult).toEqual({
          changed: next === 'unchanged' ? [] : [next],
        });
        if (next !== 'unchanged') fields.push(next);
      }
      expect(
        await rowsOf(
          migrator,
          `select starts_on::text as "startsOn", ends_on::text as "endsOn"
           from season where org_id = $1 and id = $2`,
          [ORG_A, seasonId],
        ),
      ).toEqual([expected]);
      expect(
        (await eventsOf(migrator)).map((e) => [e.type, e.payload]),
      ).toEqual([
        ['season.defined', { seasonId, name: 'September', ...september }],
        ...fields.map((field) => [
          'season.changed',
          { seasonId, changedFields: [field] },
        ]),
      ]);
      expect(
        (await auditOf(migrator, 'season'))
          .filter((row) => row.op === 'update')
          .map((row) => [row.row_id, row.changed_columns]),
      ).toEqual(fields.map((field) => [seasonId, [field]]));
    });
  }
});
