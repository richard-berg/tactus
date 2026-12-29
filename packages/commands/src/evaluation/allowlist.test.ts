import { schema } from '@tactus/db';
import { dbTest } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_B,
  PERSON_LINKED,
  seedTaxonomy,
} from '@tactus/test-db/fixtures';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { expect } from 'vitest';
import type { CommandDefinition } from '../define.ts';
import { commands } from '../registry.ts';
import { runCommand } from '../run.ts';
import { systemActor } from '../system.ts';
import { context } from '../testing/fixtures.ts';
import {
  addMailAllowlistEntryCommand as add,
  removeMailAllowlistEntryCommand as remove,
} from './index.ts';

const admin = context({
  orgId: ORG_A,
  actor: { kind: 'person', id: PERSON_LINKED },
});
const input = { address: '   Op@Test.Example ', note: 'Test inbox' };

dbTest(
  'allowlist commands admit admins, refuse system actors and emit IDs only on actual writes',
  async ({ freshDb }) => {
    const pool = freshDb.appPool();
    const client = await freshDb.migrator();
    await seedTaxonomy(client);
    const db = drizzle({ client });
    for (const [command, data] of [
      [add, input],
      [remove, { entryId: ORG_A }],
    ] as [CommandDefinition, unknown][]) {
      expect(commands).toContain(command);
      await expect(
        runCommand(
          pool,
          { ...admin, actor: systemActor('seed.synthetic') },
          command,
          data,
        ),
      ).rejects.toMatchObject({ code: 'forbidden' });
    }
    const { entry } = await runCommand(pool, admin, add, input);
    expect(entry.address).toBe('op@test.example');
    await expect(
      runCommand(pool, admin, add, { address: entry.address }),
    ).resolves.toMatchObject({
      created: false,
      entry: { id: entry.id, note: input.note },
    });
    const target = { entryId: entry.id };
    await expect(
      runCommand(pool, { ...admin, orgId: ORG_B }, remove, target),
    ).rejects.toMatchObject({ code: 'not_found' });
    await runCommand(pool, admin, remove, target);
    await expect(runCommand(pool, admin, remove, target)).rejects.toMatchObject(
      { code: 'not_found' },
    );
    await asTenant(client, ORG_A, async () => {
      const e = schema.domainEvent;
      const events = await db
        .select({ type: e.type, payload: e.payload, source: e.source })
        .from(e)
        .where(eq(e.orgId, ORG_A))
        .orderBy(e.type);
      expect(events).toEqual(
        ['added', 'removed'].map((op) => ({
          type: 'mail_allowlist_entry.' + op,
          source: 'admin',
          payload: target,
        })),
      );
      const a = schema.auditLog;
      expect(
        await db
          .select({ op: a.op })
          .from(a)
          .where(eq(a.rowId, entry.id))
          .orderBy(a.op),
      ).toEqual([{ op: 'delete' }, { op: 'insert' }]);
    });
  },
);

dbTest(
  'concurrent adds serialize duplicate and cap checks',
  async ({ freshDb }) => {
    await seedTaxonomy(await freshDb.migrator());
    const pool = freshDb.appPool();
    const insert = (n: number) =>
      runCommand(pool, admin, add, {
        address: 'op' + String(n) + '@test.example',
      });
    const [one, two] = await Promise.all([insert(0), insert(0)]);
    expect(one.entry.id).toBe(two.entry.id);
    expect(one.created).not.toBe(two.created);
    for (let i = 1; i < 49; i++) await insert(i);
    const attempts = await Promise.allSettled([insert(49), insert(50)]);
    expect(attempts.filter((a) => a.status === 'fulfilled')).toHaveLength(1);
    expect(attempts.find((a) => a.status === 'rejected')).toMatchObject({
      reason: { code: 'mail_allowlist_full', status: 409 },
    });
    await expect(insert(0)).resolves.toMatchObject({ created: false });
  },
);
