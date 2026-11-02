import { FixedClock, Temporal } from '@tactus/clock';
import {
  checkAuditCoverage,
  checkRlsCoverage,
  checkSchema,
  getPolicyAudience,
  migrate,
  MIGRATIONS_FOLDER,
  ROLES,
  schema,
} from '@tactus/db';
import { DEFAULT_POLICY_BINDINGS, POLICY_KINDS } from '@tactus/domain';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'vitest';
import { asTenant, ORG_A, ORG_B, seedOrgs } from './fixtures/index.ts';
import { dbTest } from './index.ts';

const ID = '01920000-0000-7000-8000-000000007f01';
dbTest(
  'policy schema, checks, isolation, default fixtures and parsed reader',
  async ({ freshDb }) => {
    const migrator = await freshDb.migrator();
    await seedOrgs(migrator);
    expect(checkSchema(schema)).toEqual([]);
    expect(await checkRlsCoverage(migrator)).toEqual([]);
    expect(await checkAuditCoverage(migrator)).toEqual([]);
    const db = drizzle({ client: migrator });
    for (const orgId of [ORG_A, ORG_B])
      await asTenant(migrator, orgId, async () => {
        const rows = await db.select().from(schema.policyBinding);
        expect(rows).toHaveLength(3);
        expect(rows.every((row) => row.orgId === orgId)).toBe(true);
        for (const policy of POLICY_KINDS)
          expect(await getPolicyAudience(db, policy)).toEqual(
            DEFAULT_POLICY_BINDINGS[policy],
          );
      });
    await expect(getPolicyAudience(db, 'login_access')).rejects.toThrow(
      'No tenant is set',
    );
    await asTenant(migrator, ORG_A, async () => {
      await db
        .update(schema.policyBinding)
        .set({ audience: sql`${JSON.stringify({ version: 2 })}::jsonb` })
        .where(eq(schema.policyBinding.policy, 'login_access'));
      await expect(getPolicyAudience(db, 'login_access')).rejects.toThrow(
        'Stored policy audience is invalid',
      );
      await db
        .update(schema.policyBinding)
        .set({ audience: DEFAULT_POLICY_BINDINGS.login_access })
        .where(eq(schema.policyBinding.policy, 'login_access'));
    });
    await expect(
      asTenant(migrator, ORG_A, () =>
        db.insert(schema.policyBinding).values({
          orgId: ORG_A,
          id: ID,
          policy: 'login_access',
          audience: DEFAULT_POLICY_BINDINGS.login_access,
        }),
      ),
    ).rejects.toMatchObject({ cause: { code: '23505' } });
    await expect(
      asTenant(migrator, ORG_A, () =>
        db.insert(schema.policyBinding).values({
          orgId: ORG_A,
          id: ID,
          policy: 'dues_payable',
          audience: DEFAULT_POLICY_BINDINGS.login_access,
        }),
      ),
    ).rejects.toMatchObject({ cause: { code: '23514' } });
    const { rows } = await migrator.query<{ definition: string }>(
      `select pg_get_constraintdef(oid) as definition from pg_constraint where conname = 'policy_binding_policy_check'`,
    );
    expect(
      [...(rows[0]?.definition ?? '').matchAll(/'([^']+)'/g)].map(
        (match) => match[1],
      ),
    ).toEqual([...POLICY_KINDS]);
  },
);

dbTest(
  'policy defaults backfill is audited, preserves overrides, and clears tenant within the migration run',
  async ({ freshDb, onTestFinished }) => {
    const migrator = await freshDb.migrator();
    await seedOrgs(migrator);
    const db = drizzle({ client: migrator });
    const override = {
      version: 1 as const,
      root: { kind: 'people' as const, ids: [ID] },
    };
    await asTenant(migrator, ORG_A, () => db.delete(schema.policyBinding));
    await asTenant(migrator, ORG_B, async () => {
      await db
        .delete(schema.policyBinding)
        .where(eq(schema.policyBinding.policy, 'directory_listing'));
      await db
        .delete(schema.policyBinding)
        .where(eq(schema.policyBinding.policy, 'attendance_tracked'));
      await db
        .update(schema.policyBinding)
        .set({ audience: override })
        .where(eq(schema.policyBinding.policy, 'login_access'));
    });
    const folder = await mkdtemp(join(tmpdir(), 'tactus-policy-backfill-'));
    onTestFinished(() => rm(folder, { recursive: true, force: true }));
    await mkdir(join(folder, 'meta'));
    const entries = [
      {
        idx: 0,
        version: '7',
        when: 1_900_000_000_000,
        tag: '0000_defaults',
        breakpoints: true,
      },
      {
        idx: 1,
        version: '7',
        when: 1_900_000_000_001,
        tag: '0001_probe',
        breakpoints: true,
      },
    ];
    await writeFile(
      join(folder, 'meta', '_journal.json'),
      JSON.stringify({ version: '7', dialect: 'postgresql', entries }),
    );
    await writeFile(
      join(folder, '0000_defaults.sql'),
      await readFile(
        join(MIGRATIONS_FOLDER, '0058_policy_binding_defaults.sql'),
        'utf8',
      ),
    );
    await writeFile(
      join(folder, '0001_probe.sql'),
      `DO $$ BEGIN
    IF coalesce(current_setting('tactus.org_id', true), '') <> '' THEN
      RAISE EXCEPTION 'policy backfill left a tenant set';
    END IF;
  END; $$;`,
    );
    const now = Temporal.Instant.from('2026-12-01T04:05:06Z');
    await migrate(migrator, new FixedClock(now), { migrationsFolder: folder });
    for (const orgId of [ORG_A, ORG_B])
      await asTenant(migrator, orgId, async () => {
        for (const policy of POLICY_KINDS)
          expect(await getPolicyAudience(db, policy)).toEqual(
            orgId === ORG_B && policy === 'login_access'
              ? override
              : DEFAULT_POLICY_BINDINGS[policy],
          );
        const rows = await db
          .select()
          .from(schema.auditLog)
          .where(
            and(
              eq(schema.auditLog.tableName, 'policy_binding'),
              eq(schema.auditLog.op, 'insert'),
              eq(schema.auditLog.recordedAt, now),
            ),
          );
        expect(rows).toHaveLength(orgId === ORG_A ? 3 : 2);
        expect(rows.every((row) => row.dbRole === ROLES.migrator)).toBe(true);
      });
    const after = await migrator.query<{ tenant: string }>(
      'select current_setting($1, true) as tenant',
      ['tactus.org_id'],
    );
    expect(after.rows).toEqual([{ tenant: '' }]);
  },
);
