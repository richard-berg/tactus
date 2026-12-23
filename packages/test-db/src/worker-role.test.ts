// The queue's role (#156, ADR-021): tactus_worker may work graphile-worker's queue and nothing else,
// and checkCommandLayer() reports any widening.
import { checkCommandLayer, checkRolePosture, ROLES } from '@tactus/db';
import { describe, expect } from 'vitest';
import { createSyntheticTables } from './fixtures/index.ts';
import { dbTest } from './index.ts';

const INSUFFICIENT_PRIVILEGE = '42501';

describe('tactus_worker', () => {
  dbTest('reads no tenant row and writes no audit row', async ({ freshDb }) => {
    await createSyntheticTables(await freshDb.migrator());
    const worker = await freshDb.worker();
    await expect(
      worker.query('select * from public.synthetic_parent'),
    ).rejects.toMatchObject({ code: INSUFFICIENT_PRIVILEGE });
    await expect(
      worker.query('insert into public.audit_log default values'),
    ).rejects.toMatchObject({ code: INSUFFICIENT_PRIVILEGE });
  });

  dbTest('can add a job', async ({ freshDb }) => {
    const worker = await freshDb.worker();
    await worker.query(
      `select graphile_worker.add_job('synthetic.ping', '{}')`,
    );
    const { rows } = await worker.query(
      'select task_identifier from graphile_worker.jobs',
    );
    expect(rows).toEqual([{ task_identifier: 'synthetic.ping' }]);
  });

  dbTest("can't migrate graphile-worker's schema", async ({ freshDb }) => {
    const worker = await freshDb.worker();
    await expect(
      worker.query('insert into graphile_worker.migrations (id) values (9999)'),
    ).rejects.toMatchObject({ code: INSUFFICIENT_PRIVILEGE });
  });
});

describe('checkCommandLayer() and tactus_worker', () => {
  dbTest('passes on the migrated template', async ({ freshDb }) => {
    expect(await checkCommandLayer(await freshDb.migrator())).toEqual([]);
  });

  dbTest('reports CREATE on the database', async ({ freshDb }) => {
    const migrator = await freshDb.migrator();
    await migrator.query(
      `grant create on database ${freshDb.name} to ${ROLES.worker}`,
    );
    const problem = `${ROLES.worker} has CREATE on database ${freshDb.name}`;
    expect(await checkCommandLayer(migrator)).toEqual([problem]);
    expect(await checkRolePosture(await freshDb.worker(), 'worker')).toEqual([
      problem,
    ]);
  });

  for (const [name, ddl, problem] of [
    [
      'SELECT on a public table',
      `grant select on public.audit_log to ${ROLES.worker}`,
      `audit_log: ${ROLES.worker} has SELECT`,
    ],
    [
      'a column privilege in public',
      `grant update (op) on public.audit_log to ${ROLES.worker}`,
      `audit_log: ${ROLES.worker} has UPDATE`,
    ],
    [
      'EXECUTE on a public function',
      `grant execute on function public.tactus_now() to ${ROLES.worker}`,
      `tactus_now(): ${ROLES.worker} has EXECUTE`,
    ],
    [
      'CREATE on a schema',
      `grant create on schema graphile_worker to ${ROLES.worker}`,
      `${ROLES.worker} has CREATE on schema graphile_worker`,
    ],
    [
      'no USAGE on graphile_worker',
      `revoke usage on schema graphile_worker from ${ROLES.worker}`,
      `${ROLES.worker} lacks USAGE on schema graphile_worker`,
    ],
    [
      'no policy on a graphile_worker table with row level security',
      'drop policy tactus_worker on graphile_worker._private_jobs',
      `graphile_worker._private_jobs: row level security has no policy for ${ROLES.worker}`,
    ],
  ] as const) {
    dbTest(`reports ${name}`, async ({ freshDb }) => {
      const migrator = await freshDb.migrator();
      await migrator.query(ddl);
      expect(await checkCommandLayer(migrator)).toEqual([problem]);
    });
  }
});
