import { readFile } from 'node:fs/promises';
import { FixedClock } from '@tactus/clock';
import {
  closeFact,
  schema,
  sensitiveColumns,
  setSessionContext,
} from '@tactus/db';
import { createLogger, redactionPolicy } from '@tactus/observability';
import {
  canary,
  captureLogs,
  expectNoCanaries,
} from '@tactus/observability/testing';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_EVENTS,
  ORG_A_PEOPLE,
  ORG_A_SEASON_STARTS,
  ORG_B,
  ORG_B_EVENTS,
  ORG_B_PEOPLE,
  ORG_B_PRODUCTIONS,
  seedTaxonomy,
  SYNTHETIC_ACTOR,
  SYNTHETIC_NOW,
} from '@tactus/test-db/fixtures';
import { drizzle } from 'drizzle-orm/node-postgres';
import { expect, test, vi } from 'vitest';
import { CommandForbidden, CommandNotFound } from '../errors.ts';
import { withReadTransaction } from '../run.ts';
import { context } from '../testing/fixtures.ts';
import { combineResolvers } from './resolvers.ts';
import { createPermissions, defaultResolver, type Target } from './index.ts';

const clock = new FixedClock(SYNTHETIC_NOW);
const at = clock.now();
const admin = ORG_A_PEOPLE[0]?.id ?? '';
const member = ORG_A_PEOPLE[1]?.id ?? '';
const foreign = ORG_B_PEOPLE[0]?.id ?? '';
const missing = '01920000-0000-7000-8000-000000007f01';
const person = { kind: 'person', orgPersonId: member } as const;
const options = { orgPersonId: admin, at, resolver: defaultResolver };

async function seeded(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  await seedTaxonomy(migrator);
  const app = await freshDb.app();
  return { app, migrator, tx: drizzle({ client: app }) };
}

dbTest(
  'invariant 2: foreign and missing people, productions and events are indistinguishable even for an admin',
  async ({ freshDb }) => {
    const { app, tx } = await seeded(freshDb);
    const invisible: Target[] = [
      { kind: 'person', orgPersonId: foreign },
      { kind: 'person', orgPersonId: missing },
      { kind: 'production', productionId: ORG_B_PRODUCTIONS.winter },
      { kind: 'production', productionId: missing },
      { kind: 'event', eventId: ORG_B_EVENTS.winter.concert },
      { kind: 'event', eventId: missing },
    ];
    await asTenant(app, ORG_A, async () => {
      for (const orgPersonId of [admin, member, null, foreign]) {
        const checker = createPermissions(tx, { ...options, orgPersonId });
        for (const target of invisible) {
          expect(await checker.can('admin:read', target)).toBe(false);
          await expect(
            checker.assert('admin:read', target),
          ).rejects.toBeInstanceOf(CommandNotFound);
          await expect(
            checker.assert('people:read', target),
          ).rejects.toMatchObject({ code: 'not_found' });
        }
        if (orgPersonId === admin) {
          await expect(
            checker.assert('admin:read', person),
          ).resolves.toBeUndefined();
        } else {
          await expect(
            checker.assert('admin:read', person),
          ).rejects.toBeInstanceOf(CommandForbidden);
          await expect(
            checker.assert('admin:read', person),
          ).rejects.toMatchObject({ code: 'forbidden' });
        }
      }
    });
  },
);

dbTest(
  'null, foreign and missing actors get no grants and self is just the non-null actor ID',
  async ({ freshDb }) => {
    const { app, tx } = await seeded(freshDb);
    await asTenant(app, ORG_A, async () => {
      for (const orgPersonId of [null, foreign, missing]) {
        const checker = createPermissions(tx, { ...options, orgPersonId });
        expect(await checker.orgCapabilities()).toEqual(new Set());
        expect(await checker.can('people:read')).toBe(false);
        expect(await checker.can('people:read', person)).toBe(false);
        expect(checker.isSelf(member)).toBe(false);
      }
      const checker = createPermissions(tx, options);
      expect(checker.isSelf(admin)).toBe(true);
      expect(checker.isSelf(admin.toUpperCase())).toBe(true);
      expect(checker.isSelf(member)).toBe(false);
    });
    const unscoped = createPermissions(tx, options);
    await expect(unscoped.assert('admin:write')).rejects.toMatchObject({
      code: 'not_found',
    });
  },
);

dbTest(
  'invariant 52: roles include the start and exclude the end, even while reading at a pretend instant',
  async ({ freshDb }) => {
    const { migrator } = await seeded(freshDb);
    const from = ORG_A_SEASON_STARTS['2025-26'];
    await asTenant(migrator, ORG_A, () =>
      closeFact(drizzle({ client: migrator }), schema.roleAssignment, {
        key: { orgId: ORG_A, orgPersonId: admin, role: 'org_admin' },
        at,
      }),
    );
    const pretend = new FixedClock(at.subtract({ microseconds: 1 }));
    const ctx = context({
      orgId: ORG_A,
      clock: pretend,
      timeTravel: { instant: pretend.now() },
    });
    await withReadTransaction(freshDb.appPool(), ctx, async (tx) => {
      for (const [instant, expected] of [
        [from.subtract({ microseconds: 1 }), false],
        [from, true],
        [pretend.now(), true],
        [clock.now(), false],
      ] as const) {
        const checker = createPermissions(tx, { ...options, at: instant });
        expect(await checker.can('admin:write')).toBe(expected);
      }
    });
  },
);

dbTest(
  'invariant 53: one assignment load per instance, with grants and revocations visible to the next instance',
  async ({ freshDb }) => {
    const { app, migrator } = await seeded(freshDb);
    const db = drizzle({ client: migrator });
    const statements: string[] = [];
    const tx = drizzle({
      client: app,
      logger: {
        logQuery(query) {
          statements.push(query);
        },
      },
    });
    const create = () =>
      createPermissions(tx, { ...options, orgPersonId: member });
    const key = {
      orgId: ORG_A,
      orgPersonId: member,
      role: 'membership_coordinator',
    };
    const loads = () =>
      statements.filter((sql) => sql.includes('role_assignment'));
    await asTenant(app, ORG_A, async () => {
      const first = create();
      expect(
        await Promise.all([
          first.can('people:write'),
          first.can('people:read'),
        ]),
      ).toEqual([false, true]);
      await first.orgCapabilities();
      await first.assert('people:read', person);
      expect(loads()).toHaveLength(1);
      await asTenant(migrator, ORG_A, () =>
        db.insert(schema.roleAssignment).values({
          ...key,
          id: '01920000-0000-7000-8000-000000007f03',
          validDuring: { from: at.subtract({ hours: 1 }), to: null },
        }),
      );
      const second = create();
      expect(await second.can('auditions:read_sensitive', person)).toBe(true);
      expect(await second.can('people:write')).toBe(true);
      expect(await second.can('music:read')).toBe(true); // its member role still applies
      const event = { kind: 'event', eventId: ORG_A_EVENTS.social } as const;
      expect(await first.can('people:write', event)).toBe(false);
      await asTenant(migrator, ORG_A, () =>
        closeFact(db, schema.roleAssignment, { key, at }),
      );
      expect(await second.can('people:write', event)).toBe(true);
      expect(await create().can('people:write', event)).toBe(false);
      expect(loads()).toHaveLength(3);
    });
  },
);

dbTest(
  'invariant 53: a tenant switch denies cached and new targets, including the org itself',
  async ({ freshDb }) => {
    const { app, tx } = await seeded(freshDb);
    const switchTenant = (orgId: string | null) =>
      setSessionContext(app, {
        orgId,
        actor: { kind: 'person', id: SYNTHETIC_ACTOR },
        now: at,
      });
    await asTenant(app, ORG_A, async () => {
      const checker = createPermissions(tx, options);
      expect(await checker.can('admin:write')).toBe(true);
      expect(await checker.can('admin:write', person)).toBe(true);
      const mutable = { kind: 'person' as const, orgPersonId: foreign };
      const pending = checker.can('admin:write', mutable);
      mutable.orgPersonId = member;
      expect(await pending).toBe(false);
      await switchTenant(ORG_A.toUpperCase());
      expect(await checker.can('admin:write', person)).toBe(true);

      // Even an unused instance must not adopt B on its first check.
      const unused = createPermissions(tx, {
        ...options,
        orgPersonId: foreign,
      });
      await switchTenant(ORG_B);
      expect(await unused.can('admin:write')).toBe(false);
      const targets: Target[] = [
        { kind: 'org' },
        person,
        { kind: 'person', orgPersonId: ORG_B_PEOPLE[1]?.id ?? '' },
        { kind: 'production', productionId: ORG_B_PRODUCTIONS.winter },
        { kind: 'event', eventId: ORG_B_EVENTS.winter.concert },
      ];
      for (const target of targets) {
        expect(await checker.can('admin:write', target)).toBe(false);
        await expect(
          checker.assert('admin:write', target),
        ).rejects.toBeInstanceOf(CommandNotFound);
      }
      expect(await checker.orgCapabilities()).toEqual(new Set());
      const other = createPermissions(tx, { ...options, orgPersonId: foreign });
      expect(await other.can('admin:write')).toBe(true);
      await switchTenant(null);
      expect(await other.can('admin:write')).toBe(false);
      expect(await checker.can('admin:write', person)).toBe(false);
    });
  },
);

dbTest(
  'invariant 53: a resolver changing tenants cannot return a grant',
  async ({ freshDb }) => {
    const { app, tx } = await seeded(freshDb);
    await asTenant(app, ORG_A, async () => {
      const contains = vi.fn(async () => {
        await setSessionContext(app, {
          orgId: ORG_B,
          actor: { kind: 'person', id: SYNTHETIC_ACTOR },
          now: at,
        });
        return true;
      });
      const checker = createPermissions(tx, {
        ...options,
        resolver: { contains },
      });
      expect(await checker.can('attendance:write', person)).toBe(false);
      expect(contains).toHaveBeenCalledTimes(1);
      expect(await checker.can('admin:write', person)).toBe(false);
    });
  },
);

test('invariant 53: permission modules keep mutable caches out of module scope', async () => {
  const topLevelState =
    /^(?:export )?(?:let |var |const [^=\n]+=\s*new (?:Weak)?(?:Map|Set)\b)/m;
  expect('const shared = new Map<string, boolean>();').toMatch(topLevelState);
  for (const file of [
    'checker.ts',
    'resolvers.ts',
    'authorize.ts',
    'directory.ts',
    'custom.ts',
    'schedule.ts',
    'participation.ts',
    'index.ts',
  ]) {
    const source = await readFile(new URL(file, import.meta.url), 'utf8');
    expect(source).not.toMatch(topLevelState);
  }
});

function capture() {
  const logs = captureLogs();
  const logger = createLogger({
    clock,
    policy: redactionPolicy(sensitiveColumns(schema)),
    destination: logs.destination,
  });
  return { logs, logger };
}

const failure = (stage: string) => ({
  level: 'error',
  time: at.toString(),
  component: 'permissions',
  stage,
  msg: 'Permission check failed',
});

dbTest(
  'invariant 10: unanswered and throwing scopes deny, log only failures, and reuse the result',
  async ({ freshDb }) => {
    const { app, tx, migrator } = await seeded(freshDb);
    // The linked actor keeps the scoped section leader and member assignments.
    await asTenant(migrator, ORG_A, () =>
      closeFact(drizzle({ client: migrator }), schema.roleAssignment, {
        key: { orgId: ORG_A, orgPersonId: admin, role: 'org_admin' },
        at,
      }),
    );
    const secret = canary('attendance-note');
    const { logs, logger } = capture();
    await asTenant(app, ORG_A, async () => {
      for (const throws of [false, true]) {
        const contains = vi.fn(() => {
          if (throws)
            return Promise.reject(
              new Error('Resolver failed', { cause: { params: [secret] } }),
            );
          return Promise.resolve(undefined);
        });
        const checker = createPermissions(tx, {
          ...options,
          resolver: { contains },
          logger,
        });
        expect(await checker.can('attendance:write', person)).toBe(false);
        const error: unknown = await checker
          .assert('attendance:read_sensitive', person)
          .catch((error: unknown) => error);
        expect(error).toMatchObject({ code: 'forbidden' });
        expect(contains).toHaveBeenCalledTimes(1);
        expectNoCanaries([error, logs.text()], [secret]);
      }
      expect(logs.records()).toStrictEqual([failure('scope')]);
    });
  },
);

dbTest(
  'invariant 10: a database error denies without leaking SQL, input or driver diagnostics',
  async ({ freshDb }) => {
    const { app, tx } = await seeded(freshDb);
    const secret = canary('bad-uuid');
    const { logs, logger } = capture();
    await asTenant(app, ORG_A, async () => {
      // A real invalid UUID parameter makes PostgreSQL reject the assignment query.
      const checker = createPermissions(tx, {
        ...options,
        orgPersonId: secret,
        logger,
      });
      expect(await checker.can('people:read')).toBe(false);
      const error: unknown = await checker
        .assert('people:read')
        .catch((error: unknown) => error);
      expect(error).toMatchObject({ code: 'forbidden' });
      expectNoCanaries([error, logs.text()], [secret]);
      expect(logs.records()).toStrictEqual([failure('assignments')]);
    });
  },
);

dbTest(
  'invariant 10: without an injected logger the failure record uses the supplied wall instant',
  async ({ freshDb }) => {
    const { app, tx } = await seeded(freshDb);
    const secret = canary('private-note');
    const write = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true);
    try {
      await asTenant(app, ORG_A, async () => {
        const checker = createPermissions(tx, options);
        expect(
          await checker.can('people:read', {
            kind: 'person',
            orgPersonId: secret,
          }),
        ).toBe(false);
      });
      expectNoCanaries(write.mock.calls, [secret]);
      const output = write.mock.calls.map(([chunk]) => String(chunk)).join('');
      const record: unknown = JSON.parse(output);
      expect(record).toStrictEqual(failure('target'));
    } finally {
      write.mockRestore();
    }
  },
);

dbTest(
  'invariant 53: a nested tenant switch cannot authorize via a fallback or cache',
  async ({ freshDb }) => {
    const { app, tx } = await seeded(freshDb);
    const switchTenant = (orgId: string) =>
      setSessionContext(app, {
        orgId,
        actor: { kind: 'person', id: SYNTHETIC_ACTOR },
        now: at,
      });

    await asTenant(app, ORG_A, async () => {
      const fallback = vi.fn(() => Promise.resolve(true));
      const resolver = combineResolvers(
        {
          async contains(...args) {
            await switchTenant(ORG_B);
            try {
              const nested = combineResolvers(
                { contains: () => Promise.resolve(undefined) },
                { contains: fallback },
              );
              return await nested.contains(...args);
            } finally {
              await switchTenant(ORG_A);
            }
          },
        },
        { contains: fallback },
      );
      const { logs, logger } = capture();
      const checker = createPermissions(tx, { ...options, resolver, logger });
      expect(await checker.can('attendance:write', person)).toBe(false);
      expect(await checker.can('admin:write', person)).toBe(false);
      expect(await checker.can('attendance:write', person)).toBe(false);
      expect(fallback).not.toHaveBeenCalled();
      expect(logs.records()).toStrictEqual([failure('expression')]);
    });
  },
);
