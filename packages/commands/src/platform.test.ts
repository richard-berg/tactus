import { schema } from '@tactus/db';
import { dbTest } from '@tactus/test-db';
import { ORG_A, ORG_B, syntheticSchema } from '@tactus/test-db/fixtures';
import type { Client } from 'pg';
import { describe, expect } from 'vitest';
import { z } from 'zod';
import { defineCommand } from './define.ts';
import { CommandMisuseError } from './errors.ts';
import { runCommand, withReadTransaction } from './run.ts';
import {
  context,
  events,
  NEW_PARENT,
  NEW_PARENT_2,
  NEW_PERSON,
  PERSON_1,
  seeded,
  type SyntheticEvent,
} from './testing/fixtures.ts';

const { syntheticParent, syntheticPerson } = syntheticSchema;
const allow = () => Promise.resolve();
const platform = context({ orgId: null });

const sweep = defineCommand<'synthetic.sweep', object, null, SyntheticEvent>({
  type: 'synthetic.sweep',
  scope: 'platform',
  input: z.object({}),
  authorize: allow,
  async handler(tx) {
    await tx
      .insert(syntheticPerson)
      .values({ id: NEW_PERSON, displayName: 'New' });
    for (const [orgId, parentId] of [
      [ORG_A, NEW_PARENT],
      [ORG_B, NEW_PARENT_2],
    ] as const) {
      await tx.forOrg(orgId, async (inOrg, ctx) => {
        expect(ctx.orgId).toBe(orgId);
        await inOrg.insert(syntheticParent).values({
          orgId,
          id: parentId,
          personId: PERSON_1,
          label: 'swept',
        });
        await inOrg.emit({
          type: 'synthetic.person_added',
          personId: NEW_PERSON,
        });
      });
    }
    return null;
  },
});

async function xactIds(migrator: Client) {
  const ids = new Set<string>();
  for (const orgId of [ORG_A, ORG_B]) {
    await migrator.query('begin');
    await migrator.query(`select set_config('tactus.org_id', $1, true)`, [
      orgId,
    ]);
    const { rows } = await migrator.query<{ xact_id: string }>(
      `select distinct xact_id::text from audit_log where table_name = 'synthetic_parent' and row_id in ($1, $2)`,
      [NEW_PARENT, NEW_PARENT_2],
    );
    await migrator.query('commit');
    for (const row of rows) ids.add(row.xact_id);
  }
  const global = await migrator.query<{ xact_id: string }>(
    `select xact_id::text from global_audit_log where table_name = 'synthetic_person' and row_id = $1`,
    [NEW_PERSON],
  );
  for (const row of global.rows) ids.add(row.xact_id);
  return ids;
}

describe('platform commands', () => {
  dbTest(
    'write global rows, then events in each org through forOrg(), in one transaction',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      await runCommand(pool, platform, sweep, {}, events);
      for (const [orgId, seq] of [
        [ORG_A, 1],
        [ORG_B, 2],
      ] as const) {
        const rows = await withReadTransaction(pool, context({ orgId }), (db) =>
          db.select().from(schema.domainEvent),
        );
        expect(rows.map((r) => [r.orgId, r.type, r.seq])).toEqual([
          [orgId, 'synthetic.person_added', seq],
        ]);
      }
      const ids = await xactIds(migrator);
      expect(ids.size).toBe(1);
    },
  );

  dbTest(
    'outside forOrg() there is no tenant: reads are empty and emit() refuses',
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      const counts: number[] = [];
      const probe = defineCommand<
        'synthetic.probe',
        object,
        null,
        SyntheticEvent
      >({
        type: 'synthetic.probe',
        scope: 'platform',
        input: z.object({}),
        authorize: allow,
        async handler(tx) {
          counts.push((await tx.select().from(syntheticParent)).length);
          await tx.forOrg(ORG_A, async (inOrg) => {
            counts.push((await inOrg.select().from(syntheticParent)).length);
          });
          counts.push((await tx.select().from(syntheticParent)).length);
          await tx
            .forOrg(ORG_B, () => Promise.reject(new Error('inside forOrg')))
            .catch(() => undefined);
          counts.push((await tx.select().from(syntheticParent)).length);
          await tx.emit({
            type: 'synthetic.person_added',
            personId: NEW_PERSON,
          });
          return null;
        },
      });
      await expect(
        runCommand(pool, platform, probe, {}, events),
      ).rejects.toMatchObject({
        reason: 'emit_without_tenant',
      });
      expect(counts).toEqual([0, 2, 0, 0]);
    },
  );

  dbTest('forOrg() refuses nesting and org commands', async ({ freshDb }) => {
    const { pool } = await seeded(freshDb);
    const nested = defineCommand({
      type: 'synthetic.nested',
      scope: 'platform',
      input: z.object({}),
      authorize: allow,
      handler: (tx) =>
        tx.forOrg(ORG_A, (inOrg) =>
          inOrg.forOrg(ORG_B, () => Promise.resolve(null)),
        ),
    });
    await expect(runCommand(pool, platform, nested, {})).rejects.toMatchObject({
      reason: 'nested_for_org',
    });
    const inOrgCommand = defineCommand({
      type: 'synthetic.for_org_in_org',
      scope: 'org',
      input: z.object({}),
      authorize: allow,
      handler: (tx) => tx.forOrg(ORG_B, () => Promise.resolve(null)),
    });
    await expect(
      runCommand(pool, context({ orgId: ORG_A }), inOrgCommand, {}),
    ).rejects.toBeInstanceOf(CommandMisuseError);
  });
});
