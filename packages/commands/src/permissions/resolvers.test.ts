import { isInExpressionGroup, lockAudiences } from '@tactus/audience';
import { FixedClock } from '@tactus/clock';
import { schema, sensitiveColumns } from '@tactus/db';
import { createLogger, redactionPolicy } from '@tactus/observability';
import { captureLogs, expectNoCanaries } from '@tactus/observability/testing';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_EVENTS,
  ORG_A_GROUPS,
  ORG_A_PEOPLE,
  ORG_A_SEASON_STARTS,
  ORG_B_EVENTS,
  ORG_B_GROUPS,
  ORG_B_PEOPLE,
  seedTaxonomy,
  SYNTHETIC_NOW,
} from '@tactus/test-db/fixtures';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { expect, vi } from 'vitest';
import {
  combineResolvers,
  createPermissions,
  defaultResolver,
  expressionGroupResolver,
  manualGroupResolver,
  type AudienceResolver,
} from './index.ts';

const clock = new FixedClock(SYNTHETIC_NOW);
const at = clock.now();
const start = ORG_A_SEASON_STARTS['2026-27'];
const end = ORG_A_SEASON_STARTS['2027-28'];
const manual = ORG_A_GROUPS.socialEmails;
const expression = ORG_A_GROUPS.expression;
const inside = ORG_A_PEOPLE[1]?.id ?? '';
const outside = ORG_A_PEOPLE[0]?.id ?? '';
const leader = ORG_A_PEOPLE[3]?.id ?? '';
const missing = '01920000-0000-7000-8000-000000007f09';

async function scopedLeader(freshDb: FreshDb, reference: string) {
  const migrator = await freshDb.migrator();
  await seedTaxonomy(migrator);
  const { personGroup, audienceMember, roleAssignment } = schema;
  await asTenant(migrator, ORG_A, async () => {
    const db = drizzle({ client: migrator });
    await db
      .update(personGroup)
      .set({
        expression: { version: 1, root: { kind: 'inGroup', group: reference } },
      })
      .where(and(eq(personGroup.orgId, ORG_A), eq(personGroup.id, expression)));
    // Deliberately stale in both directions. The live member has no materialized row.
    await db.insert(audienceMember).values({
      orgId: ORG_A,
      id: '01920000-0000-7000-8000-000000007f10',
      groupId: expression,
      orgPersonId: outside,
    });
    await db.insert(roleAssignment).values({
      orgId: ORG_A,
      id: '01920000-0000-7000-8000-000000007f11',
      orgPersonId: leader,
      role: 'section_leader',
      scopeGroupId: expression,
      validDuring: { from: start, to: null },
    });
  });
  return freshDb.app();
}

dbTest(
  'manual membership is half-open and resolvers defer other kinds and unknown groups',
  async ({ freshDb }) => {
    const app = await scopedLeader(freshDb, manual);
    await asTenant(app, ORG_A, async () => {
      const tx = drizzle({ client: app });
      for (const [instant, expected] of [
        [start.subtract({ microseconds: 1 }), false],
        [start, true],
        [end.subtract({ microseconds: 1 }), true],
        [end, false],
      ] as const) {
        expect(
          await manualGroupResolver.contains(tx, manual, inside, instant),
        ).toBe(expected);
        expect(
          await expressionGroupResolver.contains(
            tx,
            expression,
            inside,
            instant,
          ),
        ).toBe(expected);
      }
      expect(
        await manualGroupResolver.contains(tx, expression, inside, at),
      ).toBeUndefined();
      expect(
        await expressionGroupResolver.contains(tx, manual, inside, at),
      ).toBeUndefined();
      for (const id of [missing, ORG_B_GROUPS.sopranos]) {
        expect(
          await defaultResolver.contains(tx, id, inside, at),
        ).toBeUndefined();
      }
      expect(await defaultResolver.contains(tx, manual, inside, at)).toBe(true);
      expect(await defaultResolver.contains(tx, manual, outside, at)).toBe(
        false,
      );
    });
  },
);

dbTest(
  'the first defined answer wins, including false, and a thrown error cannot fall through',
  async ({ freshDb }) => {
    const app = await freshDb.app();
    await asTenant(app, ORG_A, async () => {
      const tx = drizzle({ client: app });
      const unknown: AudienceResolver = {
        contains: () => Promise.resolve(undefined),
      };
      const no: AudienceResolver = { contains: () => Promise.resolve(false) };
      const yes = { contains: vi.fn(() => Promise.resolve(true)) };
      const failure: AudienceResolver = {
        contains: () => Promise.reject(new Error('Resolver failed')),
      };
      const check = (...chain: AudienceResolver[]) =>
        combineResolvers(...chain).contains(tx, manual, inside, at);
      expect(await check()).toBeUndefined();
      expect(await check(unknown, unknown)).toBeUndefined();
      expect(await check(unknown, no, yes)).toBe(false);
      await expect(check(failure, yes)).rejects.toThrow('Resolver failed');
      expect(yes.contains).not.toHaveBeenCalled();
      expect(await check(unknown, yes, no)).toBe(true);
      expect(await check(defaultResolver, yes)).toBe(true);
    });
  },
);

dbTest(
  'invariant 52: section leaders read event attendance choir-wide but edit and see notes and leave reasons only for live members',
  async ({ freshDb }) => {
    const app = await scopedLeader(freshDb, manual);
    const statements: string[] = [];
    const tx = drizzle({
      client: app,
      logger: {
        logQuery(query) {
          statements.push(query);
        },
      },
    });
    await asTenant(app, ORG_A, async () => {
      const checker = createPermissions(tx, {
        orgPersonId: leader,
        at,
        resolver: defaultResolver,
      });
      for (const eventId of [
        ORG_A_EVENTS.winter.concert,
        ORG_A_EVENTS.spring.concert,
        ORG_A_EVENTS.social,
      ]) {
        const event = { kind: 'event', eventId } as const;
        expect(await checker.can('attendance:read', event)).toBe(true);
        expect(await checker.can('attendance:write', event)).toBe(false);
        expect(await checker.can('attendance:read_sensitive', event)).toBe(
          false,
        );
      }
      for (const orgPersonId of [inside, outside, ORG_B_PEOPLE[0]?.id ?? '']) {
        const person = { kind: 'person', orgPersonId } as const;
        for (const capability of [
          'attendance:read',
          'attendance:write',
          'attendance:read_sensitive',
        ] as const) {
          expect(await checker.can(capability, person)).toBe(
            orgPersonId === inside,
          );
        }
      }
      await expect(
        checker.assert('attendance:read', {
          kind: 'event',
          eventId: ORG_B_EVENTS.winter.concert,
        }),
      ).rejects.toMatchObject({ code: 'not_found' });
      expect(
        statements.some((query) => query.includes('group_membership')),
      ).toBe(true);
      expect(statements.join(' ')).not.toMatch(/audience_member/i);
    });
  },
);

dbTest(
  'invariant 52: a graph edit cannot combine the old root with a new child to grant access',
  async ({ freshDb }) => {
    const child = '01920000-0000-7000-8000-000000007f12';
    const reader = await scopedLeader(freshDb, child);
    const writer = await freshDb.app();
    const db = drizzle({ client: writer });
    const group = schema.personGroup;
    const people = (id: string) => ({
      version: 1,
      root: { kind: 'people', ids: [id] },
    });
    await asTenant(writer, ORG_A, () =>
      db.insert(group).values({
        orgId: ORG_A,
        id: child,
        name: 'Synthetic child',
        kind: 'expression',
        expression: people(outside),
      }),
    );
    const check = () =>
      asTenant(reader, ORG_A.toUpperCase(), async () => {
        const checker = createPermissions(drizzle({ client: reader }), {
          orgPersonId: leader,
          at,
          resolver: defaultResolver,
        });
        const canEdit = (orgPersonId: string) =>
          checker.can('attendance:write', { kind: 'person', orgPersonId });
        return [
          await canEdit(inside),
          await canEdit(outside),
          await canEdit(leader),
        ];
      });
    expect(await check()).toEqual([false, true, false]);

    let pending: Promise<boolean[]> | undefined;
    try {
      await asTenant(writer, ORG_A, async () => {
        await lockAudiences(db, ORG_A);
        // Both committed graphs exclude inside. Only a mixed graph
        // follows the old edge to the newly inclusive child.
        for (const [id, member] of [
          [expression, leader],
          [child, inside],
        ] as const) {
          await db
            .update(group)
            .set({ expression: people(member) })
            .where(and(eq(group.orgId, ORG_A), eq(group.id, id)));
        }
        pending = check();
        await expect
          .poll(
            async () => {
              const { rows } = await db.execute(sql`
                select 1 from pg_locks
                where locktype = 'advisory' and not granted
                  and pg_backend_pid() = any(pg_blocking_pids(pid))
              `);
              return rows;
            },
            { timeout: 5000 },
          )
          .toHaveLength(1);
      });
    } finally {
      // asTenant releases the writer lock on commit or rollback.
      await pending;
    }
    expect(await pending).toEqual([false, false, true]);
  },
);

dbTest(
  'invariant 52: changing a group to manual cannot make both resolvers defer',
  async ({ freshDb }) => {
    const reader = await scopedLeader(freshDb, manual);
    const writer = await freshDb.app();
    const db = drizzle({ client: writer });
    const yes = { contains: vi.fn(() => Promise.resolve(true)) };
    const resolver = combineResolvers(defaultResolver, yes);
    const check = () =>
      asTenant(reader, ORG_A, () =>
        resolver.contains(drizzle({ client: reader }), expression, outside, at),
      );
    expect(await check()).toBe(false);

    let pending: Promise<boolean | undefined> | undefined;
    try {
      await asTenant(writer, ORG_A, async () => {
        await lockAudiences(db, ORG_A);
        const { audienceMember, personGroup } = schema;
        await db
          .delete(audienceMember)
          .where(
            and(
              eq(audienceMember.orgId, ORG_A),
              eq(audienceMember.groupId, expression),
            ),
          );
        await db
          .update(personGroup)
          .set({ kind: 'manual', expression: null })
          .where(
            and(eq(personGroup.orgId, ORG_A), eq(personGroup.id, expression)),
          );
        pending = check();
        await expect
          .poll(
            async () => {
              const { rows } = await db.execute(sql`
            select 1 from pg_locks
            where locktype = 'advisory' and not granted
              and pg_backend_pid() = any(pg_blocking_pids(pid))
          `);
              return rows;
            },
            { timeout: 5000 },
          )
          .toHaveLength(1);
      });
    } finally {
      await pending;
    }
    expect(await pending).toBe(false);
    expect(yes.contains).not.toHaveBeenCalled();
  },
);

dbTest(
  'invariant 52: forwarding resolvers preserve failure and allow genuine deferral',
  async ({ freshDb }) => {
    const app = await scopedLeader(freshDb, missing);
    const logs = captureLogs();
    const logger = createLogger({
      clock,
      destination: logs.destination,
      policy: redactionPolicy(sensitiveColumns(schema)),
    });
    const forward = (inner: AudienceResolver): AudienceResolver => ({
      contains(tx, group, person, instant) {
        return inner.contains(tx, group, person, instant);
      },
    });
    await asTenant(app, ORG_A, async () => {
      const tx = drizzle({ client: app });
      const yes = { contains: vi.fn(() => Promise.resolve(true)) };
      const copied: AudienceResolver = {
        contains(innerTx, group, personId, instant) {
          return expressionGroupResolver.contains(
            { ...innerTx },
            group,
            personId,
            instant,
          );
        },
      };
      const wrapped = forward(expressionGroupResolver);
      const chain = combineResolvers(forward(combineResolvers(wrapped)), yes);
      expect(
        await chain.contains(tx, expression, outside, at, logger),
      ).toBeUndefined();
      const person = { kind: 'person', orgPersonId: outside } as const;
      const permissive: AudienceResolver = {
        async contains(...args) {
          return (await wrapped.contains(...args)) ?? true;
        },
      };
      for (const resolver of [
        wrapped,
        combineResolvers(copied, yes),
        forward(defaultResolver),
        chain,
        permissive,
      ]) {
        const checker = createPermissions(tx, {
          orgPersonId: leader,
          at,
          resolver,
          logger,
        });
        expect(await checker.can('attendance:write', person)).toBe(false);
        // Even the independent member grant must be discarded on error.
        expect(await checker.can('people:read', person)).toBe(false);
      }
      expect(yes.contains).not.toHaveBeenCalled();
      expect(await chain.contains(tx, manual, inside, at, logger)).toBe(true);
      expect(yes.contains).toHaveBeenCalledTimes(1);
    });
    expect(logs.records()).toHaveLength(6);
    expectNoCanaries(logs.text(), [
      ORG_A,
      expression,
      missing,
      outside,
      leader,
    ]);
  },
);

for (const [reference, code] of [
  [expression, 'groupCycle'],
  [missing, 'unknownReference'],
] as const) {
  dbTest(
    `live evaluation fails closed on ${code} despite stale membership and a positive fallback`,
    async ({ freshDb }) => {
      const app = await scopedLeader(freshDb, reference);
      const logs = captureLogs();
      const logger = createLogger({
        clock,
        destination: logs.destination,
        policy: redactionPolicy(sensitiveColumns(schema)),
      });
      await asTenant(app, ORG_A, async () => {
        const tx = drizzle({ client: app });
        await expect(
          isInExpressionGroup(tx, {
            orgId: ORG_A,
            groupId: expression,
            orgPersonId: outside,
            at,
          }),
        ).rejects.toMatchObject({ code });
        expect(
          await expressionGroupResolver.contains(
            tx,
            expression,
            outside,
            at,
            logger,
          ),
        ).toBeUndefined();

        const yes = { contains: vi.fn(() => Promise.resolve(true)) };
        const nested = combineResolvers(defaultResolver, yes);
        expect(
          await nested.contains(tx, expression, outside, at, logger),
        ).toBeUndefined();
        const person = { kind: 'person', orgPersonId: outside } as const;
        for (const resolver of [
          defaultResolver,
          combineResolvers(expressionGroupResolver, yes),
          nested,
        ]) {
          const checker = createPermissions(tx, {
            orgPersonId: leader,
            at,
            resolver,
            logger,
          });
          expect(await checker.can('attendance:read_sensitive', person)).toBe(
            false,
          );
          expect(await checker.can('attendance:write', person)).toBe(false);
          await expect(
            checker.assert('attendance:read_sensitive', person),
          ).rejects.toMatchObject({ code: 'forbidden' });
        }
        expect(yes.contains).not.toHaveBeenCalled();
      });
      const record = {
        level: 'error',
        time: at.toString(),
        component: 'permissions',
        stage: 'expression',
        msg: 'Permission check failed',
      };
      expect(logs.records()).toStrictEqual([
        record,
        record,
        record,
        record,
        record,
      ]);
      expectNoCanaries(logs.text(), [
        ORG_A,
        expression,
        reference,
        outside,
        leader,
      ]);
    },
  );
}
