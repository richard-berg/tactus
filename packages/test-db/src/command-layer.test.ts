import { Temporal } from '@tactus/clock';
import {
  ACTOR_KINDS,
  checkAuditCoverage,
  checkCommandLayer,
  checkRlsCoverage,
  setSessionContext,
} from '@tactus/db';
import { EVENT_SOURCES } from '@tactus/domain';
import type { Client } from 'pg';
import { describe, expect } from 'vitest';
import {
  createSyntheticTables,
  ORG_A,
  SYNTHETIC_ACTOR,
  SYNTHETIC_NOW,
  SYNTHETIC_REQUEST_ID,
} from './fixtures/index.ts';
import { dbTest } from './index.ts';

const PERSON = '01920000-0000-7000-8000-0000000000a9';
const PARENT = '01920000-0000-7000-8000-0000000000b9';
const RLS_VIOLATION = '42501';
const RAISE_EXCEPTION = 'P0001';
const ENQUEUE_JOB =
  'public.tactus_enqueue_job(text, jsonb, timestamptz, text, text, text, int2, int2)';

async function inTransaction<T>(client: Client, fn: () => Promise<T>) {
  await client.query('begin');
  try {
    return await fn();
  } finally {
    await client.query('rollback');
  }
}

describe('checkCommandLayer()', () => {
  dbTest(
    'passes the migrated template database, alongside the RLS and audit checks',
    async ({ db, freshDb }) => {
      const migrator = await freshDb.migrator();
      for (const client of [db, migrator]) {
        expect(await checkCommandLayer(client)).toEqual([]);
        expect(await checkRlsCoverage(client)).toEqual([]);
        expect(await checkAuditCoverage(client)).toEqual([]);
      }
    },
  );

  for (const { name, ddl, expected } of [
    {
      name: 'UPDATE on domain_event granted to the app',
      ddl: ['grant update on domain_event to tactus_app'],
      expected: ['domain_event: tactus_app has UPDATE'],
    },
    {
      name: 'a column-level UPDATE granted to the app',
      ddl: ['grant update (payload) on domain_event to tactus_app'],
      expected: ['domain_event: tactus_app has UPDATE'],
    },
    {
      name: 'DELETE on domain_event granted to the app',
      ddl: ['grant delete on domain_event to tactus_app'],
      expected: ['domain_event: tactus_app has DELETE'],
    },
    {
      name: 'EXECUTE on tactus_now() granted to PUBLIC',
      ddl: ['grant execute on function public.tactus_now() to public'],
      expected: ['public.tactus_now(): PUBLIC has EXECUTE'],
    },
    {
      name: 'a volatile tactus_now()',
      ddl: ['alter function public.tactus_now() volatile'],
      expected: ['public.tactus_now() must be STABLE'],
    },
    {
      name: 'a tactus_now() without a pinned search_path',
      ddl: ['alter function public.tactus_now() reset search_path'],
      expected: ["public.tactus_now() must pin search_path = ''"],
    },
    {
      name: 'a source check that drifted from EVENT_SOURCES',
      ddl: [
        'alter table domain_event drop constraint domain_event_source_check',
        "alter table domain_event add constraint domain_event_source_check check (source in ('admin', 'self'))",
      ],
      expected: [
        `domain_event: constraint domain_event_source_check must allow exactly ${EVENT_SOURCES.join(', ')}`,
      ],
    },
    {
      name: 'a missing actor-kind check',
      ddl: [
        'alter table domain_event drop constraint domain_event_actor_kind_check',
      ],
      expected: [
        'domain_event: constraint domain_event_actor_kind_check is missing',
      ],
    },
    // #114
    {
      name: 'an audit actor-kind check that drifted from ACTOR_KINDS',
      ddl: [
        'alter table audit_log drop constraint audit_log_actor_kind_check',
        "alter table audit_log add constraint audit_log_actor_kind_check check (actor_kind in ('person'))",
      ],
      expected: [
        `audit_log: constraint audit_log_actor_kind_check must allow exactly ${ACTOR_KINDS.join(', ')}`,
      ],
    },
    {
      name: 'the actor_purpose check dropped from audit_log',
      ddl: [
        'alter table audit_log drop constraint audit_log_actor_purpose_check',
      ],
      expected: [
        'audit_log: constraint audit_log_actor_purpose_check is missing',
      ],
    },
    {
      name: 'tactus_enqueue_job() recreated without SECURITY DEFINER',
      ddl: [`alter function ${ENQUEUE_JOB} security invoker`],
      expected: ['public.tactus_enqueue_job() must be SECURITY DEFINER'],
    },
    {
      name: 'a tactus_enqueue_job() without a pinned search_path',
      ddl: [`alter function ${ENQUEUE_JOB} reset search_path`],
      expected: ["public.tactus_enqueue_job() must pin search_path = ''"],
    },
    {
      name: 'EXECUTE on tactus_enqueue_job() granted to PUBLIC',
      ddl: [`grant execute on function ${ENQUEUE_JOB} to public`],
      expected: ['public.tactus_enqueue_job(): PUBLIC has EXECUTE'],
    },
    {
      name: 'a missing tactus_enqueue_job()',
      ddl: [`drop function ${ENQUEUE_JOB}`],
      expected: ['public.tactus_enqueue_job() is missing; run the migrations'],
    },
    {
      name: 'USAGE on graphile_worker granted to the app',
      ddl: ['grant usage on schema graphile_worker to tactus_app'],
      expected: ['schema graphile_worker: tactus_app has USAGE'],
    },
    {
      name: 'SELECT on a graphile-worker table granted to the app',
      ddl: ['grant select on graphile_worker._private_jobs to tactus_app'],
      expected: ['graphile_worker._private_jobs: tactus_app has SELECT'],
    },
    {
      name: 'a graphile-worker sequence granted to the app',
      ddl: [
        'grant usage on sequence graphile_worker.tasks_id_seq to tactus_app',
      ],
      expected: ['graphile_worker.tasks_id_seq: tactus_app has USAGE'],
    },
    {
      name: 'EXECUTE on a graphile-worker function granted back to PUBLIC',
      ddl: [
        'grant execute on function graphile_worker.remove_job(text) to public',
      ],
      expected: ['graphile_worker.remove_job(text): tactus_app has EXECUTE'],
    },
    {
      name: 'a missing graphile_worker schema',
      ddl: ['drop schema graphile_worker cascade'],
      expected: ['schema graphile_worker is missing; run the migrations'],
    },
  ]) {
    dbTest(`reports ${name}`, async ({ freshDb }) => {
      const migrator = await freshDb.migrator();
      for (const statement of ddl) await migrator.query(statement);
      expect(await checkCommandLayer(migrator)).toEqual(expected);
      expect(await checkCommandLayer(await freshDb.app())).toEqual(expected);
    });
  }
});

describe('domain_event check constraints', () => {
  dbTest(
    'allow exactly EVENT_SOURCES and ACTOR_KINDS, in order, and a purpose only for system',
    async ({ db }) => {
      const { rows } = await db.query<{ name: string; definition: string }>(
        `select conname as name, pg_get_constraintdef(oid) as definition from pg_constraint
         where conrelid = 'public.domain_event'::regclass and contype = 'c' order by conname`,
      );
      const values = (list: readonly string[]) =>
        list.map((value) => `'${value}'::text`).join(', ');
      expect(rows).toEqual([
        {
          name: 'domain_event_actor_kind_check',
          definition: `CHECK ((actor_kind = ANY (ARRAY[${values(ACTOR_KINDS)}])))`,
        },
        {
          name: 'domain_event_actor_purpose_check',
          definition:
            "CHECK (((NOT (actor_kind IS DISTINCT FROM 'system'::text)) = (actor_purpose IS NOT NULL)))",
        },
        {
          name: 'domain_event_source_check',
          definition: `CHECK ((source = ANY (ARRAY[${values(EVENT_SOURCES)}])))`,
        },
      ]);
    },
  );
});

describe('tactus_now()', () => {
  dbTest(
    "returns the session's tactus.now, and only the migrator can call it",
    async ({ freshDb }) => {
      const migrator = await freshDb.migrator();
      const now = await inTransaction(migrator, async () => {
        await migrator.query(
          `select set_config('tactus.now', '2026-10-31 12:34:56.123456+00', true)`,
        );
        const { rows } = await migrator.query<{ now: string }>(
          `select to_char(public.tactus_now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') as now`,
        );
        return rows[0]?.now;
      });
      expect(now).toBe('2026-10-31T12:34:56.123456');

      const app = await freshDb.app();
      await expect(
        app.query('select public.tactus_now()'),
      ).rejects.toMatchObject({ code: '42501' });
    },
  );

  for (const [name, value, message] of [
    ['unset', '', 'tactus_now: tactus.now is not set'],
    ['the special value now', 'now', 'tactus_now: tactus.now is malformed'],
    [
      'a non-canonical form',
      '2026-10-31T12:34:56Z',
      'tactus_now: tactus.now is malformed',
    ],
  ] as const) {
    dbTest(
      `raises P0001 with no value when tactus.now is ${name}`,
      async ({ freshDb }) => {
        const migrator = await freshDb.migrator();
        const error = await inTransaction(migrator, async () => {
          await migrator.query(`select set_config('tactus.now', $1, true)`, [
            value,
          ]);
          return migrator.query('select public.tactus_now()').then(
            () => undefined,
            (e: unknown) => e,
          );
        });
        expect(error).toMatchObject({ code: RAISE_EXCEPTION, message });
      },
    );
  }
});

describe('setSessionContext() with no tenant (platform commands)', () => {
  dbTest(
    'hides tenant rows, refuses tenant writes, and audits global writes',
    async ({ freshDb }) => {
      const migrator = await freshDb.migrator();
      await createSyntheticTables(migrator);
      const app = await freshDb.app();
      await app.query('begin');
      await setSessionContext(app, {
        orgId: null,
        actor: { kind: 'person', id: SYNTHETIC_ACTOR },
        requestId: SYNTHETIC_REQUEST_ID,
        now: SYNTHETIC_NOW,
      });
      const tenant = await app.query<{ org_id: string | null }>(
        `select current_setting('tactus.org_id') as org_id`,
      );
      expect(tenant.rows).toEqual([{ org_id: '' }]);
      await app.query(
        `insert into synthetic_person (id, display_name) values ($1, 'Synthetic Person')`,
        [PERSON],
      );
      await app.query('savepoint before_tenant_write');
      await expect(
        app.query(
          `insert into synthetic_parent (org_id, id, person_id, label) values ($1, $2, $3, 'x')`,
          [ORG_A, PARENT, PERSON],
        ),
      ).rejects.toMatchObject({ code: RLS_VIOLATION });
      await app.query('rollback to savepoint before_tenant_write');
      expect((await app.query('select * from synthetic_parent')).rows).toEqual(
        [],
      );
      await app.query('commit');

      const audited = await migrator.query<{ op: string; at: string }>(
        `select op, to_char(recorded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at
         from global_audit_log where table_name = 'synthetic_person' and row_id = $1`,
        [PERSON],
      );
      expect(audited.rows).toEqual([
        {
          op: 'insert',
          at: Temporal.Instant.from(SYNTHETIC_NOW).toString({
            fractionalSecondDigits: 6,
          }),
        },
      ]);
    },
  );
});
