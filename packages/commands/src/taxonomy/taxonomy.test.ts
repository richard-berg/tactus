// Taxonomy commands (#35), run through runCommand() as tactus_app after seedTaxonomy().
import { Temporal } from '@tactus/clock';
import { decodeInstant, getOrgSettings, schema, type Actor } from '@tactus/db';
import { seasonRange, type DomainEvent } from '@tactus/domain';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_GROUPS,
  ORG_A_PEOPLE,
  ORG_A_POSITIONS,
  ORG_A_PRODUCTIONS,
  ORG_B,
  ORG_B_GROUPS,
  ORG_B_PEOPLE,
  ORG_B_POSITIONS,
  PERSON_LINKED,
  seedTaxonomy,
  SYNTHETIC_NOW,
  SYNTHETIC_OPERATOR,
  SYNTHETIC_ROLE_ASSIGNMENTS,
} from '@tactus/test-db/fixtures';
import { sql } from 'drizzle-orm';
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
import { updateOrgSettingsCommand } from '../people/index.ts';
import { commands } from '../registry.ts';
import { runCommand } from '../run.ts';
import { systemActor } from '../system.ts';
import { context } from '../testing/fixtures.ts';
import {
  addGroupMemberCommand,
  addPositionHolder,
  addPositionHolderCommand,
  createGroupCommand,
  createPositionCommand,
  endPositionHolderCommand,
  grantRoleCommand,
  recordGroupMembershipHistory,
  recordPositionHolderHistory,
  removeGroupMemberCommand,
  revokeRoleCommand,
  taxonomyCommands,
  updateGroupCommand,
  updatePositionCommand,
} from './index.ts';

const OPERATOR: Actor = { kind: 'person', id: SYNTHETIC_OPERATOR };
const NON_OPERATOR: Actor = { kind: 'person', id: PERSON_LINKED };
const ANONYMOUS: Actor = { kind: 'anonymous' };
const G = ORG_A_GROUPS;
const P = ORG_A_POSITIONS;
const NOW = SYNTHETIC_NOW;
const [A_LIN, A_ALTO, A_TENOR, A_BASS] = ORG_A_PEOPLE.map((p) => p.id) as [
  string,
  string,
  string,
  string,
];
const [B_LIN, B_SOPRANO] = ORG_B_PEOPLE.map((p) => p.id) as [string, string];

const roleId = (orgId: string, orgPersonId: string, role: string) =>
  SYNTHETIC_ROLE_ASSIGNMENTS.find(
    (r) =>
      r.orgId === orgId && r.orgPersonId === orgPersonId && r.role === role,
  )?.id ?? '';

const inOrg = (actor: Actor = OPERATOR): CommandContext =>
  context({ orgId: ORG_A, actor });
const asSystem = (purpose: string) =>
  context({ orgId: ORG_A, actor: systemActor(purpose), source: 'system' });

async function seeded(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  await seedTaxonomy(migrator);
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
  xact_id: string;
}

const eventsOf = (migrator: Client) =>
  rowsOf<EventRow>(
    migrator,
    `select type, payload, command, xact_id::text from domain_event
     order by domain_event.xact_id, domain_event.seq`,
  );

const auditOf = (migrator: Client, table: string) =>
  rowsOf<{ op: string; row_id: string; xact_id: string }>(
    migrator,
    `select op, row_id, xact_id::text from audit_log
     where table_name = $1 order by audit_log.xact_id, audit_log.xact_seq`,
    [table],
  );

const STATE_TABLES = [
  'domain_event',
  'audit_log',
  'person_group',
  'group_membership',
  'position',
  'position_holder',
  'role_assignment',
  'org_settings',
] as const;

/** Row counts of org A's taxonomy tables, events, and audit rows. */
const snapshot = (migrator: Client) =>
  rowsOf<{ counts: Record<string, number> }>(
    migrator,
    `select json_build_object(${STATE_TABLES.map(
      (t) => `'${t}', (select count(*) from ${t})`,
    ).join(', ')}) as counts`,
  ).then((rows) => rows[0]?.counts);

const run = (pool: Pool, command: unknown, input: unknown, ctx = inOrg()) =>
  runCommand(pool, ctx, command as CommandDefinition, input);

const rejection = async (promise: Promise<unknown>) => {
  const error: unknown = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(CommandRejected);
  return error as CommandRejected;
};

/** A fact table's ranges for one person, as ISO strings, in time order. */
const rangesOf = (
  migrator: Client,
  table: 'group_membership' | 'position_holder' | 'role_assignment',
  where: string,
  params: unknown[],
) =>
  rowsOf<{ from: string; to: string | null }>(
    migrator,
    `select lower(valid_during)::text as from, upper(valid_during)::text as to from ${table}
     where ${where} order by lower(valid_during)`,
    params,
  ).then((rows) =>
    rows.map((r) => ({
      from: decodeInstant(r.from).toString(),
      to: r.to === null ? null : decodeInstant(r.to).toString(),
    })),
  );

interface Case {
  command: CommandDefinition;
  event: string;
  table: string;
  seeds: boolean;
  input: (n: number) => unknown;
  orgB: unknown;
  created?: string;
}

const CASES: Case[] = [
  {
    command: createGroupCommand,
    event: 'group.defined',
    table: 'person_group',
    seeds: true,
    input: (n) => ({ name: `Synthetic group ${String(n)}` }),
    orgB: undefined,
    created: 'groupId',
  },
  {
    command: updateGroupCommand,
    event: 'group.changed',
    table: 'person_group',
    seeds: false,
    input: (n) => ({ groupId: G.board, name: `Board ${String(n)}` }),
    orgB: { groupId: ORG_B_GROUPS.board, name: 'Renamed' },
  },
  {
    command: addGroupMemberCommand,
    event: 'group.member_added',
    table: 'group_membership',
    seeds: true,
    input: (n) => ({
      groupId: G.socialEmails,
      orgPersonId: n % 2 === 1 ? A_LIN : A_TENOR,
    }),
    orgB: { groupId: ORG_B_GROUPS.board, orgPersonId: A_LIN },
    created: 'groupMembershipId',
  },
  {
    command: removeGroupMemberCommand,
    event: 'group.member_removed',
    table: 'group_membership',
    seeds: false,
    input: () => ({ groupId: G.board, orgPersonId: A_LIN }),
    orgB: { groupId: ORG_B_GROUPS.board, orgPersonId: B_LIN },
  },
  {
    command: createPositionCommand,
    event: 'position.defined',
    table: 'position',
    seeds: true,
    input: (n) => ({ name: `Synthetic office ${String(n)}`, maxHolders: 2 }),
    orgB: undefined,
    created: 'positionId',
  },
  {
    command: updatePositionCommand,
    event: 'position.changed',
    table: 'position',
    seeds: false,
    input: (n) => ({ positionId: P.president, name: `President ${String(n)}` }),
    orgB: { positionId: ORG_B_POSITIONS.president, name: 'Renamed' },
  },
  {
    command: addPositionHolderCommand,
    event: 'position.holder_started',
    table: 'position_holder',
    seeds: true,
    input: (n) => ({
      positionId: P.sectionLeader,
      orgPersonId: n % 2 === 1 ? A_LIN : A_BASS,
    }),
    orgB: { positionId: ORG_B_POSITIONS.president, orgPersonId: A_LIN },
    created: 'positionHolderId',
  },
  {
    command: endPositionHolderCommand,
    event: 'position.holder_ended',
    table: 'position_holder',
    seeds: false,
    input: () => ({ positionId: P.president, orgPersonId: A_BASS }),
    orgB: { positionId: ORG_B_POSITIONS.president, orgPersonId: B_SOPRANO },
  },
  {
    command: grantRoleCommand,
    event: 'role_assignment.granted',
    table: 'role_assignment',
    seeds: true,
    input: (n) => ({
      orgPersonId: A_ALTO,
      role: n % 2 === 1 ? 'librarian' : 'membership_coordinator',
    }),
    orgB: { orgPersonId: B_SOPRANO, role: 'librarian' },
    created: 'roleAssignmentId',
  },
  {
    command: revokeRoleCommand,
    event: 'role_assignment.revoked',
    table: 'role_assignment',
    seeds: false,
    input: () => ({ roleAssignmentId: roleId(ORG_A, A_ALTO, 'member') }),
    orgB: { roleAssignmentId: roleId(ORG_B, B_SOPRANO, 'member') },
  },
];

describe('the registry', () => {
  test('lists every taxonomy command; the seeded ones list only seed.synthetic', () => {
    expect(commands).toEqual(expect.arrayContaining([...taxonomyCommands]));
    expect(CASES.map((c) => c.command)).toEqual([...taxonomyCommands]);
    expect(
      taxonomyCommands.filter((c) => c.system.length > 0).map((c) => c.type),
    ).toEqual([
      'group.create',
      'group.add_member',
      'position.create',
      'position.add_holder',
      'role.grant',
    ]);
    for (const command of taxonomyCommands) {
      expect(command.system).toEqual(
        command.system.length ? ['seed.synthetic'] : [],
      );
    }
  });
});

describe.each(CASES)('$command.type', (c) => {
  dbTest(
    'authorization: the operator, and seed.synthetic if listed; nobody else; org-B IDs are not found',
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
      if (c.seeds) {
        await run(pool, c.command, c.input(2), asSystem('seed.synthetic'));
      }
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
      const written = (await auditOf(migrator, c.table)).filter(
        (r) => r.xact_id === xact,
      );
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
    number,
  ][] = [
    [
      'group.create: a taken name',
      createGroupCommand,
      { name: 'Board' },
      'name_taken',
      409,
    ],
    [
      'group.update: a taken name',
      updateGroupCommand,
      { groupId: G.socialEmails, name: 'Board' },
      'name_taken',
      409,
    ],
    [
      'group.add_member: an expression group',
      addGroupMemberCommand,
      { groupId: G.expression, orgPersonId: A_TENOR },
      'group_not_manual',
      409,
    ],
    [
      'group.add_member: inside a closed past membership',
      addGroupMemberCommand,
      {
        groupId: G.chorusEmails,
        orgPersonId: A_LIN,
        at: '2026-01-01T00:00:00Z',
      },
      'fact_overlap',
      409,
    ],
    [
      'position.create: a taken name',
      createPositionCommand,
      { name: 'President' },
      'name_taken',
      409,
    ],
    [
      'position.update: a taken name',
      updatePositionCommand,
      { positionId: P.president, name: 'Section Leader' },
      'name_taken',
      409,
    ],
    [
      'position.update: lowering the limit below the current holders',
      updatePositionCommand,
      { positionId: P.sectionLeader, maxHolders: 1 },
      'max_holders_exceeded',
      409,
    ],
    [
      'position.add_holder: a second President',
      addPositionHolderCommand,
      { positionId: P.president, orgPersonId: A_LIN },
      'max_holders_exceeded',
      409,
    ],
    [
      'role.grant: a scoped org_admin',
      grantRoleCommand,
      { orgPersonId: A_ALTO, role: 'org_admin', scopeGroupId: G.sopranos },
      'invalid_role_scope',
      422,
    ],
    [
      'role.grant: a scoped member',
      grantRoleCommand,
      { orgPersonId: A_ALTO, role: 'member', scopeGroupId: G.sopranos },
      'invalid_role_scope',
      422,
    ],
    [
      'role.grant: production_manager without a production',
      grantRoleCommand,
      { orgPersonId: A_ALTO, role: 'production_manager' },
      'invalid_role_scope',
      422,
    ],
    [
      'role.grant: another role with a production',
      grantRoleCommand,
      {
        orgPersonId: A_ALTO,
        role: 'librarian',
        productionId: ORG_A_PRODUCTIONS.winter,
      },
      'invalid_role_scope',
      422,
    ],
    [
      'role.revoke: the last org-wide org_admin',
      revokeRoleCommand,
      { roleAssignmentId: roleId(ORG_A, A_LIN, 'org_admin') },
      'last_org_admin',
      409,
    ],
  ];

  dbTest(
    'each has its code and status, writes no state, event, or audit row, and quotes no input value',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const before = await snapshot(migrator);
      for (const [label, command, input, code, status] of cases) {
        const error = await rejection(run(pool, command, input));
        expect({ code: error.code, status: error.status }, label).toEqual({
          code,
          status,
        });
        const text = `${error.message} ${JSON.stringify(error)}`;
        for (const value of Object.values(input)) {
          if (typeof value === 'string' && value.length >= 8) {
            expect(text, label).not.toContain(value);
          }
        }
        expect(await snapshot(migrator), label).toEqual(before);
      }
      expect(new Set(cases.map((c) => c[3]))).toEqual(
        new Set([
          'name_taken',
          'group_not_manual',
          'fact_overlap',
          'max_holders_exceeded',
          'invalid_role_scope',
          'last_org_admin',
        ]),
      );
    },
  );
});

// Keep the first write uncommitted until Postgres sees the second command waiting on it.
async function concurrentChanges<I, O>(
  pool: Pool,
  command: CommandDefinition<string, I, O, DomainEvent>,
  first: NoInfer<I>,
  second: NoInfer<I>,
) {
  const written = Promise.withResolvers<undefined>();
  const holdFirst = defineCommand({
    ...command,
    async handler(tx, ctx, input) {
      const result = await command.handler(tx, ctx, input);
      written.resolve(undefined);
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
    runCommand(pool, inOrg(), holdFirst, first),
    written.promise.then(() => runCommand(pool, inOrg(), command, second)),
  ]);
}

describe('groups', () => {
  dbTest(
    'add_member and remove_member open and close at the given instant with one event each; repeats are no-ops',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const key = { groupId: G.socialEmails, orgPersonId: A_LIN };
      const opened = '2026-11-02T00:00:00Z';
      const closed = '2026-12-02T00:00:00Z';
      const steps: [CommandDefinition, string, string | null][] = [
        [addGroupMemberCommand, opened, 'group.member_added'],
        [addGroupMemberCommand, '2026-11-15T00:00:00Z', null],
        [removeGroupMemberCommand, closed, 'group.member_removed'],
        [removeGroupMemberCommand, '2026-12-15T00:00:00Z', null],
      ];
      for (const [command, at, event] of steps) {
        const seen = (await eventsOf(migrator)).length;
        const before = await snapshot(migrator);
        const result = (await run(pool, command, { ...key, at })) as {
          changed: boolean;
        };
        expect(result.changed, `${command.type} ${at}`).toBe(event !== null);
        const emitted = (await eventsOf(migrator)).slice(seen);
        expect(emitted.map((e) => [e.type, e.payload])).toEqual(
          event === null ? [] : [[event, { ...key, at }]],
        );
        if (event === null) expect(await snapshot(migrator)).toEqual(before);
      }
      expect(
        await rangesOf(
          migrator,
          'group_membership',
          'group_id = $1 and org_person_id = $2',
          [key.groupId, key.orgPersonId],
        ),
      ).toEqual([{ from: opened, to: closed }]);
    },
  );

  for (const { label, second } of [
    {
      label: 'identical inputs',
      second: { groupId: G.socialEmails, orgPersonId: A_LIN },
    },
    {
      label: 'uppercase UUIDs and a later instant',
      second: {
        groupId: G.socialEmails.toUpperCase(),
        orgPersonId: A_LIN.toUpperCase(),
        at: NOW.add({ seconds: 1 }).toString(),
      },
    },
  ]) {
    dbTest(
      `concurrent first add_member calls with ${label} return the same membership`,
      async ({ freshDb }) => {
        const { migrator, pool } = await seeded(freshDb);
        const key = { groupId: G.socialEmails, orgPersonId: A_LIN };
        const before = (await auditOf(migrator, 'group_membership')).length;
        const [added, repeat] = await concurrentChanges(
          pool,
          addGroupMemberCommand,
          key,
          second,
        );

        const { groupMembershipId } = added;
        expect(added.changed).toBe(true);
        expect(groupMembershipId).toEqual(expect.any(String));
        expect(repeat).toEqual({ changed: false, groupMembershipId });
        expect(
          await rowsOf(
            migrator,
            `select id, valid_during = tstzrange($4, null, '[)') as expected_range
             from group_membership
             where org_id = $1 and group_id = $2 and org_person_id = $3`,
            [ORG_A, key.groupId, key.orgPersonId, NOW.toString()],
          ),
        ).toEqual([{ id: groupMembershipId, expected_range: true }]);
        const events = await eventsOf(migrator);
        expect(events.map((e) => [e.type, e.command, e.payload])).toEqual([
          [
            'group.member_added',
            addGroupMemberCommand.type,
            { ...key, at: NOW.toString() },
          ],
        ]);
        expect(
          (await auditOf(migrator, 'group_membership')).slice(before),
        ).toEqual([
          {
            op: 'insert',
            row_id: groupMembershipId,
            xact_id: events[0]?.xact_id,
          },
        ]);
      },
    );
  }

  for (const { label, from, op } of [
    {
      label: 'close an active membership',
      from: '2026-10-01T00:00:00Z',
      op: 'update',
    },
    {
      label: 'delete a future membership',
      from: '2027-01-01T00:00:00Z',
      op: 'delete',
    },
  ]) {
    dbTest(
      `concurrent remove_member calls ${label} only once`,
      async ({ freshDb }) => {
        const { migrator, pool } = await seeded(freshDb);
        const key = { groupId: G.socialEmails, orgPersonId: A_LIN };
        const { groupMembershipId } = await runCommand(
          pool,
          inOrg(),
          addGroupMemberCommand,
          { ...key, at: from },
        );
        const before = (await auditOf(migrator, 'group_membership')).length;
        const results = await concurrentChanges(
          pool,
          removeGroupMemberCommand,
          key,
          {
            groupId: key.groupId.toUpperCase(),
            orgPersonId: key.orgPersonId.toUpperCase(),
          },
        );

        const events = (await eventsOf(migrator)).filter(
          (event) => event.type === 'group.member_removed',
        );
        expect(events.map((e) => [e.command, e.payload])).toEqual([
          [removeGroupMemberCommand.type, { ...key, at: NOW.toString() }],
        ]);
        expect(results).toEqual([{ changed: true }, { changed: false }]);
        expect(
          (await auditOf(migrator, 'group_membership')).slice(before),
        ).toEqual([
          { op, row_id: groupMembershipId, xact_id: events[0]?.xact_id },
        ]);
        expect(
          await rangesOf(
            migrator,
            'group_membership',
            'group_id = $1 and org_person_id = $2',
            [key.groupId, key.orgPersonId],
          ),
        ).toEqual(op === 'update' ? [{ from, to: NOW.toString() }] : []);
      },
    );
  }

  dbTest(
    'add_member before a future-dated membership deletes it (C6)',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const key = { groupId: G.socialEmails, orgPersonId: A_TENOR };
      await run(pool, addGroupMemberCommand, {
        ...key,
        at: '2027-01-01T00:00:00Z',
      });
      const { groupMembershipId } = (await run(
        pool,
        addGroupMemberCommand,
        key,
      )) as { groupMembershipId: string };
      expect(
        await rowsOf(
          migrator,
          'select id from group_membership where group_id = $1 and org_person_id = $2',
          [key.groupId, key.orgPersonId],
        ),
      ).toEqual([{ id: groupMembershipId }]);
      expect(
        await rangesOf(
          migrator,
          'group_membership',
          'group_id = $1 and org_person_id = $2',
          [key.groupId, key.orgPersonId],
        ),
      ).toEqual([{ from: NOW.toString(), to: null }]);
    },
  );
});

describe('recording history', () => {
  const seasons = {
    '2025-26': seasonRange(
      {
        startsOn: Temporal.PlainDate.from('2025-09-01'),
        endsOn: Temporal.PlainDate.from('2026-08-31'),
      },
      'America/New_York',
    ),
    '2026-27': seasonRange(
      {
        startsOn: Temporal.PlainDate.from('2026-09-01'),
        endsOn: Temporal.PlainDate.from('2027-08-31'),
      },
      'America/New_York',
    ),
  };

  const record = defineCommand({
    type: 'synthetic.record_taxonomy',
    scope: 'org',
    input: z.object({ season: z.enum(['2025-26', '2026-27']) }),
    authorize: () => Promise.resolve(),
    async handler(tx, ctx, input) {
      const validDuring = seasons[input.season];
      const membership = await recordGroupMembershipHistory(tx, ctx, {
        groupId: G.socialEmails,
        orgPersonId: A_LIN,
        validDuring,
      });
      const holder = await recordPositionHolderHistory(tx, ctx, {
        positionId: P.sectionCoordinator,
        orgPersonId: A_LIN,
        validDuring,
      });
      return { ...membership, ...holder };
    },
  });

  dbTest(
    'insert seasonRange() ranges for both seasons and return their IDs; an overlap is fact_overlap',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      for (const season of ['2025-26', '2026-27'] as const) {
        const ids = await runCommand(pool, inOrg(), record, { season });
        expect(
          await rowsOf(
            migrator,
            `select (select count(*) from group_membership where id = $1)::int as m,
                    (select count(*) from position_holder where id = $2)::int as h`,
            [ids.groupMembershipId, ids.positionHolderId],
          ),
        ).toEqual([{ m: 1, h: 1 }]);
      }
      const expected = (['2025-26', '2026-27'] as const).map((s) => ({
        from: seasons[s].from.toString(),
        to: seasons[s].to.toString(),
      }));
      expect(
        await rangesOf(
          migrator,
          'group_membership',
          'group_id = $1 and org_person_id = $2',
          [G.socialEmails, A_LIN],
        ),
      ).toEqual(expected);
      expect(
        await rangesOf(
          migrator,
          'position_holder',
          'position_id = $1 and org_person_id = $2',
          [P.sectionCoordinator, A_LIN],
        ),
      ).toEqual(expected);
      const events = await eventsOf(migrator);
      expect(events.map((e) => e.type)).toEqual([
        'group.member_added',
        'group.member_removed',
        'position.holder_started',
        'position.holder_ended',
        'group.member_added',
        'group.member_removed',
        'position.holder_started',
        'position.holder_ended',
      ]);
      const before = await snapshot(migrator);
      const error = await rejection(
        runCommand(pool, inOrg(), record, { season: '2026-27' }),
      );
      expect(error.code).toBe('fact_overlap');
      expect(await snapshot(migrator)).toEqual(before);
    },
  );
});

describe('positions: max_holders', () => {
  dbTest(
    'with max 2: a third concurrent holder fails; one starting after a holder ends succeeds; lowering to 1 fails',
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      const { positionId } = (await run(pool, createPositionCommand, {
        name: 'Synthetic Librarian',
        maxHolders: 2,
      })) as { positionId: string };
      for (const orgPersonId of [A_LIN, A_ALTO]) {
        await run(pool, addPositionHolderCommand, { positionId, orgPersonId });
      }
      expect(
        (
          await rejection(
            run(pool, addPositionHolderCommand, {
              positionId,
              orgPersonId: A_TENOR,
            }),
          )
        ).code,
      ).toBe('max_holders_exceeded');
      // Someone joining in the future still counts against the limit then.
      expect(
        (
          await rejection(
            run(pool, addPositionHolderCommand, {
              positionId,
              orgPersonId: A_TENOR,
              at: '2027-06-01T00:00:00Z',
            }),
          )
        ).code,
      ).toBe('max_holders_exceeded');
      await run(pool, endPositionHolderCommand, {
        positionId,
        orgPersonId: A_LIN,
        at: '2027-01-01T00:00:00Z',
      });
      await run(pool, addPositionHolderCommand, {
        positionId,
        orgPersonId: A_TENOR,
        at: '2027-01-01T00:00:00Z',
      });
      expect(
        (
          await rejection(
            run(pool, updatePositionCommand, { positionId, maxHolders: 1 }),
          )
        ).code,
      ).toBe('max_holders_exceeded');
      expect(
        await run(pool, updatePositionCommand, { positionId, maxHolders: 3 }),
      ).toEqual({ changed: ['max_holders'] });
    },
  );

  dbTest(
    'a limit increase that becomes a decrease while waiting rejects without changing the position or its holders',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const { positionId } = await runCommand(
        pool,
        inOrg(),
        createPositionCommand,
        {
          name: 'Synthetic Archivist',
          maxHolders: 1,
        },
      );
      const holders = [A_LIN, A_ALTO, A_TENOR];
      const filled = Promise.withResolvers<undefined>();
      const raiseAndFill = defineCommand({
        ...updatePositionCommand,
        async handler(tx, ctx, patch) {
          const result = await updatePositionCommand.handler(tx, ctx, patch);
          for (const orgPersonId of holders) {
            await addPositionHolder(tx, ctx, { positionId, orgPersonId });
          }
          filled.resolve(undefined);
          // Keep the new limit and holders uncommitted until the second writer blocks.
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
      await Promise.all([
        run(pool, raiseAndFill, { positionId, maxHolders: 3 }),
        filled.promise.then(async () => {
          await expect(
            run(pool, updatePositionCommand, { positionId, maxHolders: 2 }),
          ).rejects.toMatchObject({
            code: 'max_holders_exceeded',
            status: 409,
          });
        }),
      ]);

      expect(
        await rowsOf(
          migrator,
          `select p.max_holders, h.org_person_id from position p
           join position_holder h on h.org_id = p.org_id and h.position_id = p.id
           where p.org_id = $1 and p.id = $2 and h.valid_during @> $3::timestamptz
           order by h.org_person_id`,
          [ORG_A, positionId, NOW.toString()],
        ),
      ).toEqual(
        holders.toSorted().map((id) => ({ max_holders: 3, org_person_id: id })),
      );
      expect(
        (await eventsOf(migrator))
          .filter((e) => e.type === 'position.changed')
          .map((e) => e.payload),
      ).toEqual([{ positionId, changedFields: ['max_holders'] }]);
    },
  );

  dbTest(
    'repeating the current limit writes and emits nothing',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const before = await snapshot(migrator);
      expect(
        await run(pool, updatePositionCommand, {
          positionId: P.president,
          maxHolders: 1,
        }),
      ).toEqual({ changed: [] });
      expect(await snapshot(migrator)).toEqual(before);
    },
  );

  dbTest(
    'two concurrent add_holder calls on separate connections cannot both exceed the limit',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const { positionId } = (await run(pool, createPositionCommand, {
        name: 'Synthetic Treasurer',
        maxHolders: 1,
      })) as { positionId: string };
      const results = await Promise.allSettled(
        [A_LIN, A_ALTO, A_TENOR].map((orgPersonId) =>
          run(pool, addPositionHolderCommand, { positionId, orgPersonId }),
        ),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      for (const r of results) {
        if (r.status === 'rejected') {
          expect((r.reason as CommandRejected).code).toBe(
            'max_holders_exceeded',
          );
        }
      }
      expect(
        await rowsOf(
          migrator,
          'select count(*)::int as n from position_holder where position_id = $1',
          [positionId],
        ),
      ).toEqual([{ n: 1 }]);
    },
  );
});

describe('roles', () => {
  dbTest(
    'grant accepts a manual or an expression group scope, and a production for production_manager; a repeat is a no-op',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      for (const input of [
        { role: 'section_leader', scopeGroupId: G.board },
        { role: 'section_leader', scopeGroupId: G.expression },
        { role: 'librarian' },
        { role: 'production_manager', productionId: ORG_A_PRODUCTIONS.gig },
      ]) {
        const granted = (await run(pool, grantRoleCommand, {
          orgPersonId: A_ALTO,
          ...input,
        })) as { changed: boolean; roleAssignmentId: string };
        expect(granted.changed, input.role).toBe(true);
        const seen = (await eventsOf(migrator)).length;
        expect(
          await run(pool, grantRoleCommand, { orgPersonId: A_ALTO, ...input }),
        ).toEqual({
          changed: false,
          roleAssignmentId: granted.roleAssignmentId,
        });
        expect(await eventsOf(migrator)).toHaveLength(seen);
      }
      const [last] = (await eventsOf(migrator)).slice(-1);
      expect(last?.payload).toEqual({
        roleAssignmentId: expect.any(String) as unknown,
        orgPersonId: A_ALTO,
        role: 'production_manager',
        scopeGroupId: null,
        productionId: ORG_A_PRODUCTIONS.gig,
        at: NOW.toString(),
      });
    },
  );

  dbTest(
    'concurrent revocations of one active role assignment close it and emit only once',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const roleAssignmentId = roleId(ORG_A, A_ALTO, 'member');
      const before = (await auditOf(migrator, 'role_assignment')).length;
      const results = await concurrentChanges(
        pool,
        revokeRoleCommand,
        { roleAssignmentId },
        {
          roleAssignmentId: roleAssignmentId.toUpperCase(),
          at: NOW.add({ seconds: 1 }).toString(),
        },
      );

      expect.soft(results).toEqual([{ changed: true }, { changed: false }]);
      expect(
        await rangesOf(migrator, 'role_assignment', 'org_id = $1 and id = $2', [
          ORG_A,
          roleAssignmentId,
        ]),
      ).toEqual([{ from: '2025-09-01T04:00:00Z', to: NOW.toString() }]);
      const events = await eventsOf(migrator);
      expect(
        (await auditOf(migrator, 'role_assignment')).slice(before),
      ).toEqual([
        { op: 'update', row_id: roleAssignmentId, xact_id: events[0]?.xact_id },
      ]);
      expect(events.map((e) => [e.type, e.command, e.payload])).toEqual([
        [
          'role_assignment.revoked',
          revokeRoleCommand.type,
          {
            roleAssignmentId,
            orgPersonId: A_ALTO,
            role: 'member',
            at: NOW.toString(),
          },
        ],
      ]);
    },
  );

  dbTest(
    'revoking a grant at its start deletes it and emits a revocation',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const roleAssignmentId = roleId(ORG_A, A_ALTO, 'member');
      const at = '2025-09-01T04:00:00Z';
      expect(
        await run(pool, revokeRoleCommand, { roleAssignmentId, at }),
      ).toEqual({ changed: true });
      expect(
        await rangesOf(migrator, 'role_assignment', 'org_id = $1 and id = $2', [
          ORG_A,
          roleAssignmentId,
        ]),
      ).toEqual([]);
      expect(await eventsOf(migrator)).toMatchObject([
        { type: 'role_assignment.revoked', payload: { roleAssignmentId, at } },
      ]);
    },
  );

  dbTest(
    'revoking the last org-wide org_admin fails, a scoped role does not count, and a second admin allows it',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const admin = roleId(ORG_A, A_LIN, 'org_admin');
      await run(pool, grantRoleCommand, {
        orgPersonId: A_ALTO,
        role: 'section_leader',
        scopeGroupId: G.board,
      });
      expect(
        (
          await rejection(
            run(pool, revokeRoleCommand, { roleAssignmentId: admin }),
          )
        ).code,
      ).toBe('last_org_admin');
      // An admin who only starts later doesn't cover the gap.
      await run(pool, grantRoleCommand, {
        orgPersonId: A_BASS,
        role: 'org_admin',
        at: '2027-01-01T00:00:00Z',
      });
      expect(
        (
          await rejection(
            run(pool, revokeRoleCommand, { roleAssignmentId: admin }),
          )
        ).code,
      ).toBe('last_org_admin');
      expect(
        await run(pool, revokeRoleCommand, {
          roleAssignmentId: admin,
          at: '2027-01-01T00:00:00Z',
        }),
      ).toEqual({ changed: true });
      expect(
        await rangesOf(migrator, 'role_assignment', 'id = $1', [admin]),
      ).toEqual([{ from: '2025-09-01T04:00:00Z', to: '2027-01-01T00:00:00Z' }]);
      expect(
        await run(pool, revokeRoleCommand, { roleAssignmentId: admin }),
      ).toEqual({ changed: false });
    },
  );
});

describe('org_settings.update helpPositionId', () => {
  dbTest(
    'stores it, getOrgSettings() returns it, null clears it, and an org-B position is not found',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const settings = () =>
        asTenant(migrator, ORG_A, () =>
          getOrgSettings(drizzle({ client: migrator, schema })),
        );
      expect(
        await run(pool, updateOrgSettingsCommand, {
          helpPositionId: P.president,
        }),
      ).toEqual({ changed: ['help_position_id'] });
      expect((await settings()).helpPositionId).toBe(P.president);
      await expect(
        run(pool, updateOrgSettingsCommand, {
          helpPositionId: ORG_B_POSITIONS.president,
        }),
      ).rejects.toBeInstanceOf(CommandNotFound);
      expect(
        await run(pool, updateOrgSettingsCommand, { helpPositionId: null }),
      ).toEqual({ changed: ['help_position_id'] });
      expect((await settings()).helpPositionId).toBeNull();
    },
  );
});
