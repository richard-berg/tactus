import { schema, uuidv7 } from '@tactus/db';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_B,
  ORG_A_GROUPS,
  ORG_A_PEOPLE,
  ORG_A_POSITIONS,
  seedTaxonomy,
  SYNTHETIC_OPERATOR,
} from '@tactus/test-db/fixtures';
import type { Client } from 'pg';
import { expect, test } from 'vitest';
import { sql } from 'drizzle-orm';
import { createGroupCommand } from './taxonomy/groups.ts';
import { z } from 'zod';
import { defineCommand, type CommandTx } from './define.ts';
import { makeGoLiveCommand } from './people/go-live.ts';
import { runCommand } from './run.ts';
import { context } from './testing/fixtures.ts';
import { wipeOrgData } from './wipe.ts';

const id = '01920000-0000-7000-8000-000000007f02';
const ctx = context({
  orgId: ORG_A,
  actor: { kind: 'person', id: SYNTHETIC_OPERATOR },
});
function wipe(keepRows: Record<string, string[]> = {}, orgId = ORG_A) {
  return defineCommand({
    type: 'synthetic.wipe',
    scope: 'org',
    wipeIsolation: true,
    input: z.object({}),
    authorize: () => Promise.resolve(),

    async handler(tx) {
      const result = await wipeOrgData(tx, orgId, { keepRows });
      await tx.emit({
        type: 'org_settings.updated',
        changed: ['help_position_id'],
      });
      return result;
    },
  });
}

async function start(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  await seedTaxonomy(migrator);
  await asTenant(migrator, ORG_A, async () => {
    await migrator.query(
      'update org_settings set help_position_id=$1 where org_id=$2',
      [ORG_A_POSITIONS.president, ORG_A],
    );
    await migrator.query(
      'insert into audience_member (org_id,id,group_id,org_person_id) values ($1,$2,$3,$4)',
      [ORG_A, id, ORG_A_GROUPS.expression, ORG_A_PEOPLE[0]?.id],
    );
  });
  for (const tenant of [ORG_A, ORG_B]) {
    await asTenant(migrator, tenant, () =>
      migrator.query(
        `insert into domain_event (org_id,id,type,payload,source,command,seq,xact_id,occurred_at)
      values ($1,$2,'synthetic.item','{}','import','synthetic.record',1,pg_current_xact_id()::text::bigint, public.tactus_now())`,
        [tenant, id],
      ),
    );
  }
  return { migrator, pool: freshDb.appPool() };
}

function snapshot(client: Client, orgId: string) {
  return asTenant(client, orgId, async () => {
    const result = await client.query(
      `select
      (select jsonb_agg(p order by id) from org_person p where org_id=$1) people,
      (select jsonb_agg(s order by id) from org_settings s where org_id=$1) settings,
      (select jsonb_agg(g order by id) from person_group g where org_id=$1) groups,
      (select jsonb_agg(a order by id) from audience_member a where org_id=$1) members,
      (select jsonb_agg(e order by id) from domain_event e where org_id=$1) events,
      (select jsonb_agg(h order by id) from audit_log h where org_id=$1) history`,
      [orgId],
    );
    return JSON.stringify(result.rows);
  });
}

dbTest(
  'invariant NEW-52a-1: wipe child-first with kept IDs, clear settings and preserve every other tenant row',
  async ({ freshDb }) => {
    const { migrator, pool } = await start(freshDb);
    const before = await snapshot(migrator, ORG_B);
    const keep = ORG_A_POSITIONS.sectionLeader;
    const result = await runCommand(pool, ctx, wipe({ position: [keep] }), {});
    expect(result).toMatchObject({
      eventsDeleted: 1,
      deleted: { audience_member: 1, position: 2 },
      cleared: { org_settings: 1 },
    });
    expect(result.auditDeleted).toBeGreaterThan(1);
    await asTenant(migrator, ORG_A, async () => {
      expect(
        (
          await migrator.query('select id from position where org_id=$1', [
            ORG_A,
          ])
        ).rows,
      ).toEqual([{ id: keep }]);
      expect(
        (
          await migrator.query(
            'select help_position_id from org_settings where org_id=$1',
            [ORG_A],
          )
        ).rows,
      ).toEqual([{ help_position_id: null }]);
      expect(
        (
          await migrator.query(
            'select type from domain_event where org_id=$1',
            [ORG_A],
          )
        ).rows,
      ).toEqual([{ type: 'org_settings.updated' }]);
      expect(
        (
          await migrator.query(
            'select distinct table_name from audit_log where org_id=$1 order by table_name',
            [ORG_A],
          )
        ).rows,
      ).toEqual([
        { table_name: 'domain_event' },
        { table_name: 'org_settings' },
        { table_name: 'policy_binding' },
      ]);
    });
    expect(await snapshot(migrator, ORG_B)).toBe(before);
  },
);

dbTest(
  'a cascading delete cannot silently remove a retained audience member',
  async ({ freshDb }) => {
    const { migrator, pool } = await start(freshDb);
    const before = await snapshot(migrator, ORG_A);
    await expect(
      runCommand(pool, ctx, wipe({ audience_member: [id] }), {}),
    ).rejects.toMatchObject({ code: '23503' });
    expect(await snapshot(migrator, ORG_A)).toBe(before);
  },
);

dbTest(
  'an ordinary foreign key conflict rolls back a partially executed wipe',
  async ({ freshDb }) => {
    const { migrator, pool } = await start(freshDb);
    const before = await snapshot(migrator, ORG_A);
    const row = await asTenant(migrator, ORG_A, () =>
      migrator.query<{ id: string }>(
        'select id from group_membership where org_id=$1 limit 1',
        [ORG_A],
      ),
    );
    const [member] = row.rows;
    if (!member) throw new Error('missing fixture membership');
    await expect(
      runCommand(pool, ctx, wipe({ group_membership: [member.id] }), {}),
    ).rejects.toMatchObject({ cause: { code: '23503' } });
    expect(await snapshot(migrator, ORG_A)).toBe(before);
  },
);

dbTest(
  'tenant mismatch and invalid keep lists fail before any wipe',
  async ({ freshDb }) => {
    const { migrator, pool } = await start(freshDb);
    const before = await snapshot(migrator, ORG_A);
    await expect(
      runCommand(pool, ctx, wipe({}, ORG_B), {}),
    ).rejects.toMatchObject({ code: 'command_misuse' });
    for (const invalid of ['org_settings', 'audit_log', 'person', 'unknown']) {
      await expect(
        runCommand(pool, ctx, wipe({ [invalid]: [id] }), {}),
      ).rejects.toThrow('only purge tables can keep rows');
    }
    expect(await snapshot(migrator, ORG_A)).toBe(before);
  },
);

dbTest(
  'invariant 15: a live org refuses both the command operation and the database function',
  async ({ freshDb }) => {
    const { migrator, pool } = await start(freshDb);
    await runCommand(pool, ctx, makeGoLiveCommand({ gates: [] }), {
      confirmSlug: 'org-a',
    });
    const before = await snapshot(migrator, ORG_A);
    await expect(runCommand(pool, ctx, wipe(), {})).rejects.toMatchObject({
      code: 'org_not_in_evaluation',
    });
    await expect(
      asTenant(migrator, ORG_A, async () => {
        await migrator.query('delete from audience_member where org_id=$1', [
          ORG_A,
        ]);
        await migrator.query(
          "select * from tactus_purge_org_history($1,'{}')",
          [ORG_A],
        );
      }),
    ).rejects.toMatchObject({ code: 'P0001' });
    expect(await snapshot(migrator, ORG_A)).toBe(before);
  },
);

dbTest(
  'a wipe cannot remove an event emitted earlier in the same command',
  async ({ freshDb }) => {
    const { pool, migrator } = await start(freshDb);
    const before = await snapshot(migrator, ORG_A);
    const early = defineCommand({
      type: 'synthetic.early_event',
      scope: 'org',
      wipeIsolation: true,
      input: z.object({}),
      authorize: () => Promise.resolve(),
      async handler(tx) {
        await tx.emit({
          type: 'org_settings.updated',
          changed: ['help_position_id'],
        });
        await wipeOrgData(tx, ORG_A.toUpperCase());
      },
    });
    await expect(runCommand(pool, ctx, early, {})).rejects.toMatchObject({
      code: 'command_misuse',
      reason: 'wipe_after_emit',
    });
    expect(await snapshot(migrator, ORG_A)).toBe(before);
  },
);

dbTest(
  'the default read-committed transaction refuses a wipe before changing state',
  async ({ freshDb }) => {
    const { migrator, pool } = await start(freshDb);
    const before = await snapshot(migrator, ORG_A);
    const ordinary = defineCommand({
      type: 'synthetic.ordinary',
      scope: 'org',
      input: z.object({}),
      authorize: () => Promise.resolve(),
      handler: (tx) => wipeOrgData(tx, ORG_A),
    });
    await expect(runCommand(pool, ctx, ordinary, {})).rejects.toMatchObject({
      code: 'command_misuse',
      reason: 'wipe_requires_snapshot',
    });
    expect(await snapshot(migrator, ORG_A)).toBe(before);
  },
);

// Hold the wipe inside its group DELETE. The new group is invisible to that
// statement even under READ COMMITTED. Its later history purge must see the
// same snapshot or it loses the new group's event and audit history.
async function blockGroupDelete(
  tx: Pick<CommandTx, 'execute'>,
  locked: () => void,
) {
  await tx.execute(sql`select id from person_group where org_id=${ORG_A}
    and id=${ORG_A_GROUPS.board} for update`);
  locked();
  await expect
    .poll(
      async () => {
        const { rows } =
          await tx.execute(sql`select 1 from pg_locks where not granted
      and pg_backend_pid()=any(pg_blocking_pids(pid))`);
        return rows;
      },
      { timeout: 5000 },
    )
    .toHaveLength(1);
}

async function expectGroupHistory(
  client: Client,
  groupId: string,
  eventType: string,
) {
  const { rows } = await client.query(
    `select g.id from person_group g
    join audit_log a on a.org_id=g.org_id and a.table_name='person_group' and a.row_id=g.id and a.op='insert'
    join domain_event e on e.org_id=g.org_id and e.xact_id=a.xact_id and e.type=$3
      and e.payload->>'groupId'=g.id::text
    where g.org_id=$1 and g.id=$2`,
    [ORG_A, groupId, eventType],
  );
  expect(rows).toEqual([{ id: groupId }]);
}

dbTest(
  'a shared audience refresh job causes a serialization failure and rolls the wipe back',
  async ({ freshDb }) => {
    const { migrator, pool } = await start(freshDb);
    const locked = Promise.withResolvers<undefined>();
    const writer = defineCommand({
      ...createGroupCommand,
      async handler(tx, handlerCtx, input) {
        await blockGroupDelete(tx, () => {
          locked.resolve(undefined);
        });
        return createGroupCommand.handler(tx, handlerCtx, input);
      },
    });
    const [created] = await Promise.all([
      runCommand(pool, ctx, writer, { name: 'Concurrent group' }),
      locked.promise.then(() =>
        expect(runCommand(pool, ctx, wipe(), {})).rejects.toMatchObject({
          code: '40001',
        }),
      ),
    ]);
    await asTenant(migrator, ORG_A, async () => {
      await expectGroupHistory(migrator, created.groupId, 'group.defined');
      expect(
        (
          await migrator.query(
            'select id from person_group where org_id=$1 and id=$2',
            [ORG_A, ORG_A_GROUPS.board],
          )
        ).rows,
      ).toEqual([{ id: ORG_A_GROUPS.board }]);
      expect(
        (
          await migrator.query(
            'select help_position_id from org_settings where org_id=$1',
            [ORG_A],
          )
        ).rows,
      ).toEqual([{ help_position_id: ORG_A_POSITIONS.president }]);
      expect(
        (
          await migrator.query(
            'select type from domain_event where org_id=$1 order by type',
            [ORG_A],
          )
        ).rows,
      ).toEqual([{ type: 'group.defined' }, { type: 'synthetic.item' }]);
      expect(
        (
          await migrator.query(
            "select row_id from audit_log where org_id=$1 and table_name='domain_event' and op='insert' and row_id=$2",
            [ORG_A, id],
          )
        ).rows,
      ).toEqual([{ row_id: id }]);
    });
  },
);

dbTest(
  'a group inserted while its table is being wiped retains its event and audit history',
  async ({ freshDb }) => {
    const { migrator, pool } = await start(freshDb);
    const locked = Promise.withResolvers<undefined>();
    // A synthetic event isolates the snapshot guarantee from the competing
    // enqueue on the org's refresh job exercised above.
    const events = z.object({
      type: z.literal('synthetic.group_created'),
      groupId: z.uuid(),
    });
    const writer = defineCommand<
      'synthetic.create_group',
      object,
      { groupId: string },
      z.infer<typeof events>
    >({
      type: 'synthetic.create_group',
      scope: 'org',
      input: z.object({}),
      authorize: () => Promise.resolve(),
      async handler(tx, handlerCtx) {
        await blockGroupDelete(tx, () => {
          locked.resolve(undefined);
        });
        const groupId = uuidv7(handlerCtx.clock);
        await tx.insert(schema.personGroup).values({
          orgId: ORG_A,
          id: groupId,
          name: 'Concurrent group',
          kind: 'manual',
          expression: null,
        });
        await tx.emit({ type: 'synthetic.group_created', groupId });
        return { groupId };
      },
    });
    const [created, result] = await Promise.all([
      runCommand(pool, ctx, writer, {}, { events }),
      locked.promise.then(() => runCommand(pool, ctx, wipe(), {})),
    ]);
    expect(result.eventsDeleted).toBe(1);
    await asTenant(migrator, ORG_A, async () => {
      await expectGroupHistory(
        migrator,
        created.groupId,
        'synthetic.group_created',
      );
      expect(
        (
          await migrator.query('select id from person_group where org_id=$1', [
            ORG_A,
          ])
        ).rows,
      ).toEqual([{ id: created.groupId }]);
      expect(
        (
          await migrator.query(
            'select type from domain_event where org_id=$1 order by type',
            [ORG_A],
          )
        ).rows,
      ).toEqual([
        { type: 'org_settings.updated' },
        { type: 'synthetic.group_created' },
      ]);
    });
  },
);

test('platform commands cannot opt into wipe isolation', () => {
  expect(() => defineCommand({ ...wipe(), scope: 'platform' })).toThrow(
    'wipe isolation requires an org command',
  );
});

dbTest(
  'a wipe preserves the allowlist and removes captured mail and its audit history',
  async ({ freshDb }) => {
    const { migrator, pool } = await start(freshDb);
    await asTenant(migrator, ORG_A, async () => {
      await migrator.query(
        "insert into mail_allowlist_entry (org_id,id,address,created_at) values ($1,$2,'op@test.example',public.tactus_now())",
        [ORG_A, id],
      );
      await migrator.query(
        `insert into captured_mail (org_id,id,origin,reason,intended_recipients,from_header,reply_to,subject,text_body,headers,captured_at)
      values ($1,$2,'report','not_allowlisted','{member@test.example}','op@test.example','{}','Report','Text','{}',public.tactus_now())`,
        [ORG_A, id],
      );
    });
    const result = await runCommand(pool, ctx, wipe(), {});
    expect(result.deleted['captured_mail']).toBe(1);
    await asTenant(migrator, ORG_A, async () => {
      const { rows } = await migrator.query(
        `select
      (select count(*)::int from mail_allowlist_entry where org_id=$1) as entries,
      (select count(*)::int from captured_mail where org_id=$1) as captures,
      (select count(*)::int from audit_log where org_id=$1 and table_name='captured_mail') as history`,
        [ORG_A],
      );
      expect(rows).toEqual([{ entries: 1, captures: 0, history: 0 }]);
    });
  },
);
