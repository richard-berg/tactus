// The `system` actor (#114, C5; invariant NEW-28-system-jobs-1): it writes only through commands that
// list its purpose, which skip `authorize`, and every row it writes records the purpose.
import {
  schema,
  setSessionContext,
  SESSION_SETTINGS,
  type SessionContext,
} from '@tactus/db';
import { DomainEventEnvelope } from '@tactus/domain';
import { dbTest } from '@tactus/test-db';
import {
  ORG_A,
  SYNTHETIC_ACTOR,
  SYNTHETIC_NOW,
  SYNTHETIC_REQUEST_ID,
  syntheticSchema,
} from '@tactus/test-db/fixtures';
import type { Client } from 'pg';
import { describe, expect, expectTypeOf, test, vi } from 'vitest';
import { z } from 'zod';
import type { HandlerContext } from './context.ts';
import { defineCommand, type CommandTx } from './define.ts';
import { CommandForbidden } from './errors.ts';
import { runCommand, withReadTransaction } from './run.ts';
import { systemActor } from './system.ts';
import {
  context,
  events,
  NEW_PARENT,
  PERSON_1,
  poolDouble,
  seeded,
  type SyntheticEvent,
} from './testing/fixtures.ts';

const SEED = systemActor('seed.synthetic');
const IMPORT = systemActor('import.commit');
const JOB = systemActor('job.synthetic.ping');

type Authorize = (
  tx: CommandTx<SyntheticEvent>,
  ctx: HandlerContext,
  input: { id: string },
) => Promise<void>;

/** Adds a parent and emits `synthetic.parent_added`. Accepts `system`, if given. */
function addParent(authorize: Authorize, system?: readonly string[]) {
  return defineCommand<
    'synthetic.seed_parent',
    { id: string },
    null,
    SyntheticEvent
  >({
    type: 'synthetic.seed_parent',
    scope: 'org',
    input: z.object({ id: z.uuid() }),
    ...(system === undefined ? {} : { system }),
    authorize,
    async handler(tx, ctx, input) {
      await tx.insert(syntheticSchema.syntheticParent).values({
        orgId: ctx.orgId ?? '',
        id: input.id,
        personId: PERSON_1,
        label: 'seeded',
      });
      await tx.emit({
        type: 'synthetic.parent_added',
        parentId: input.id,
        label: 'seeded',
      });
      return null;
    },
  });
}

const refuse: Authorize = () => Promise.reject(new CommandForbidden());

/** Audit rows written by a system actor, read by the migrator with `orgId` as the tenant. */
async function systemAudits(migrator: Client, orgId: string) {
  await migrator.query('begin');
  try {
    await migrator.query(`select set_config('tactus.org_id', $1, true)`, [
      orgId,
    ]);
    const { rows } = await migrator.query<Record<string, string | null>>(
      `select table_name, actor_kind, actor_id, actor_purpose, request_id from audit_log
       where actor_kind = 'system' order by xact_id, xact_seq`,
    );
    return rows;
  } finally {
    await migrator.query('commit');
  }
}

describe('systemActor()', () => {
  test('builds a system actor with its purpose', () => {
    expect(systemActor('job.audience.refresh_org')).toEqual({
      kind: 'system',
      purpose: 'job.audience.refresh_org',
    });
  });

  for (const purpose of ['Seed', 'seed..x', 'seed.', '', 'a'.repeat(65)]) {
    test(`rejects the purpose ${JSON.stringify(purpose)}`, () => {
      expect(() => systemActor(purpose)).toThrow(TypeError);
    });
  }
});

describe('setSessionContext() with a system actor', () => {
  dbTest(
    'sets the kind, an empty actor ID, and the purpose',
    async ({ freshDb }) => {
      const app = await freshDb.app();
      await app.query('begin');
      await setSessionContext(app, {
        orgId: ORG_A,
        actor: SEED,
        requestId: SYNTHETIC_REQUEST_ID,
        now: SYNTHETIC_NOW,
      });
      const { rows } = await app.query(
        `select current_setting($1) as kind, current_setting($2) as id,
           current_setting($3) as purpose, current_setting($4) as request`,
        [
          SESSION_SETTINGS.actorKind,
          SESSION_SETTINGS.actorId,
          SESSION_SETTINGS.actorPurpose,
          SESSION_SETTINGS.requestId,
        ],
      );
      await app.query('rollback');
      expect(rows).toEqual([
        {
          kind: 'system',
          id: '',
          purpose: 'seed.synthetic',
          request: SYNTHETIC_REQUEST_ID,
        },
      ]);
    },
  );

  test('a system actor needs a request ID (a type error without one)', () => {
    expectTypeOf({
      orgId: ORG_A,
      actor: SEED,
      now: SYNTHETIC_NOW,
    }).not.toExtend<SessionContext>();
    expectTypeOf({
      orgId: ORG_A,
      actor: SEED,
      requestId: SYNTHETIC_REQUEST_ID,
      now: SYNTHETIC_NOW,
    }).toExtend<SessionContext>();
  });
});

describe('the per-command system opt-in', () => {
  dbTest(
    'a listed purpose skips authorize, commits, and is recorded on every row',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const authorize = vi.fn<Authorize>(refuse);
      const command = addParent(authorize, ['seed.synthetic', 'import.commit']);
      await runCommand(
        pool,
        context({ orgId: ORG_A, actor: SEED, source: 'system' }),
        command,
        { id: NEW_PARENT },
        events,
      );
      expect(authorize).not.toHaveBeenCalled();

      const rows = await withReadTransaction(
        pool,
        context({ orgId: ORG_A }),
        (db) => db.select().from(schema.domainEvent),
      );
      expect(rows).toHaveLength(1);
      const [row] = rows;
      expect(row).toMatchObject({
        source: 'system',
        actorKind: 'system',
        actorId: null,
        actorPurpose: 'seed.synthetic',
        requestId: SYNTHETIC_REQUEST_ID,
      });
      if (!row) throw new Error('no event');
      const envelope = DomainEventEnvelope.parse({
        ...row,
        actor: {
          kind: row.actorKind,
          id: row.actorId,
          purpose: row.actorPurpose,
        },
        xactId: String(row.xactId),
        occurredAt: row.occurredAt.toString(),
      });
      expect(envelope.actor).toEqual({
        kind: 'system',
        id: null,
        purpose: 'seed.synthetic',
      });

      expect(await systemAudits(migrator, ORG_A)).toEqual(
        ['synthetic_parent', 'domain_event'].map((table) => ({
          table_name: table,
          actor_kind: 'system',
          actor_id: null,
          actor_purpose: 'seed.synthetic',
          request_id: SYNTHETIC_REQUEST_ID,
        })),
      );
    },
  );

  for (const { name, actor, system } of [
    {
      name: 'an unlisted purpose',
      actor: IMPORT,
      system: ['seed.synthetic'],
    },
    { name: 'a command with no system list', actor: SEED, system: undefined },
    { name: 'a command with an empty list', actor: JOB, system: [] },
  ]) {
    test(`${name} is refused before connecting`, async () => {
      const pool = poolDouble();
      const authorize = vi.fn<Authorize>(refuse);
      await expect(
        runCommand(
          pool,
          context({ orgId: ORG_A, actor, source: 'system' }),
          addParent(authorize, system),
          { id: NEW_PARENT },
          events,
        ),
      ).rejects.toBeInstanceOf(CommandForbidden);
      expect(pool.connects).toBe(0);
      expect(authorize).not.toHaveBeenCalled();
    });
  }

  dbTest(
    'a person running a command with a system list still runs authorize',
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      const authorize = vi.fn<Authorize>(refuse);
      await expect(
        runCommand(
          pool,
          context({
            orgId: ORG_A,
            actor: { kind: 'person', id: SYNTHETIC_ACTOR },
          }),
          addParent(authorize, ['seed.synthetic']),
          { id: NEW_PARENT },
          events,
        ),
      ).rejects.toBeInstanceOf(CommandForbidden);
      expect(authorize).toHaveBeenCalledOnce();
    },
  );

  for (const purpose of ['Seed', 'seed..x', 'a'.repeat(65)]) {
    test(`defineCommand() rejects the system purpose ${JSON.stringify(purpose)}`, () => {
      expect(() => addParent(refuse, ['seed.synthetic', purpose])).toThrow(
        TypeError,
      );
    });
  }

  test('a definition without a system list accepts none', () => {
    expect(addParent(refuse).system).toEqual([]);
  });
});
