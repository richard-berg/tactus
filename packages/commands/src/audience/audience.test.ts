// Expression groups (#40): the DAG check, materialization, and the refresh trigger and jobs.
import {
  evaluateAudience,
  groupMembers,
  isInExpressionGroup,
  lockAudiences,
} from '@tactus/audience';
import { FixedClock, Temporal } from '@tactus/clock';
import { schema, sensitiveColumns, type Actor } from '@tactus/db';
import type { Expr } from '@tactus/domain';
import { createLogger, redactionPolicy } from '@tactus/observability';
import { captureLogs } from '@tactus/observability/testing';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_ENSEMBLES,
  ORG_A_GROUPS,
  ORG_A_PEOPLE,
  ORG_A_SECTIONS,
  ORG_B,
  ORG_B_GROUPS,
  ORG_B_PEOPLE,
  ORG_B_SECTIONS,
  PERSON_LINKED,
  PERSON_UNLINKED,
  seedRosters,
  seedTaxonomy,
  SYNTHETIC_OPERATOR,
} from '@tactus/test-db/fixtures';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { runOnce } from 'graphile-worker';
import type { Client, Pool } from 'pg';
import { describe, expect } from 'vitest';
import { z } from 'zod';
import type { CommandContext } from '../context.ts';
import {
  defineCommand,
  type CommandDefinition,
  type CommandTx,
} from '../define.ts';
import {
  CommandForbidden,
  CommandNotFound,
  CommandRejected,
  TimeTravelActiveError,
} from '../errors.ts';
import { extensions } from '../internal.ts';
import { cronHandlers, taskHandlers } from '../jobs/registry.ts';
import { createJobRunner } from '../jobs/runner.ts';
import { runCommand, withReadTransaction } from '../run.ts';
import { assignSectionCommand } from '../structure/index.ts';
import { systemActor } from '../system.ts';
import { createGroupCommand, revokeRoleCommand } from '../taxonomy/index.ts';
import { context } from '../testing/fixtures.ts';
import {
  refreshOrgAudiencesCommand,
  setGroupExpression,
  setGroupExpressionCommand,
} from './index.ts';

const NOW = Temporal.Instant.from('2026-11-15T17:00:00Z');
const OPERATOR: Actor = { kind: 'person', id: SYNTHETIC_OPERATOR };
const [A_LIN, A_ALTO, A_TENOR, A_BASS] = ORG_A_PEOPLE.map((p) => p.id) as [
  string,
  string,
  string,
  string,
];
const [B_LIN] = ORG_B_PEOPLE.map((p) => p.id) as [string];
const S = ORG_A_SECTIONS;

const inOrg = (orgId = ORG_A, now = NOW): CommandContext =>
  context({ orgId, actor: OPERATOR, clock: new FixedClock(now) });
const asJob = (orgId = ORG_A, now = NOW): CommandContext =>
  context({
    orgId,
    actor: systemActor('job.audience.refresh_org'),
    source: 'system',
    clock: new FixedClock(now),
  });

const section = (id: string): Expr => ({ kind: 'inSection', section: id });
const inGroup = (group: string): Expr => ({ kind: 'inGroup', group });
const or = (...of: Expr[]): Expr => ({ kind: 'or', of });
const expr = (root: Expr) => ({ version: 1 as const, root });

async function seeded(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  await seedTaxonomy(migrator);
  const pool = freshDb.appPool();
  const run = <I, O>(
    command: CommandDefinition<string, I, O>,
    input: unknown,
    ctx = inOrg(),
  ) => runCommand(pool, ctx, command, input);
  let names = 0;
  /** A new expression group, through `group.create`. */
  const group = async (root: Expr, ctx = inOrg()) => {
    names += 1;
    const { groupId } = await run(
      createGroupCommand,
      {
        name: `Expression ${String(names)}`,
        kind: 'expression',
        expression: expr(root),
      },
      ctx,
    );
    return groupId;
  };
  const set = (groupId: string, root: Expr | null, ctx = inOrg()) =>
    run(
      setGroupExpressionCommand,
      { groupId, expression: root === null ? null : expr(root) },
      ctx,
    );
  const refresh = (ctx = asJob()) => run(refreshOrgAudiencesCommand, {}, ctx);
  return { migrator, pool, run, group, set, refresh };
}

/** Rows of `sql` as the migrator, with `orgId` as the tenant. */
const rowsOf = <T>(
  migrator: Client,
  sql: string,
  params: unknown[] = [],
  orgId = ORG_A,
) =>
  asTenant(migrator, orgId, async () => {
    const { rows } = await migrator.query(sql, params);
    return rows as T[];
  });

const membersOf = (migrator: Client, groupId: string, orgId = ORG_A) =>
  rowsOf<{ id: string; person: string }>(
    migrator,
    `select id, org_person_id as person from audience_member
     where group_id = $1 order by org_person_id`,
    [groupId],
    orgId,
  );
const peopleOf = async (migrator: Client, groupId: string) =>
  (await membersOf(migrator, groupId)).map((row) => row.person);

interface RefreshRow {
  status: string;
  error_code: string | null;
  member_count: number;
  members_as_of: string;
}
const refreshOf = async (migrator: Client, groupId: string) =>
  (
    await rowsOf<RefreshRow>(
      migrator,
      `select status, error_code, member_count,
         to_char(members_as_of at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as members_as_of
       from audience_refresh where group_id = $1`,
      [groupId],
    )
  )[0];

const eventsOf = (migrator: Client, orgId = ORG_A) =>
  rowsOf<{ type: string; payload: Record<string, unknown>; xact: string }>(
    migrator,
    `select type, payload, xact_id::text as xact from domain_event
     order by xact_id, seq`,
    [],
    orgId,
  );

/** How many rows a refresh or save could have written. */
const writes = async (migrator: Client) =>
  (
    await rowsOf<{ counts: Record<string, number> }>(
      migrator,
      `select json_build_object(
         'audit', (select count(*) from audit_log),
         'events', (select count(*) from domain_event)) as counts`,
    )
  )[0]?.counts;

const jobs = async (migrator: Client) =>
  (
    await migrator.query<{
      task: string;
      key: string | null;
      org: string | null;
      run_at: string;
    }>(
      `select j.task_identifier as task, j.key, p.payload->>'orgId' as org,
         to_char(j.run_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as run_at
       from graphile_worker.jobs j join graphile_worker._private_jobs p using (id)
       order by j.key`,
    )
  ).rows;

const rejection = async (promise: Promise<unknown>) => {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(CommandRejected);
  return error as CommandRejected;
};

/** Inserts an expression group directly, past the command's checks. */
const insertGroup = (
  migrator: Client,
  id: string,
  name: string,
  root: unknown,
) =>
  rowsOf(
    migrator,
    `insert into person_group (org_id, id, name, kind, expression)
     values ($1, $2, $3, 'expression', $4)`,
    [ORG_A, id, name, JSON.stringify({ version: 1, root })],
  );

const id = (n: number) => `01920000-0000-7000-8000-00000000a00${String(n)}`;

describe('invariant 8: expression groups form a directed acyclic graph', () => {
  dbTest(
    'invariant 8: rejects each kind of cycle with group_cycle, naming the groups in order, and writes nothing',
    async ({ freshDb }) => {
      const t = await seeded(freshDb);
      const a = await t.group(section(S.soprano));
      const b = await t.group(section(S.alto));
      const c = await t.group(section(S.tenor));

      const refused = async (groupId: string, root: Expr, cycle: string[]) => {
        const before = await writes(t.migrator);
        const error = await rejection(t.set(groupId, root));
        expect(error.code).toBe('group_cycle');
        expect(error.problemDetails).toEqual({ cycle });
        expect(await writes(t.migrator)).toEqual(before);
      };

      await refused(a, inGroup(a), [a]);
      await t.set(a, inGroup(b));
      await refused(b, inGroup(a), [b, a]);
      // A → B → C, then C → A nested inside and, or, and not.
      await t.set(b, inGroup(c));
      await refused(
        c,
        {
          kind: 'and',
          of: [
            section(S.bass),
            or(section(S.alto), { kind: 'not', of: inGroup(a) }),
          ],
        },
        [c, a, b],
      );
      await refused(
        c,
        {
          kind: 'performed',
          within: { kind: 'dates', from: '2026-01-01', through: null },
          where: { kind: 'inGroup', group: a, at: { kind: 'now' } },
          op: 'gte',
          n: 1,
        },
        [c, a, b],
      );
    },
  );

  dbTest(
    "invariant 8: an upper-case groupId can't slip a cycle past the check",
    async ({ freshDb }) => {
      const t = await seeded(freshDb);
      const a = await t.group(section(S.soprano));
      const b = await t.group(section(S.alto));
      // Upper case only differs from the stored ID if it has a letter.
      expect([a, b].map((g) => g.toUpperCase())).not.toEqual([a, b]);
      await t.set(a, inGroup(b));

      for (const [groupId, root, cycle] of [
        [a.toUpperCase(), inGroup(a), [a]],
        [b.toUpperCase(), inGroup(a), [b, a]],
      ] as const) {
        const before = await writes(t.migrator);
        const error = await rejection(t.set(groupId, root));
        expect(error.code).toBe('group_cycle');
        expect(error.status).toBe(409);
        expect(error.problemDetails).toEqual({ cycle });
        expect(await writes(t.migrator)).toEqual(before);
      }

      // Events and live reads use the stored ID too.
      await t.set(b.toUpperCase(), section(S.tenor));
      expect((await eventsOf(t.migrator)).at(-1)?.payload['groupId']).toBe(b);
      const client = await freshDb.app();
      await asTenant(client, ORG_A, async () => {
        expect(
          await groupMembers(client, {
            orgId: ORG_A,
            groupId: b.toUpperCase(),
            now: NOW,
            live: true,
          }),
        ).toEqual([A_TENOR]);
      });
    },
  );

  dbTest(
    'invariant 8: accepts a chain of five, a diamond, references to manual groups, and removing an edge',
    async ({ freshDb }) => {
      const t = await seeded(freshDb);
      const manual = ORG_A_GROUPS.board;
      // A chain of five.
      let previous = await t.group(inGroup(manual));
      for (let i = 0; i < 4; i += 1)
        previous = await t.group(inGroup(previous));
      expect(await peopleOf(t.migrator, previous)).toEqual([A_LIN, A_BASS]);
      // A diamond.
      const d = await t.group(or(inGroup(manual), section(S.tenor)));
      const b = await t.group(inGroup(d));
      const c = await t.group(or(inGroup(d), inGroup(manual)));
      const a = await t.group(or(inGroup(b), inGroup(c), inGroup(manual)));
      expect(await peopleOf(t.migrator, a)).toEqual([A_LIN, A_TENOR, A_BASS]);
      // Removing an edge.
      await t.set(a, inGroup(b));
      await t.set(a, section(S.alto));
      expect(await peopleOf(t.migrator, a)).toEqual([A_ALTO]);
    },
  );

  dbTest(
    'invariant 8: concurrent saves in one org are serialized; another org is not blocked',
    async ({ freshDb }) => {
      const t = await seeded(freshDb);
      const a = await t.group(section(S.soprano));
      const b = await t.group(section(S.alto));
      const orgB = await t.group(section(ORG_B_SECTIONS.soprano), inOrg(ORG_B));

      const gate = Promise.withResolvers<undefined>();
      const saved = Promise.withResolvers<CommandTx>();
      const holdOpen = defineCommand({
        type: 'synthetic.hold_save',
        scope: 'org',
        input: z.object({}),
        authorize: () => Promise.resolve(),
        async handler(tx, ctx) {
          await setGroupExpression(tx, ctx, {
            groupId: a,
            expression: expr(inGroup(b)),
          });
          saved.resolve(tx);
          await gate.promise;
        },
      });
      const first = t.run(holdOpen, {});
      let settled = false;
      let second: Promise<unknown> | undefined;
      let otherSave: Promise<unknown> | undefined;
      try {
        const firstTx = await saved.promise;
        second = t.set(b, inGroup(a)).then(
          () => undefined,
          (error: unknown) => error,
        );
        void second.then(() => (settled = true));
        // Another org saves while org A's lock is held.
        await t.set(orgB, section(ORG_B_SECTIONS.alto), inOrg(ORG_B));
        // pg_locks spans the whole server. Count only saves blocked by this holder.
        const waiters = async (holder: Pick<CommandTx, 'execute'>) => {
          const { rows } = await holder.execute(sql`
            select 1 from pg_locks
            where locktype = 'advisory' and not granted
              and pg_backend_pid() = any(pg_blocking_pids(pid))
          `);
          return rows;
        };

        // Keep an unrelated advisory waiter active, as a parallel test can do.
        await asTenant(t.migrator, ORG_B, async () => {
          const other = drizzle({ client: t.migrator });
          await lockAudiences(other, ORG_B);
          otherSave = t
            .set(orgB, section(ORG_B_SECTIONS.tenor), inOrg(ORG_B))
            .catch((error: unknown) => error);
          await expect
            .poll(() => waiters(other), { timeout: 5000 })
            .toHaveLength(1);
          await expect
            .poll(() => waiters(firstTx), { timeout: 5000 })
            .toHaveLength(1);
          expect(settled).toBe(false);
        });
      } finally {
        gate.resolve(undefined);
        await first;
      }
      expect(await second).toMatchObject({ code: 'group_cycle' });
      expect(await otherSave).toEqual({ changed: true });
    },
  );

  dbTest(
    'set_expression(null) on a referenced group succeeds; a group with members can take no expression; deleting a group cascades',
    async ({ freshDb }) => {
      const t = await seeded(freshDb);
      const a = await t.group(section(S.soprano));
      const b = await t.group(or(inGroup(a), section(S.tenor)));
      await t.set(a, null);
      await t.refresh();
      expect(await peopleOf(t.migrator, b)).toEqual([A_TENOR]);

      const error = await rejection(
        t.set(ORG_A_GROUPS.board, section(S.soprano)),
      );
      expect(error.code).toBe('group_has_members');

      await rowsOf(t.migrator, 'delete from person_group where id = $1', [b]);
      expect(await membersOf(t.migrator, b)).toEqual([]);
      expect(await refreshOf(t.migrator, b)).toBeUndefined();
    },
  );

  dbTest(
    'a group referenced asOf a past date is re-evaluated then, never read from audience_member',
    async ({ freshDb }) => {
      const t = await seeded(freshDb);
      const g = await t.group(section(S.soprano));
      // A_LIN was in S1, so a soprano, on 2026-06-01 too.
      const h = await t.group({
        kind: 'inGroup',
        group: g,
        at: { kind: 'asOf', date: '2026-06-01' },
      });
      await rowsOf(
        t.migrator,
        'update audience_member set org_person_id = $1 where group_id = $2',
        [A_BASS, g],
      );
      await t.set(h, {
        kind: 'and',
        of: [
          {
            kind: 'inGroup',
            group: g,
            at: { kind: 'asOf', date: '2026-06-01' },
          },
        ],
      });
      expect(await peopleOf(t.migrator, h)).toEqual([A_LIN]);
    },
  );

  dbTest(
    'an invalid expression is invalid_audience with issue codes and paths, and no input values',
    async ({ freshDb }) => {
      const t = await seeded(freshDb);
      const unknown = id(1);
      const field = id(2);
      await rowsOf(
        t.migrator,
        `insert into custom_field_def (org_id, id, entity, key, label, type, data_class,
           visibility, member_editable, sort_order)
         values ($1, $2, 'org_person', 'synthetic_secret', 'Secret', 'text', 'sensitive',
           'admins', false, 1)`,
        [ORG_A, field],
      );
      const cases: [Expr | Record<string, unknown>, unknown][] = [
        [
          section(unknown),
          { code: 'unknownReference', path: ['root', 'section'] },
        ],
        [
          {
            kind: 'customField',
            field,
            test: { op: 'eq', value: 'planted-value' },
          },
          { code: 'sensitiveField', path: ['root', 'test'] },
        ],
        [
          { kind: 'inSection', section: S.alto, at: { kind: 'atFact' } },
          { code: 'atFactOutsideHistory', path: ['root', 'at'] },
        ],
        [
          {
            kind: 'roster',
            production: { kind: 'subjectPrevious' },
            state: { category: 'on_roster' },
          },
          { code: 'subjectRefOutsideRule', path: ['root', 'production'] },
        ],
      ];
      for (const [root, issue] of cases) {
        const before = await writes(t.migrator);
        const error = await rejection(
          t.run(createGroupCommand, {
            name: 'Invalid',
            kind: 'expression',
            expression: { version: 1, root },
          }),
        );
        expect(error.code).toBe('invalid_audience');
        expect(error.status).toBe(422);
        expect(error.problemDetails).toEqual({ issues: [issue] });
        expect(JSON.stringify(error)).not.toContain('planted-value');
        expect(await writes(t.migrator)).toEqual(before);
      }
    },
  );
});

describe('manual groups referenced during a range', () => {
  const range = { kind: 'dates', from: '2026-01-01', through: null } as const;
  const during = (group: string): Expr => ({
    kind: 'inGroup',
    group,
    at: { kind: 'during', range },
  });

  dbTest(
    'rejects conversion with only the affected directory IDs, preserving the group, memberships, refreshes and events',
    async ({ freshDb }) => {
      const t = await seeded(freshDb);
      const { groupId } = await t.run(createGroupCommand, { name: 'Manual' });
      const a = await t.group(
        or(section(S.alto), during(groupId), during(groupId)),
      );
      const b = await t.group({
        kind: 'performed',
        within: range,
        where: { kind: 'not', of: during(groupId) },
        op: 'gte',
        n: 1,
      });
      await t.group(inGroup(groupId));
      await t.group(inGroup(a));
      // The same manual ID in another tenant has a distinct dependent.
      await rowsOf(
        t.migrator,
        `insert into person_group (org_id, id, name, kind)
         values ($1, $2, 'Manual', 'manual')`,
        [ORG_B, groupId],
        ORG_B,
      );
      const foreign = await t.group(during(groupId), inOrg(ORG_B));

      const before = await writes(t.migrator);
      const members = await membersOf(t.migrator, a);
      const state = await refreshOf(t.migrator, a);
      expect(state?.status).toBe('ok');
      const proposed = section(S.tenor);
      for (const ctx of [
        inOrg(),
        { ...inOrg(), actor: { kind: 'person' as const, id: PERSON_LINKED } },
      ]) {
        const error = await rejection(
          t.set(groupId.toUpperCase(), proposed, ctx),
        );
        expect(error.code).toBe('group_referenced_during');
        expect(error.status).toBe(409);
        expect(error.problemDetails).toEqual({ groupIds: [a, b].sort() });
        expect(JSON.stringify(error)).not.toContain(foreign);
      }
      await expect(
        t.set(groupId, proposed, {
          ...inOrg(),
          actor: { kind: 'person', id: PERSON_UNLINKED },
        }),
      ).rejects.toBeInstanceOf(CommandForbidden);
      expect(await t.set(groupId, null)).toEqual({ changed: false });
      expect(await writes(t.migrator)).toEqual(before);
      expect(await refreshOf(t.migrator, groupId)).toBeUndefined();
      expect(await refreshOf(t.migrator, a)).toEqual(state);
      expect(await membersOf(t.migrator, a)).toEqual(members);
      await t.refresh();
      expect((await refreshOf(t.migrator, b))?.status).toBe('ok');

      // Removing the last conflicting reference permits conversion, even
      // while the other tenant still depends on its own manual group.
      await t.set(a, inGroup(groupId));
      await t.set(b, null);
      expect(await t.set(groupId, proposed)).toEqual({ changed: true });
      expect(await peopleOf(t.migrator, groupId)).toEqual([A_TENOR]);
    },
  );

  dbTest(
    'allows default time, now, asOf and during references to other groups',
    async ({ freshDb }) => {
      const t = await seeded(freshDb);
      const { groupId } = await t.run(createGroupCommand, { name: 'Manual' });
      const dependent = await t.group(
        or(
          inGroup(groupId),
          { kind: 'inGroup', group: groupId, at: { kind: 'now' } },
          {
            kind: 'inGroup',
            group: groupId,
            at: { kind: 'asOf', date: '2026-06-01' },
          },
          during(ORG_A_GROUPS.board),
        ),
      );
      expect(await t.set(groupId, section(S.tenor))).toEqual({ changed: true });
      await t.refresh();
      expect((await refreshOf(t.migrator, dependent))?.status).toBe('ok');
      expect(await peopleOf(t.migrator, dependent)).toContain(A_TENOR);
    },
  );

  dbTest(
    'a concurrent conversion and during reference cannot both commit',
    async ({ freshDb }) => {
      const t = await seeded(freshDb);
      const { groupId } = await t.run(createGroupCommand, { name: 'Manual' });
      const dependent = await t.group(section(S.alto));
      const [convert, reference] = await Promise.allSettled([
        t.set(groupId, section(S.tenor)),
        t.set(dependent, during(groupId)),
      ]);
      if (convert.status === 'fulfilled') {
        expect(reference).toMatchObject({
          status: 'rejected',
          reason: {
            code: 'invalid_audience',
            problemDetails: {
              issues: [{ code: 'expressionGroupDuring', path: ['root'] }],
            },
          },
        });
      } else {
        expect(reference.status).toBe('fulfilled');
        expect(convert.reason).toMatchObject({
          code: 'group_referenced_during',
          problemDetails: { groupIds: [dependent] },
        });
      }
      await t.refresh();
      expect((await refreshOf(t.migrator, dependent))?.status).toBe('ok');
    },
  );
});

describe('materialization', () => {
  dbTest(
    "creating a group writes its members, its status, and one event, in the save's transaction",
    async ({ freshDb }) => {
      const t = await seeded(freshDb);
      const root = or(section(S.soprano), section(S.tenor));
      const g = await t.group(root);
      expect(await peopleOf(t.migrator, g)).toEqual([A_LIN, A_TENOR]);
      const client = await freshDb.app();
      await asTenant(client, ORG_A, async () => {
        expect(
          await evaluateAudience(client, expr(root), {
            orgId: ORG_A,
            now: NOW,
          }),
        ).toEqual([A_LIN, A_TENOR]);
      });
      expect(await refreshOf(t.migrator, g)).toEqual({
        status: 'ok',
        error_code: null,
        member_count: 2,
        members_as_of: '2026-11-15T17:00:00Z',
      });
      const events = await eventsOf(t.migrator);
      expect(events.map((e) => [e.type, e.payload])).toEqual([
        [
          'group.defined',
          { groupId: g, name: 'Expression 1', kind: 'expression' },
        ],
        [
          'audience.membership_changed',
          { groupId: g, added: [A_LIN, A_TENOR], removed: [] },
        ],
      ]);
      const audit = await rowsOf<{ xact: string }>(
        t.migrator,
        `select distinct xact_id::text as xact from audit_log
         where table_name in ('audience_member', 'audience_refresh')`,
      );
      expect(audit).toEqual([{ xact: events[0]?.xact }]);
    },
  );

  dbTest(
    'editing writes only the difference; a second save of the same expression is a no-op',
    async ({ freshDb }) => {
      const t = await seeded(freshDb);
      const g = await t.group(or(section(S.soprano), section(S.tenor)));
      const before = await membersOf(t.migrator, g);
      const rows = () =>
        rowsOf<{ op: string; n: number }>(
          t.migrator,
          `select op, count(*)::int as n from audit_log
           where table_name = 'audience_member' group by op order by op`,
        );
      expect(await rows()).toEqual([{ op: 'insert', n: 2 }]);

      await t.set(g, or(section(S.tenor), section(S.bass)));
      const after = await membersOf(t.migrator, g);
      expect(after.map((r) => r.person)).toEqual([A_TENOR, A_BASS]);
      expect(after[0]).toEqual(before[1]);
      expect(await rows()).toEqual([
        { op: 'delete', n: 1 },
        { op: 'insert', n: 3 },
      ]);
      const events = await eventsOf(t.migrator);
      expect(events.slice(-2).map((e) => [e.type, e.payload])).toEqual([
        ['group.expression_changed', { groupId: g, kind: 'expression' }],
        [
          'audience.membership_changed',
          { groupId: g, added: [A_BASS], removed: [A_LIN] },
        ],
      ]);

      const count = await writes(t.migrator);
      expect(await t.set(g, or(section(S.tenor), section(S.bass)))).toEqual({
        changed: false,
      });
      expect(await writes(t.migrator)).toEqual(count);
    },
  );

  dbTest(
    'a refresh that changes nothing writes no row, audit row, or event',
    async ({ freshDb }) => {
      const t = await seeded(freshDb);
      await t.group(section(S.soprano));
      // The first refresh records the fixture's unreadable group as failed.
      await t.refresh();
      const before = await writes(t.migrator);
      await t.refresh(asJob(ORG_A, NOW.add({ hours: 1 })));
      expect(await writes(t.migrator)).toEqual(before);
    },
  );

  dbTest(
    'set_expression(null) deletes the rows, and an expression refreshes them again; no event has the AST',
    async ({ freshDb }) => {
      const t = await seeded(freshDb);
      const g = await t.group(section(S.soprano));
      await t.set(g, null);
      expect(await membersOf(t.migrator, g)).toEqual([]);
      expect(await refreshOf(t.migrator, g)).toBeUndefined();
      expect((await eventsOf(t.migrator)).at(-1)).toMatchObject({
        type: 'group.expression_changed',
        payload: { groupId: g, kind: 'manual' },
      });
      expect(await t.set(g, null)).toEqual({ changed: false });
      await t.set(g, section(S.alto));
      expect(await peopleOf(t.migrator, g)).toEqual([A_ALTO]);
      expect(JSON.stringify(await eventsOf(t.migrator))).not.toContain(S.alto);
    },
  );

  dbTest(
    'a dependent group is correct after either one changes, once the job has run',
    async ({ freshDb }) => {
      const t = await seeded(freshDb);
      const a = await t.group(section(S.soprano));
      const b = await t.group(or(inGroup(a), section(S.tenor)));
      await t.set(a, section(S.alto));
      await t.refresh();
      expect(await peopleOf(t.migrator, b)).toEqual([A_ALTO, A_TENOR]);
      await t.set(b, or(inGroup(a), section(S.bass)));
      expect(await peopleOf(t.migrator, b)).toEqual([A_ALTO, A_BASS]);
    },
  );

  dbTest(
    'records a failure, keeps the members, and refreshes the other groups',
    async ({ freshDb }) => {
      const t = await seeded(freshDb);
      const [dangling, first, second, good] = [3, 4, 5, 7].map(id) as [
        string,
        string,
        string,
        string,
      ];
      await insertGroup(t.migrator, dangling, 'Dangling', section(id(1)));
      await insertGroup(t.migrator, first, 'Cycle 1', inGroup(second));
      await insertGroup(t.migrator, second, 'Cycle 2', inGroup(first));
      await insertGroup(t.migrator, good, 'Good', section(S.tenor));
      await rowsOf(
        t.migrator,
        `insert into audience_member (org_id, id, group_id, org_person_id)
         values ($1, $2, $3, $4)`,
        [ORG_A, id(8), dangling, A_BASS],
      );
      await t.refresh();
      for (const [groupId, code] of [
        [dangling, 'unknownReference'],
        [first, 'groupCycle'],
        [second, 'groupCycle'],
        // The fixture's placeholder expression.
        [ORG_A_GROUPS.expression, 'invalidShape'],
      ] as const) {
        expect(await refreshOf(t.migrator, groupId)).toMatchObject({
          status: 'failed',
          error_code: code,
        });
      }
      expect(await peopleOf(t.migrator, dangling)).toEqual([A_BASS]);
      expect(await refreshOf(t.migrator, dangling)).toMatchObject({
        member_count: 1,
      });
      expect(await peopleOf(t.migrator, good)).toEqual([A_TENOR]);

      // A corrupt cycle elsewhere doesn't block an unrelated save.
      await t.set(good, section(S.alto));
      await rowsOf(
        t.migrator,
        'update person_group set expression = $1 where id = $2',
        [JSON.stringify(expr(section(S.bass))), dangling],
      );
      await t.refresh();
      expect(await refreshOf(t.migrator, dangling)).toMatchObject({
        status: 'ok',
        error_code: null,
        member_count: 1,
      });
    },
  );

  dbTest(
    "a refresh never touches another org, and the app can't see another org's rows",
    async ({ freshDb }) => {
      const t = await seeded(freshDb);
      const b = await t.group(section(ORG_B_SECTIONS.tenor), inOrg(ORG_B));
      expect(
        (await membersOf(t.migrator, b, ORG_B)).map((r) => r.person),
      ).toEqual([B_LIN]);
      await rowsOf(
        t.migrator,
        'delete from audience_member where group_id = $1',
        [b],
        ORG_B,
      );
      const before = await eventsOf(t.migrator, ORG_B);
      await t.refresh();
      expect(await membersOf(t.migrator, b, ORG_B)).toEqual([]);
      expect(await eventsOf(t.migrator, ORG_B)).toEqual(before);

      await t.refresh(asJob(ORG_B));
      const client = await freshDb.app();
      await asTenant(client, ORG_A, async () => {
        const { rows } = await client.query(
          'select 1 from audience_member where group_id = $1',
          [b],
        );
        expect(rows).toEqual([]);
      });
      await expect(t.set(b, section(S.alto))).rejects.toBeInstanceOf(
        CommandNotFound,
      );
      await expect(
        t.set(ORG_B_GROUPS.board, section(S.alto)),
      ).rejects.toBeInstanceOf(CommandNotFound);
    },
  );

  dbTest(
    'groupMembers(): materialized or memberships when not live; evaluated at the instant when live; a stale table never fools isInExpressionGroup()',
    async ({ freshDb }) => {
      const t = await seeded(freshDb);
      const g = await t.group(section(S.soprano));
      await rowsOf(
        t.migrator,
        'update audience_member set org_person_id = $1 where group_id = $2',
        [A_BASS, g],
      );
      const client = await freshDb.app();
      const args = { orgId: ORG_A, now: NOW };
      await asTenant(client, ORG_A, async () => {
        const members = (groupId: string, live: boolean, now = NOW) =>
          groupMembers(client, { ...args, groupId, now, live });
        expect(await members(g, false)).toEqual([A_BASS]);
        expect(await members(g, true)).toEqual([A_LIN]);
        expect(await members(ORG_A_GROUPS.board, false)).toEqual([
          A_LIN,
          A_BASS,
        ]);
        // Before the board's memberships began.
        const past = Temporal.Instant.from('2026-10-01T00:00:00Z');
        expect(await members(ORG_A_GROUPS.board, false, past)).toEqual([]);
        expect(await members(ORG_A_GROUPS.board, true, past)).toEqual([]);
        await expect(members(ORG_B_GROUPS.board, false)).rejects.toMatchObject({
          code: 'unknownReference',
        });
        for (const [orgPersonId, expected] of [
          [A_LIN, true],
          [A_BASS, false],
        ] as const) {
          expect(
            await isInExpressionGroup(client, {
              orgId: ORG_A,
              groupId: g,
              orgPersonId,
              at: NOW,
            }),
          ).toBe(expected);
        }
      });

      // A read path's executor works too, read only under time travel.
      await withReadTransaction(
        t.pool,
        { ...inOrg(), timeTravel: { instant: NOW } },
        async (db) => {
          const members = (live: boolean) =>
            groupMembers(db, { ...args, groupId: g, live });
          expect(await members(false)).toEqual([A_BASS]);
          expect(await members(true)).toEqual([A_LIN]);
        },
      );
    },
  );
});

describe('refresh triggers and jobs', () => {
  const assign = (orgPersonId: string, sectionId: string | null, at?: string) =>
    ({
      orgPersonId,
      ensembleId: ORG_A_ENSEMBLES.chorus,
      sectionId,
      ...(at === undefined ? {} : { at }),
    }) as const;

  dbTest(
    "another command's events enqueue the org's refresh in its transaction",
    async ({ freshDb }) => {
      const t = await seeded(freshDb);
      const failing = () => Promise.reject(new CommandRejected('synthetic'));
      extensions.postHandlerHooks.push(failing);
      try {
        await rejection(t.run(assignSectionCommand, assign(A_ALTO, S.s1)));
      } finally {
        extensions.postHandlerHooks.pop();
      }
      expect(await jobs(t.migrator)).toEqual([]);

      await t.run(assignSectionCommand, assign(A_ALTO, S.s1));
      expect(await jobs(t.migrator)).toEqual([
        {
          task: 'audience.refresh_org',
          key: `audience.refresh_org:${ORG_A}`,
          org: ORG_A,
          run_at: '2026-11-15T17:00:10.000Z',
        },
      ]);
    },
  );

  dbTest(
    "a burst leaves one job per org, at the first change's time plus 10 seconds",
    async ({ freshDb }) => {
      const t = await seeded(freshDb);
      for (let i = 0; i < 10; i += 1) {
        await t.run(
          createGroupCommand,
          { name: `Burst ${String(i)}` },
          inOrg(ORG_A, NOW.add({ milliseconds: i * 100 })),
        );
      }
      await t.run(
        createGroupCommand,
        { name: 'Burst' },
        inOrg(ORG_B, NOW.add({ seconds: 1 })),
      );
      expect((await jobs(t.migrator)).map((j) => [j.org, j.run_at])).toEqual([
        [ORG_A, '2026-11-15T17:00:10.000Z'],
        [ORG_B, '2026-11-15T17:00:11.000Z'],
      ]);
    },
  );

  async function worker(
    freshDb: FreshDb,
    pool: Pool,
    now: Temporal.Instant,
    tasks = taskHandlers,
  ) {
    const clock = new FixedClock(now);
    const migrator = await freshDb.migrator();
    const queue = await freshDb.worker();
    const workerPool = freshDb.workerPool();
    const runner = createJobRunner({
      pool,
      clock,
      log: createLogger({
        clock,
        policy: redactionPolicy(sensitiveColumns(schema)),
        destination: captureLogs().destination,
      }),
      taskHandlers: tasks,
      cronHandlers,
    });
    return {
      /** Runs every queued job, however far ahead its `run_at` is, unless `dueOnly`. */
      async drain({ dueOnly = false } = {}) {
        if (!dueOnly) {
          await migrator.query(
            `update graphile_worker._private_jobs set run_at = now() - interval '1 second'`,
          );
        }
        await runOnce({
          ...runner.options,
          pgPool: workerPool,
          noHandleSignals: true,
        });
      },
      cron: (name: string) =>
        queue.query('select graphile_worker.add_job($1, $2::json)', [
          name,
          JSON.stringify({
            _cron: { ts: now.toString(), backfilled: false },
          }),
        ]),
    };
  }

  dbTest(
    "the job updates a dependent group as system, and its events don't enqueue another",
    async ({ freshDb }) => {
      const t = await seeded(freshDb);
      const a = await t.group(section(S.soprano));
      const b = await t.group(inGroup(a));
      await t.set(a, section(S.alto));
      const w = await worker(freshDb, t.pool, NOW.add({ minutes: 1 }));
      await w.drain();
      expect(await peopleOf(t.migrator, b)).toEqual([A_ALTO]);
      expect(await jobs(t.migrator)).toEqual([]);
      const rows = await rowsOf(
        t.migrator,
        `select distinct source, actor_kind, actor_purpose from domain_event
         where command = 'audience.refresh_org'`,
      );
      expect(rows).toEqual([
        {
          source: 'system',
          actor_kind: 'system',
          actor_purpose: 'job.audience.refresh_org',
        },
      ]);
    },
  );

  dbTest(
    'time passing removes a member whose section assignment or role ended',
    async ({ freshDb }) => {
      const t = await seeded(freshDb);
      const end = '2026-12-01T00:00:00Z';
      await t.run(assignSectionCommand, assign(A_TENOR, null, end));
      const [role] = await rowsOf<{ id: string }>(
        t.migrator,
        `select id from role_assignment
         where org_person_id = $1 and role = 'section_leader'`,
        [A_LIN],
      );
      await t.run(revokeRoleCommand, { roleAssignmentId: role?.id, at: end });
      const tenors = await t.group(section(S.tenor));
      const leaders = await t.group({
        kind: 'hasRole',
        role: 'section_leader',
      });
      expect(await peopleOf(t.migrator, tenors)).toEqual([A_TENOR]);
      expect(await peopleOf(t.migrator, leaders)).toEqual([A_LIN]);
      await t.refresh(asJob(ORG_A, Temporal.Instant.from(end)));
      expect(await peopleOf(t.migrator, tenors)).toEqual([]);
      expect(await peopleOf(t.migrator, leaders)).toEqual([]);
    },
  );

  dbTest(
    "moving past a production's anchor rolls a current-roster group forward",
    async ({ freshDb }) => {
      const t = await seeded(freshDb);
      await seedRosters(t.migrator);
      const onRoster = await t.group({
        kind: 'roster',
        production: { kind: 'current' },
        state: { category: 'on_roster' },
      });
      // The winter production: Lin Yes, the alto Partial, the tenor Yes since 2026-11-12.
      expect(await peopleOf(t.migrator, onRoster)).toEqual([
        A_LIN,
        A_ALTO,
        A_TENOR,
      ]);
      // After its concert, the gig is current: only Lin is on its roster.
      await t.refresh(
        asJob(ORG_A, Temporal.Instant.from('2026-12-06T00:00:00Z')),
      );
      expect(await peopleOf(t.migrator, onRoster)).toEqual([A_LIN]);
    },
  );

  dbTest(
    'materializes performed, with where evaluated at each performance',
    async ({ freshDb }) => {
      const t = await seeded(freshDb);
      await seedRosters(t.migrator);
      const performed = (where?: Expr): Expr => ({
        kind: 'performed',
        within: { kind: 'dates', from: '2025-09-01', through: null },
        ...(where ? { where } : {}),
        op: 'gte',
        n: 1,
      });
      const anyone = await t.group(performed());
      // Lin sang S1 in the spring production and is in S2 now.
      const asFirst = await t.group(performed(section(S.s1)));
      const nowFirst = await t.group({
        kind: 'and',
        of: [section(S.s1), performed()],
      });
      // Only the spring production has been performed: its roster was Lin, the tenor, and the bass.
      expect(await peopleOf(t.migrator, anyone)).toEqual([
        A_LIN,
        A_TENOR,
        A_BASS,
      ]);
      expect(await peopleOf(t.migrator, asFirst)).toEqual([A_LIN]);
      expect(await peopleOf(t.migrator, nowFirst)).toEqual([]);
      expect(await refreshOf(t.migrator, asFirst)).toMatchObject({
        status: 'ok',
        error_code: null,
        member_count: 1,
      });
      // After the winter concert, the alto (Partial) has performed too.
      await t.refresh(
        asJob(ORG_A, Temporal.Instant.from('2026-12-06T00:00:00Z')),
      );
      expect(await peopleOf(t.migrator, anyone)).toEqual([
        A_LIN,
        A_ALTO,
        A_TENOR,
        A_BASS,
      ]);
      expect(await peopleOf(t.migrator, asFirst)).toEqual([A_LIN]);
    },
  );

  dbTest(
    'audience.refresh_all enqueues one refresh per org, deduped, and an org with no expression groups writes nothing',
    async ({ freshDb }) => {
      const t = await seeded(freshDb);
      await t.run(createGroupCommand, { name: 'Pending' });
      const later = NOW.add({ minutes: 7 });
      // A worker with no task handlers runs the cron and leaves the refreshes queued.
      const cronOnly = await worker(freshDb, t.pool, later, []);
      await cronOnly.cron('audience.refresh_all');
      await cronOnly.drain({ dueOnly: true });
      const queued = await jobs(t.migrator);
      expect(queued.map((j) => [j.task, j.org])).toEqual([
        ['audience.refresh_org', ORG_A],
        ['audience.refresh_org', ORG_B],
      ]);
      expect(queued[0]?.run_at).toBe('2026-11-15T17:00:10.000Z');
      const w = await worker(freshDb, t.pool, later);

      const before = await eventsOf(t.migrator, ORG_B);
      await t.refresh(asJob(ORG_B));
      expect(await eventsOf(t.migrator, ORG_B)).toEqual(before);

      await w.drain();
      expect(await jobs(t.migrator)).toEqual([]);
    },
  );

  dbTest(
    'only the refresh jobs run the refresh commands, never under time travel',
    async ({ freshDb }) => {
      const t = await seeded(freshDb);
      for (const ctx of [
        inOrg(),
        context({
          orgId: ORG_A,
          actor: systemActor('job.audience.refresh_all'),
          source: 'system',
        }),
      ]) {
        await expect(
          t.run(refreshOrgAudiencesCommand, {}, ctx),
        ).rejects.toBeInstanceOf(CommandForbidden);
      }
      await expect(
        t.run(
          refreshOrgAudiencesCommand,
          {},
          {
            ...asJob(),
            timeTravel: { instant: NOW },
          },
        ),
      ).rejects.toBeInstanceOf(TimeTravelActiveError);
      await expect(
        t.set(ORG_A_GROUPS.sopranos, section(S.alto), {
          ...inOrg(),
          actor: { kind: 'person', id: PERSON_UNLINKED },
        }),
      ).rejects.toBeInstanceOf(CommandForbidden);
    },
  );
});
