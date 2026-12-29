import { setImmediate } from 'node:timers/promises';
import { Temporal, timeContext, FixedClock } from '@tactus/clock';
import { schema, uuidv7, encodeInstant } from '@tactus/db';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { dbTest } from '@tactus/test-db';
import {
  ORG_A,
  ORG_B,
  SYNTHETIC_ACTOR,
  SYNTHETIC_NOW,
  SYNTHETIC_REQUEST_ID,
  syntheticSchema,
} from '@tactus/test-db/fixtures';
import { eq } from 'drizzle-orm';
import type { Pool } from 'pg';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { defineCommand } from './define.ts';
import {
  CommandConflictError,
  CommandForbidden,
  CommandInputError,
  CommandRejected,
  CommandWithoutEventError,
} from './errors.ts';
import { runCommand, withReadTransaction } from './run.ts';
import {
  context,
  CountingClock,
  events,
  NEW_PARENT,
  NEW_PARENT_2,
  PERSON_1,
  poolDouble,
  seeded,
  type SyntheticEvent,
} from './testing/fixtures.ts';

const { syntheticParent } = syntheticSchema;
const allow = () => Promise.resolve();
const orgA = context({ orgId: ORG_A });

/** Adds a `synthetic_parent` row in the current org and emits `synthetic.parent_added`. */
const addParent = defineCommand<
  'synthetic.add_parent',
  { id: string; label: string },
  { id: string },
  SyntheticEvent
>({
  type: 'synthetic.add_parent',
  scope: 'org',
  input: z.object({ id: z.uuid(), label: z.string().max(50) }),
  authorize: allow,
  async handler(tx, ctx, input) {
    await tx.insert(syntheticParent).values({
      orgId: ctx.orgId ?? '',
      id: input.id,
      personId: PERSON_1,
      label: input.label,
    });
    await tx.emit({
      type: 'synthetic.parent_added',
      parentId: input.id,
      label: input.label,
    });
    return { id: input.id };
  },
});

async function eventRows(pool: Pool, orgId: string) {
  return withReadTransaction(pool, context({ orgId }), (db) =>
    db.select().from(schema.domainEvent).orderBy(schema.domainEvent.seq),
  );
}

async function auditRows(migrator: { query: Pool['query'] }, orgId: string) {
  await migrator.query('begin');
  await migrator.query(`select set_config('tactus.org_id', $1, true)`, [orgId]);
  const { rows } = await migrator.query<{
    table_name: string;
    row_id: string;
    xact_id: string;
    recorded_at: string;
  }>(
    `select table_name, row_id, xact_id::text, to_char(recorded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as recorded_at
     from audit_log where table_name in ('synthetic_parent', 'domain_event') order by xact_seq`,
  );
  await migrator.query('commit');
  return rows;
}

async function parents(pool: Pool, orgId: string) {
  return withReadTransaction(pool, context({ orgId }), (db) =>
    db.select({ id: syntheticParent.id }).from(syntheticParent),
  );
}

for (const kind of ['command', 'read']) {
  for (const statement of ['begin', 'commit', 'rollback']) {
    dbTest(
      `abort discards a ${kind} connection waiting for ${statement}`,
      async ({ freshDb }) => {
        const { pool } = await seeded(freshDb, 1);
        const controller = new AbortController();
        const waiting = Promise.withResolvers<undefined>();
        const resume = Promise.withResolvers<undefined>();
        // Hold only the acknowledgement. In particular, Postgres may have
        // committed the command by the time the worker loses its connection.
        const delayed = {
          async connect() {
            const client = await pool.connect();
            const query = client.query.bind(client);
            return Object.create(client, {
              query: {
                value: (...args: unknown[]) => {
                  const [text] = args;
                  if (typeof text !== 'string' || !text.startsWith(statement))
                    return Reflect.apply(query, client, args) as unknown;
                  return query(text).then(async (result) => {
                    waiting.resolve(undefined);
                    await resume.promise;
                    return result;
                  });
                },
              },
            }) as typeof client;
          },
        };
        const failure = new Error('Synthetic failure');
        const check =
          statement === 'rollback' ? () => Promise.reject(failure) : allow;
        const running =
          kind === 'command'
            ? runCommand(
                delayed,
                orgA,
                { ...addParent, authorize: check },
                { id: NEW_PARENT, label: 'delayed' },
                { ...events, signal: controller.signal },
              )
            : withReadTransaction(delayed, orgA, check, controller.signal);
        try {
          await Promise.race([waiting.promise, running]);
          controller.abort();
          await expect(Promise.race([running, setImmediate()])).rejects.toBe(
            statement === 'rollback' ? failure : controller.signal.reason,
          );
          expect(pool.totalCount).toBe(0);
          const committed = kind === 'command' && statement === 'commit';
          expect(await eventRows(pool, ORG_A)).toHaveLength(committed ? 1 : 0);
        } finally {
          resume.resolve(undefined);
          await Promise.allSettled([running]);
        }
      },
    );
  }
}

describe('running a command', () => {
  dbTest(
    'abort discards the transaction and revokes a suspended handler before the next checkout',
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb, 1);
      const parentIds = async () =>
        (await parents(pool, ORG_A)).map((row) => row.id).sort();
      const before = await parentIds();
      const controller = new AbortController();
      const started = Promise.withResolvers<undefined>();
      const resume = Promise.withResolvers<undefined>();
      const late = Promise.withResolvers<PromiseSettledResult<unknown>[]>();
      const suspended = defineCommand<
        'synthetic.suspend',
        z.infer<typeof addParent.input>,
        { id: string },
        SyntheticEvent
      >({
        type: 'synthetic.suspend',
        scope: 'org',
        input: addParent.input,
        authorize: allow,
        async handler(tx, ctx, input) {
          const result = await addParent.handler(tx, ctx, input);
          const prepared = tx.select().from(syntheticParent).prepare('late');
          started.resolve(undefined);
          await resume.promise;
          late.resolve(
            await Promise.allSettled([
              prepared.execute(),
              tx.emit({
                type: 'synthetic.parent_added',
                parentId: input.id,
                label: 'late',
              }),
            ]),
          );
          return result;
        },
      });
      const input = { id: NEW_PARENT, label: 'suspended' };
      const interrupted = runCommand(pool, orgA, suspended, input, {
        ...events,
        signal: controller.signal,
      });
      try {
        await Promise.race([started.promise, interrupted]);
        controller.abort();
        await expect(interrupted).rejects.toBe(controller.signal.reason);
        expect(await parentIds()).toEqual(before);
        expect(await eventRows(pool, ORG_A)).toEqual([]);
        await runCommand(pool, orgA, addParent, input, events);
        resume.resolve(undefined);
        expect((await late.promise).map((r) => r.status)).toEqual([
          'rejected',
          'rejected',
        ]);
        expect(await parentIds()).toEqual([...before, NEW_PARENT].sort());
        expect(await eventRows(pool, ORG_A)).toHaveLength(1);
      } finally {
        resume.resolve(undefined);
        await Promise.allSettled([interrupted]);
      }
    },
  );

  dbTest(
    'commits state, one event, and audit rows that share its transaction',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const result = await runCommand(
        pool,
        orgA,
        addParent,
        { id: NEW_PARENT, label: 'new parent' },
        events,
      );
      expect(result).toEqual({ id: NEW_PARENT });

      const rows = await eventRows(pool, ORG_A);
      expect(rows).toHaveLength(1);
      const [event] = rows;
      expect(event).toMatchObject({
        orgId: ORG_A,
        type: 'synthetic.parent_added',
        payload: { parentId: NEW_PARENT, label: 'new parent' },
        source: 'admin',
        command: 'synthetic.add_parent',
        seq: 1,
        actorKind: 'person',
        actorId: SYNTHETIC_ACTOR,
        requestId: SYNTHETIC_REQUEST_ID,
      });
      const truncated = SYNTHETIC_NOW.round({ smallestUnit: 'microsecond' });
      expect(event?.occurredAt.equals(truncated)).toBe(true);

      const audits = (await auditRows(migrator, ORG_A)).filter(
        (row) => row.row_id === NEW_PARENT || row.row_id === event?.id,
      );
      expect(audits.map((row) => row.table_name)).toEqual([
        'synthetic_parent',
        'domain_event',
      ]);
      for (const audit of audits) {
        expect(audit.xact_id).toBe(String(event?.xactId));
        expect(audit.recorded_at).toBe(
          truncated.toString({ fractionalSecondDigits: 6 }),
        );
      }
    },
  );

  dbTest('numbers events 1, 2, … per command', async ({ freshDb }) => {
    const { pool } = await seeded(freshDb);
    const twice = defineCommand<
      'synthetic.add_two',
      object,
      null,
      SyntheticEvent
    >({
      type: 'synthetic.add_two',
      scope: 'org',
      input: z.object({}),
      authorize: allow,
      async handler(tx) {
        for (const id of [NEW_PARENT, NEW_PARENT_2]) {
          await tx.emit({
            type: 'synthetic.parent_added',
            parentId: id,
            label: 'x',
          });
        }
        return null;
      },
    });
    await runCommand(pool, orgA, twice, {}, events);
    await runCommand(
      pool,
      orgA,
      addParent,
      { id: NEW_PARENT, label: 'x' },
      events,
    );
    const seqs = (await eventRows(pool, ORG_A)).map((row) => [
      row.command,
      row.seq,
    ]);
    expect(seqs).toEqual([
      ['synthetic.add_two', 1],
      ['synthetic.add_parent', 1],
      ['synthetic.add_two', 2],
    ]);
  });

  dbTest(
    'reads the caller clock once and gives the handler one frozen instant',
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      const clock = new CountingClock();
      const seen: Temporal.Instant[] = [];
      const ids: string[] = [];
      const probe = defineCommand({
        type: 'synthetic.probe_clock',
        scope: 'org',
        input: z.object({}),
        authorize: allow,
        handler(_tx, ctx) {
          for (let i = 0; i < 3; i++) {
            seen.push(ctx.clock.now());
            ids.push(uuidv7(ctx.clock));
          }
          seen.push(ctx.now);
          return Promise.resolve('done');
        },
      });
      expect(await runCommand(pool, { ...orgA, clock }, probe, {})).toBe(
        'done',
      );
      expect(clock.reads).toBe(1);
      expect(seen.every((at) => at.equals(SYNTHETIC_NOW))).toBe(true);
      const millis = BigInt(SYNTHETIC_NOW.epochMilliseconds)
        .toString(16)
        .padStart(12, '0');
      for (const id of ids)
        expect(id.replaceAll('-', '').slice(0, 12)).toBe(millis);
    },
  );

  dbTest(
    'a handler that throws leaves nothing behind and rethrows its error',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const failure = new Error('handler failed');
      const failing = defineCommand<
        'synthetic.fail',
        object,
        never,
        SyntheticEvent
      >({
        type: 'synthetic.fail',
        scope: 'org',
        input: z.object({}),
        authorize: allow,
        async handler(tx, ctx) {
          await addParent.handler(tx, ctx, { id: NEW_PARENT, label: 'x' });
          throw failure;
        },
      });
      await expect(runCommand(pool, orgA, failing, {}, events)).rejects.toBe(
        failure,
      );
      expect(await parents(pool, ORG_A)).not.toContainEqual({ id: NEW_PARENT });
      expect(await eventRows(pool, ORG_A)).toEqual([]);
      expect(
        (await auditRows(migrator, ORG_A)).filter(
          (r) => r.row_id === NEW_PARENT,
        ),
      ).toEqual([]);
    },
  );

  dbTest(
    'authorize runs in the transaction, after the context is set, and can refuse',
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      let visible: number | undefined;
      const refused = defineCommand<
        'synthetic.refused',
        object,
        never,
        SyntheticEvent
      >({
        type: 'synthetic.refused',
        scope: 'org',
        input: z.object({}),
        async authorize(tx) {
          visible = (await tx.select().from(syntheticParent)).length;
          throw new CommandForbidden();
        },
        handler: () => Promise.reject(new Error('unreachable')),
      });
      await expect(
        runCommand(pool, orgA, refused, {}, events),
      ).rejects.toBeInstanceOf(CommandForbidden);
      expect(visible).toBe(2);
      expect(await eventRows(pool, ORG_A)).toEqual([]);
    },
  );

  test('invalid input throws CommandInputError before connecting, with no values', async () => {
    const pool = poolDouble();
    const secret = canary('label');
    const error: unknown = await runCommand(
      pool,
      orgA,
      addParent,
      { id: secret, label: `${secret}${'x'.repeat(60)}`, extra: secret },
      events,
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CommandInputError);
    expect((error as CommandInputError).issues).toEqual([
      { path: ['id'], code: 'invalid_format' },
      { path: ['label'], code: 'too_big' },
    ]);
    expect(pool.connects).toBe(0);
    expectNoCanaries(
      { error, message: (error as Error).message, json: JSON.stringify(error) },
      [secret],
    );
  });

  test('scope misuse throws before connecting', async () => {
    const pool = poolDouble();
    await expect(
      runCommand(pool, context({ orgId: null }), addParent, {}),
    ).rejects.toMatchObject({ reason: 'scope_needs_org' });
    const platform = defineCommand({
      type: 'synthetic.platform_noop',
      scope: 'platform',
      input: z.object({}),
      authorize: allow,
      handler: () => Promise.resolve(null),
    });
    await expect(runCommand(pool, orgA, platform, {})).rejects.toMatchObject({
      reason: 'scope_forbids_org',
    });
    expect(pool.connects).toBe(0);
  });

  dbTest('RLS refuses a write to another org', async ({ freshDb }) => {
    const { pool } = await seeded(freshDb);
    const crossOrg = defineCommand<
      'synthetic.cross_org',
      object,
      never,
      SyntheticEvent
    >({
      type: 'synthetic.cross_org',
      scope: 'org',
      input: z.object({}),
      authorize: allow,
      async handler(tx, ctx) {
        await tx.emit({
          type: 'synthetic.parent_added',
          parentId: NEW_PARENT,
          label: 'x',
        });
        await addParent.handler(
          tx,
          { ...ctx, orgId: ORG_B },
          { id: NEW_PARENT, label: 'x' },
        );
        throw new Error('unreachable');
      },
    });
    await expect(
      runCommand(pool, orgA, crossOrg, {}, events),
    ).rejects.toMatchObject({
      cause: { code: '42501' },
    });
    expect(await eventRows(pool, ORG_A)).toEqual([]);
    expect(await parents(pool, ORG_B)).not.toContainEqual({ id: NEW_PARENT });
  });

  describe('invariant 41: a command that writes must emit', () => {
    const silent = (allowNoEvent: boolean) =>
      defineCommand({
        type: 'synthetic.silent_write',
        scope: 'org',
        input: z.object({}),
        authorize: allow,
        allowNoEvent,
        async handler(tx) {
          await tx.insert(syntheticParent).values({
            orgId: ORG_A,
            id: NEW_PARENT,
            personId: PERSON_1,
            label: 'x',
          });
          return null;
        },
      });

    dbTest('refuses a silent write', async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      await expect(
        runCommand(pool, orgA, silent(false), {}),
      ).rejects.toBeInstanceOf(CommandWithoutEventError);
      expect(await parents(pool, ORG_A)).not.toContainEqual({ id: NEW_PARENT });
    });

    dbTest('commits it with allowNoEvent', async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      await runCommand(pool, orgA, silent(true), {});
      expect(await parents(pool, ORG_A)).toContainEqual({ id: NEW_PARENT });
    });

    dbTest(
      'commits a command that neither writes nor emits',
      async ({ freshDb }) => {
        const { pool } = await seeded(freshDb);
        const noop = defineCommand({
          type: 'synthetic.noop',
          scope: 'org',
          input: z.object({}),
          authorize: allow,
          handler: () => Promise.resolve(7),
        });
        expect(await runCommand(pool, orgA, noop, {})).toBe(7);
        expect(await eventRows(pool, ORG_A)).toEqual([]);
      },
    );
  });

  dbTest('an event that fails its schema rolls back', async ({ freshDb }) => {
    const { pool } = await seeded(freshDb);
    const bad = defineCommand<
      'synthetic.bad_event',
      object,
      never,
      SyntheticEvent
    >({
      type: 'synthetic.bad_event',
      scope: 'org',
      input: z.object({}),
      authorize: allow,
      async handler(tx, ctx) {
        await addParent.handler(tx, ctx, { id: NEW_PARENT, label: 'x' });
        await tx.emit({
          type: 'synthetic.parent_added',
          parentId: 'not-a-uuid',
          label: 'x',
        });
        throw new Error('unreachable');
      },
    });
    await expect(runCommand(pool, orgA, bad, {}, events)).rejects.toMatchObject(
      {
        reason: 'invalid_event',
      },
    );
    expect(await parents(pool, ORG_A)).not.toContainEqual({ id: NEW_PARENT });
    expect(await eventRows(pool, ORG_A)).toEqual([]);
  });

  dbTest(
    'diagnostic database causes cannot replace a command rejection',
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      for (const code of ['23505', '23P01']) {
        const cause = Object.assign(new Error('Synthetic database failure'), {
          code,
          constraint: canary('internal constraint'),
        });
        const rejection = new CommandRejected('invalid_selection', {
          status: 422,
          problemDetails: { field: 'selection' },
          cause,
        });
        const command = defineCommand<
          'synthetic.reject',
          object,
          never,
          SyntheticEvent
        >({
          type: 'synthetic.reject',
          scope: 'org',
          input: z.object({}),
          authorize: allow,
          handler: () => Promise.reject(rejection),
        });
        await expect(runCommand(pool, orgA, command, {}, events)).rejects.toBe(
          rejection,
        );
      }
    },
  );

  dbTest(
    'a unique violation becomes CommandConflictError, naming only the constraint',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      await migrator.query(
        'create unique index synthetic_parent_label_key on synthetic_parent (org_id, label)',
      );
      const secret = canary('duplicate label');
      const command = defineCommand<
        'synthetic.add_twice',
        object,
        never,
        SyntheticEvent
      >({
        type: 'synthetic.add_twice',
        scope: 'org',
        input: z.object({}),
        authorize: allow,
        async handler(tx, ctx) {
          await addParent.handler(tx, ctx, { id: NEW_PARENT, label: secret });
          await addParent.handler(tx, ctx, { id: NEW_PARENT_2, label: secret });
          throw new Error('unreachable');
        },
      });
      const error: unknown = await runCommand(
        pool,
        orgA,
        command,
        {},
        events,
      ).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(CommandConflictError);
      expect(error).toMatchObject({
        code: 'conflict',
        constraint: 'synthetic_parent_label_key',
      });
      expectNoCanaries(
        {
          error,
          json: JSON.stringify(error),
          message: (error as Error).message,
        },
        [secret],
      );
    },
  );

  dbTest(
    "an exclusion violation becomes CommandRejected('fact_overlap')",
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      await migrator.query(
        `alter table synthetic_parent add constraint synthetic_parent_label_excl
           exclude using gist (tstzrange('2026-01-01', '2027-01-01') with &&) where (label = 'overlap')`,
      );
      const command = defineCommand<
        'synthetic.overlap',
        object,
        never,
        SyntheticEvent
      >({
        type: 'synthetic.overlap',
        scope: 'org',
        input: z.object({}),
        authorize: allow,
        async handler(tx, ctx) {
          await addParent.handler(tx, ctx, {
            id: NEW_PARENT,
            label: 'overlap',
          });
          await addParent.handler(tx, ctx, {
            id: NEW_PARENT_2,
            label: 'overlap',
          });
          throw new Error('unreachable');
        },
      });
      const error: unknown = await runCommand(
        pool,
        orgA,
        command,
        {},
        events,
      ).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(CommandRejected);
      expect(error).toMatchObject({
        code: 'fact_overlap',
        status: 409,
        problemDetails: { constraint: 'synthetic_parent_label_excl' },
      });
    },
  );

  dbTest(
    'a failed command leaves no session context on its pooled connection',
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb, 1);
      const failing = defineCommand({
        type: 'synthetic.fail_midway',
        scope: 'org',
        input: z.object({}),
        authorize: allow,
        async handler(tx) {
          await tx.execute('select 1/0');
          return null;
        },
      });
      await expect(runCommand(pool, orgA, failing, {})).rejects.toBeDefined();
      const client = await pool.connect();
      try {
        const { rows } = await client.query<Record<string, string | null>>(
          `select current_setting('tactus.org_id', true) as org_id,
             current_setting('tactus.actor_kind', true) as actor_kind,
             current_setting('tactus.now', true) as now`,
        );
        expect(rows[0]).toEqual({ org_id: '', actor_kind: '', now: '' });
        // The same connection, and it's healthy.
        expect(pool.totalCount).toBe(1);
      } finally {
        client.release();
      }
    },
  );
});

describe('withReadTransaction()', () => {
  dbTest(
    'sets the tenant and tactus.now, and is read-only under time travel',
    async ({ freshDb }) => {
      const { pool } = await seeded(freshDb);
      const wall = new FixedClock(SYNTHETIC_NOW);
      const settings = (timeTravel: { instant: Temporal.Instant } | null) =>
        withReadTransaction(
          pool,
          context({ orgId: ORG_A, ...timeContext(wall, timeTravel) }),
          async (db) => {
            const result = await db.execute<{
              read_only: string;
              org_id: string;
              now: string;
            }>(
              `select current_setting('transaction_read_only') as read_only,
               current_setting('tactus.org_id') as org_id, current_setting('tactus.now') as now`,
            );
            return result.rows[0];
          },
        );
      expect(await settings(null)).toEqual({
        read_only: 'off',
        org_id: ORG_A,
        now: '2026-10-31 12:34:56.123456+00',
      });
      const past = { instant: SYNTHETIC_NOW.subtract({ hours: 24 }) };
      expect(await settings(past)).toEqual({
        read_only: 'on',
        org_id: ORG_A,
        now: encodeInstant(SYNTHETIC_NOW),
      });
      const historical = context({ orgId: ORG_A, ...timeContext(wall, past) });
      await expect(
        withReadTransaction(pool, historical, (db) =>
          db.execute("select set_config('transaction_read_only','off',true)"),
        ),
      ).rejects.toMatchObject({ cause: { code: '25001' } });
      await expect(
        withReadTransaction(pool, historical, (db) =>
          db
            .select()
            .from(syntheticParent)
            .where(eq(syntheticParent.orgId, ORG_B)),
        ),
      ).resolves.toEqual([]);
      await expect(
        withReadTransaction(
          pool,
          context({ orgId: ORG_A, timeTravel: { instant: SYNTHETIC_NOW } }),
          (db) =>
            db.delete(syntheticParent).where(eq(syntheticParent.orgId, ORG_A)),
        ),
      ).rejects.toMatchObject({ cause: { code: '25006' } });
    },
  );
});
