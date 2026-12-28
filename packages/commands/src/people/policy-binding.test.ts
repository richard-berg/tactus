import { getPolicyAudience, schema } from '@tactus/db';
import { DEFAULT_POLICY_BINDINGS, POLICY_KINDS } from '@tactus/domain';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_GROUPS,
  ORG_B_GROUPS,
  PERSON_UNLINKED,
  seedTaxonomy,
  SYNTHETIC_OPERATOR,
} from '@tactus/test-db/fixtures';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { expect, test } from 'vitest';
import { CommandForbidden } from '../errors.ts';
import { commands } from '../registry.ts';
import { runCommand } from '../run.ts';
import { systemActor } from '../system.ts';
import { context } from '../testing/fixtures.ts';
import { createOrgCommand } from './orgs.ts';
import {
  clearPolicyBindingCommand,
  setPolicyBindingCommand,
} from './policy-binding.ts';

const OPERATOR = { kind: 'person', id: SYNTHETIC_OPERATOR } as const;
const inOrg = () => context({ orgId: ORG_A, actor: OPERATOR });
const ID = '01920000-0000-7000-8000-000000007f02';
const expr = {
  version: 1,
  root: { kind: 'inGroup', group: ORG_A_GROUPS.board },
};
async function seeded(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  await seedTaxonomy(migrator);
  return { migrator, pool: freshDb.appPool() };
}
test('policy commands participate in the time-travel registry', () => {
  expect(commands).toContain(setPolicyBindingCommand);
  expect(commands).toContain(clearPolicyBindingCommand);
});
dbTest(
  'org.create installs defaults in the same transaction as the org and event',
  async ({ freshDb }) => {
    const { migrator, pool } = await seeded(freshDb);
    const { orgId } = await runCommand(
      pool,
      context({ orgId: null, actor: OPERATOR }),
      createOrgCommand,
      {
        id: ID,
        slug: 'policy-default-test',
        name: 'Synthetic Policy Org',
        timeZone: 'UTC',
        locale: 'en-US',
      },
    );
    await asTenant(migrator, orgId, async () => {
      const db = drizzle({ client: migrator });
      for (const policy of POLICY_KINDS)
        expect(await getPolicyAudience(db, policy)).toEqual(
          DEFAULT_POLICY_BINDINGS[policy],
        );
      const local = await db
        .select({ xact: schema.auditLog.xactId })
        .from(schema.auditLog)
        .where(eq(schema.auditLog.tableName, 'policy_binding'));
      const global = await db
        .select({ xact: schema.globalAuditLog.xactId })
        .from(schema.globalAuditLog)
        .where(
          and(
            eq(schema.globalAuditLog.tableName, 'org'),
            eq(schema.globalAuditLog.rowId, orgId),
          ),
        );
      const events = await db
        .select({ xact: schema.domainEvent.xactId })
        .from(schema.domainEvent);
      expect(local).toHaveLength(3);
      expect(
        new Set([...local, ...global, ...events].map((row) => row.xact)).size,
      ).toBe(1);
    });
  },
);
dbTest(
  'set, identical set, clear, absent clear and required policy guard',
  async ({ freshDb }) => {
    const { migrator, pool } = await seeded(freshDb);
    const input = { policy: 'directory_listing', audience: expr };
    expect(
      await runCommand(pool, inOrg(), setPolicyBindingCommand, input),
    ).toEqual({ changed: true });
    expect(
      await runCommand(pool, inOrg(), setPolicyBindingCommand, input),
    ).toEqual({ changed: false });
    await asTenant(migrator, ORG_A, async () => {
      const db = drizzle({ client: migrator });
      expect(await getPolicyAudience(db, 'directory_listing')).toEqual(expr);
      const events = await db
        .select({
          type: schema.domainEvent.type,
          payload: schema.domainEvent.payload,
        })
        .from(schema.domainEvent);
      expect(events).toEqual([
        {
          type: 'policy_binding.set',
          payload: { policy: 'directory_listing' },
        },
      ]);
      const audit = await db
        .select()
        .from(schema.auditLog)
        .where(
          and(
            eq(schema.auditLog.tableName, 'policy_binding'),
            eq(schema.auditLog.op, 'update'),
          ),
        );
      expect(audit).toHaveLength(1);
    });
    await expect(
      runCommand(pool, inOrg(), clearPolicyBindingCommand, {
        policy: 'login_access',
      }),
    ).rejects.toMatchObject({ code: 'required_policy', status: 409 });
    expect(
      await runCommand(pool, inOrg(), clearPolicyBindingCommand, {
        policy: 'attendance_tracked',
      }),
    ).toEqual({ cleared: true });
    expect(
      await runCommand(pool, inOrg(), clearPolicyBindingCommand, {
        policy: 'attendance_tracked',
      }),
    ).toEqual({ cleared: false });
    await asTenant(migrator, ORG_A, async () => {
      const db = drizzle({ client: migrator });
      expect(await getPolicyAudience(db, 'attendance_tracked')).toBeNull();
      expect(
        (await db.select().from(schema.domainEvent)).map((row) => [
          row.type,
          row.payload,
        ]),
      ).toEqual([
        ['policy_binding.set', { policy: 'directory_listing' }],
        ['policy_binding.cleared', { policy: 'attendance_tracked' }],
      ]);
    });
    expect(
      await runCommand(pool, inOrg(), setPolicyBindingCommand, {
        policy: 'attendance_tracked',
        audience: DEFAULT_POLICY_BINDINGS.attendance_tracked,
      }),
    ).toEqual({ changed: true });
  },
);
dbTest(
  'malformed, deep, foreign/missing groups and sensitive fields are rejected without values',
  async ({ freshDb }) => {
    const { migrator, pool } = await seeded(freshDb);
    const secret = canary('policy-value');
    let deep: unknown = { kind: 'people', ids: [ID] };
    for (let i = 0; i < 13; i++) deep = { kind: 'not', of: deep };
    for (const audience of [
      { version: 1, root: { kind: secret } },
      { version: 1, root: deep },
    ]) {
      try {
        await runCommand(pool, inOrg(), setPolicyBindingCommand, {
          policy: 'login_access',
          audience,
        });
        throw new Error('Expected invalid audience');
      } catch (error) {
        expect(error).toMatchObject({ code: 'invalid_audience', status: 422 });
        expect(error).toHaveProperty('problemDetails.issues');
        expectNoCanaries(error, [secret]);
      }
    }
    for (const group of [ORG_B_GROUPS.board, ID])
      await expect(
        runCommand(pool, inOrg(), setPolicyBindingCommand, {
          policy: 'login_access',
          audience: { version: 1, root: { kind: 'inGroup', group } },
        }),
      ).rejects.toMatchObject({
        code: 'unknown_group',
        status: 422,
        problemDetails: { groupId: group },
      });
    await asTenant(migrator, ORG_A, async () => {
      await drizzle({ client: migrator }).insert(schema.customFieldDef).values({
        orgId: ORG_A,
        id: ID,
        entity: 'org_person',
        key: 'secret',
        label: 'Secret',
        type: 'text',
        dataClass: 'sensitive',
        visibility: 'admins',
        memberEditable: false,
        sortOrder: 0,
      });
    });
    await expect(
      runCommand(pool, inOrg(), setPolicyBindingCommand, {
        policy: 'login_access',
        audience: {
          version: 1,
          root: { kind: 'customField', field: ID, test: { op: 'isSet' } },
        },
      }),
    ).rejects.toMatchObject({
      code: 'invalid_audience',
      problemDetails: {
        issues: [{ code: 'sensitiveField', path: ['root', 'test'] }],
      },
    });
  },
);
dbTest(
  'operator authorization, allowed system purposes, and purpose audit records',
  async ({ freshDb }) => {
    const { migrator, pool } = await seeded(freshDb);
    const nonOperator = context({
      orgId: ORG_A,
      actor: { kind: 'person', id: PERSON_UNLINKED },
    });
    await expect(
      runCommand(pool, nonOperator, setPolicyBindingCommand, {
        policy: 'login_access',
        audience: expr,
      }),
    ).rejects.toBeInstanceOf(CommandForbidden);
    await expect(
      runCommand(pool, nonOperator, clearPolicyBindingCommand, {
        policy: 'attendance_tracked',
      }),
    ).rejects.toBeInstanceOf(CommandForbidden);
    const system = (purpose: string) =>
      context({ orgId: ORG_A, actor: systemActor(purpose), source: 'system' });
    await runCommand(pool, system('seed.synthetic'), setPolicyBindingCommand, {
      policy: 'directory_listing',
      audience: expr,
    });
    await runCommand(
      pool,
      system('seed.synthetic'),
      clearPolicyBindingCommand,
      { policy: 'attendance_tracked' },
    );
    await expect(
      runCommand(pool, system('import.commit'), clearPolicyBindingCommand, {
        policy: 'directory_listing',
      }),
    ).rejects.toBeInstanceOf(CommandForbidden);
    await runCommand(pool, system('import.commit'), setPolicyBindingCommand, {
      policy: 'login_access',
      audience: expr,
    });
    await asTenant(migrator, ORG_A, async () => {
      const rows = await drizzle({ client: migrator })
        .select()
        .from(schema.auditLog)
        .where(
          and(
            eq(schema.auditLog.tableName, 'policy_binding'),
            eq(schema.auditLog.actorKind, 'system'),
          ),
        );
      expect(rows).toHaveLength(3);
      expect(rows.map((row) => row.actorPurpose).toSorted()).toEqual([
        'import.commit',
        'seed.synthetic',
        'seed.synthetic',
      ]);
    });
  },
);
