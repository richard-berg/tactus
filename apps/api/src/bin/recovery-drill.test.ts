// #48. A real, deliberately narrow archive round trip in disposable test-db
// clones. No URLs, file access, role changes or access to hosted archives.
import { createHash } from 'node:crypto';
import { FixedClock } from '@tactus/clock';
import { schema, setSessionContext } from '@tactus/db';
import { createLogger, redactionPolicy } from '@tactus/observability';
import {
  canary,
  captureLogs,
  expectNoCanaries,
} from '@tactus/observability/testing';
import { dbTest } from '@tactus/test-db';
import {
  ORG_A,
  ORG_B,
  SYNTHETIC_ACTOR,
  SYNTHETIC_NOW,
  SYNTHETIC_ORGS,
  SYNTHETIC_REQUEST_ID,
  createSyntheticTables,
  seedSyntheticRows,
  withNow,
  asTenant,
} from '@tactus/test-db/fixtures';
import { drizzle } from 'drizzle-orm/node-postgres';
import { escapeIdentifier, type Client } from 'pg';
import { expect } from 'vitest';
import { runVerifyRestore } from './verify-restore.ts';

const clock = new FixedClock(SYNTHETIC_NOW);
const privateNote = canary('drill-note');
const tenants = [ORG_A, ORG_B];
const globalTables = ['org', 'synthetic_person'];
const tenantTables = [
  'synthetic_parent',
  'synthetic_child',
  'synthetic_membership',
];
// Trusted inventory, including empty membership parts. No archive chooses SQL identifiers.
const inventory = [
  ...globalTables.map((table) => ({ table, orgId: null })),
  ...tenants.flatMap((orgId) =>
    tenantTables.map((table) => ({ table, orgId })),
  ),
];
type Archive = Map<string, string>;
const digest = (body: string) =>
  createHash('sha256').update(body).digest('hex');
const context = (client: Client, orgId: string | null) =>
  setSessionContext(client, {
    orgId,
    actor: { kind: 'person', id: SYNTHETIC_ACTOR },
    requestId: SYNTHETIC_REQUEST_ID,
    now: clock.now(),
  });

async function exportFixture(source: Client, objects: Archive) {
  await source.query('begin isolation level repeatable read read only');
  try {
    const roots = await source.query<{ id: string }>(
      'select id from public.org order by id',
    );
    if (roots.rows.map((row) => row.id).join() !== tenants.join())
      throw new Error('Missing fixture tenant');
    const create = (key: string, body: string) => {
      if (objects.has(key)) throw new Error('Archive already exists');
      objects.set(key, body);
    };
    const manifest = [];
    for (const [index, { orgId, table }] of inventory.entries()) {
      await context(source, orgId);
      const { rows } = await source.query<{ body: string }>(
        `select to_jsonb(t)::text as body from only public.${escapeIdentifier(table)} t
        ${orgId ? 'where org_id=$1' : ''} order by id`,
        orgId ? [orgId] : [],
      );
      const body = '[' + rows.map((row) => row.body).join(',') + ']';
      const key = String(index);
      create(key, body);
      manifest.push({
        key,
        table,
        orgId,
        count: rows.length,
        digest: digest(body),
      });
    }
    create('manifest', JSON.stringify(manifest));
    create('complete', digest(JSON.stringify(manifest)));
  } finally {
    await source.query('rollback');
  }
}

function readArray(body: string): unknown[] {
  try {
    const rows: unknown = JSON.parse(body);
    if (Array.isArray(rows)) return rows;
  } catch {
    // Parser diagnostics can contain the affected data.
  }
  throw new Error('Invalid archive part');
}

async function restoreFixture(
  target: Client,
  objects: Archive,
  interrupt = false,
) {
  const manifest = objects.get('manifest');
  if (
    !manifest ||
    objects.get('complete') !== digest(manifest) ||
    objects.size !== inventory.length + 2
  )
    throw new Error('Incomplete archive');
  const descriptions = readArray(manifest);
  if (descriptions.length !== inventory.length)
    throw new Error('Incomplete archive');
  await target.query('begin');
  try {
    for (const [index, { table, orgId }] of inventory.entries()) {
      const key = String(index);
      const body = objects.get(key);
      const entry: unknown = descriptions[index];
      if (!body) throw new Error('Missing part');
      const rows = readArray(body);
      if (
        JSON.stringify(entry) !==
        JSON.stringify({
          key,
          table,
          orgId,
          count: rows.length,
          digest: digest(body),
        })
      )
        throw new Error('Invalid archive part');
      await context(target, orgId);
      const name = 'public.' + escapeIdentifier(table);
      const existing = await target.query(
        `select 1 from only ${name} ${orgId ? 'where org_id=$1' : ''} limit 1`,
        orgId ? [orgId] : [],
      );
      if (existing.rowCount) throw new Error('Nonempty restore target');
      const result = await target.query(
        `insert into ${name} select * from jsonb_populate_recordset(null::${name}, $1::jsonb)`,
        [body],
      );
      if (result.rowCount !== rows.length)
        throw new Error('Incomplete restore');
      if (interrupt && orgId === ORG_A) throw new Error('Interrupted restore');
    }
    await target.query('commit');
  } catch (error) {
    await target.query('rollback');
    throw error;
  }
}

dbTest(
  'isolated logical recovery restores both tenants and detects incomplete, interrupted and substituted parts',
  async ({ fileDb, freshDb }) => {
    const source = await fileDb.migrator();
    const restored = await freshDb.migrator();
    await createSyntheticTables(source);
    await createSyntheticTables(restored);
    await withNow(source, () =>
      drizzle({ client: source })
        .insert(schema.org)
        .values([...SYNTHETIC_ORGS]),
    );
    await seedSyntheticRows(source);
    await asTenant(source, ORG_B, () =>
      source.query(
        `insert into synthetic_child(org_id,id,parent_id,private_note)
    select org_id,$2,id,$3 from synthetic_parent where org_id=$1 order by id limit 1`,
        [ORG_B, '01920000-0000-7000-8000-0000000002b3', privateNote],
      ),
    );
    const objects: Archive = new Map();
    await exportFixture(source, objects);
    await expect(exportFixture(source, objects)).rejects.toThrow(
      'Archive already exists',
    );
    for (const missing of ['complete', 'manifest', '6', '7']) {
      const partial = new Map(objects);
      partial.delete(missing);
      await expect(restoreFixture(restored, partial)).rejects.toThrow(
        'Incomplete archive',
      );
    }
    const swapped = new Map(objects);
    // Same number of rows, so this exercises the checksum, not a count mismatch.
    const original = objects.get('6');
    if (!original?.includes(privateNote))
      throw new Error('Missing synthetic part');
    swapped.set('6', original.replace(privateNote, 'synthetic replacement'));
    await expect(restoreFixture(restored, swapped)).rejects.toThrow(
      'Invalid archive part',
    );
    await expect(restoreFixture(restored, objects, true)).rejects.toThrow(
      'Interrupted restore',
    );
    expect((await restored.query('select 1 from public.org')).rowCount).toBe(0);
    await restoreFixture(restored, objects);
    await expect(restoreFixture(restored, objects)).rejects.toThrow(
      'Nonempty restore target',
    );
    const replay: Archive = new Map();
    await exportFixture(restored, replay);
    expect(replay.get('complete') === objects.get('complete')).toBe(true);
    const logs = captureLogs();
    const logger = createLogger({
      clock,
      policy: redactionPolicy([]),
      destination: logs.destination,
    });
    const verify = () =>
      runVerifyRestore({ source, restored, clock, logger, schemaOnly: false });
    expect(await verify()).toBe(0);
    await asTenant(restored, ORG_B, () =>
      restored.query('delete from synthetic_child where org_id=$1', [ORG_B]),
    );
    expect(await verify()).toBe(1);
    expectNoCanaries(logs.text(), [privateNote, ORG_A, ORG_B]);
  },
);
