// Guarded job enqueueing at the database (#114, ADR-005, C4): tactus_app has no way into
// graphile_worker except tactus_enqueue_job(), which checks its input and never echoes it.
import { Temporal } from '@tactus/clock';
import { encodeInstant, SESSION_SETTINGS } from '@tactus/db';
import type { Client } from 'pg';
import { describe, expect } from 'vitest';
import { dbTest } from './index.ts';

const INSUFFICIENT_PRIVILEGE = '42501';
const RAISE_EXCEPTION = 'P0001';
const NOW = Temporal.Instant.from('2026-11-01T08:15:30.987654Z');
// A recognizable value that must never appear in an error.
const SECRET = 'tactus-canary-job-payload-5d1e';

const ENQUEUE = `select public.tactus_enqueue_job($1, $2::jsonb, null, null, $3, null, null, null)`;

/** Runs `fn` in a transaction, with `tactus.now` set unless `now` is null, then rolls back. */
async function inTransaction<T>(
  client: Client,
  fn: () => Promise<T>,
  now: Temporal.Instant | null = NOW,
): Promise<T> {
  await client.query('begin');
  try {
    if (now) {
      await client.query('select set_config($1, $2, true)', [
        SESSION_SETTINGS.now,
        encodeInstant(now),
      ]);
    }
    return await fn();
  } finally {
    await client.query('rollback');
  }
}

const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );

describe('graphile_worker, as tactus_app', () => {
  for (const [name, statement] of [
    [
      'calling add_job() directly',
      `select graphile_worker.add_job('synthetic.ping', '{}')`,
    ],
    [
      'selecting from graphile_worker.jobs',
      'select * from graphile_worker.jobs',
    ],
    [
      'selecting from a private table',
      'select * from graphile_worker._private_jobs',
    ],
  ] as const) {
    dbTest(`${name} fails with 42501`, async ({ freshDb }) => {
      const app = await freshDb.app();
      await expect(
        inTransaction(app, () => app.query(statement)),
      ).rejects.toMatchObject({ code: INSUFFICIENT_PRIVILEGE });
    });
  }
});

describe('tactus_enqueue_job()', () => {
  dbTest(
    "enqueues as tactus_app, at tactus.now by default, never the database's clock",
    async ({ freshDb }) => {
      const app = await freshDb.app();
      await app.query('begin');
      await app.query('select set_config($1, $2, true)', [
        SESSION_SETTINGS.now,
        encodeInstant(NOW),
      ]);
      await app.query(ENQUEUE, ['synthetic.ping', '{"a": 1}', null]);
      await app.query('commit');
      const migrator = await freshDb.migrator();
      const { rows } = await migrator.query(
        // The jobs view leaves out the payload, so it comes from the private table.
        `select j.task_identifier, p.payload, j.max_attempts, j.priority, j.key, j.queue_name,
           to_char(j.run_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as run_at
         from graphile_worker.jobs j join graphile_worker._private_jobs p using (id)`,
      );
      expect(rows).toEqual([
        {
          task_identifier: 'synthetic.ping',
          payload: { a: 1 },
          max_attempts: 25,
          priority: 0,
          key: null,
          queue_name: null,
          run_at: NOW.toString({ fractionalSecondDigits: 6 }),
        },
      ]);
    },
  );

  for (const [name, args, now, message] of [
    [
      'tactus.now is unset',
      ['synthetic.ping', JSON.stringify({ note: SECRET }), null],
      null,
      'tactus_now: tactus.now is not set',
    ],
    ...[
      'synthetic',
      'Synthetic.ping',
      'synthetic..ping',
      'synthetic.ping.',
      `synthetic.${'p'.repeat(119)}`,
    ].map(
      (task) =>
        [
          `the task name is ${JSON.stringify(task.slice(0, 20))}`,
          [task, JSON.stringify({ note: SECRET }), null],
          NOW,
          'tactus_enqueue_job: the task name is malformed',
        ] as const,
    ),
    ...[JSON.stringify([SECRET]), JSON.stringify(SECRET), 'null', '42'].map(
      (payload) =>
        [
          `the payload is ${payload.slice(0, 12)}`,
          ['synthetic.ping', payload, null],
          NOW,
          'tactus_enqueue_job: the payload must be a JSON object',
        ] as const,
    ),
    [
      'the job key mode is unknown',
      ['synthetic.ping', JSON.stringify({ note: SECRET }), SECRET],
      NOW,
      'tactus_enqueue_job: the job key mode is not known',
    ],
  ] as const) {
    dbTest(
      `fails with P0001, naming no value, when ${name}`,
      async ({ freshDb }) => {
        const app = await freshDb.app();
        const error = await inTransaction(
          app,
          () => failure(app.query(ENQUEUE, [...args])),
          now,
        );
        expect(error).toMatchObject({
          code: RAISE_EXCEPTION,
          message,
          detail: undefined,
        });
        expect(JSON.stringify(error)).not.toContain(SECRET);
        expect(String(error)).not.toContain(SECRET);
        const migrator = await freshDb.migrator();
        const { rows } = await migrator.query(
          'select count(*)::int as n from graphile_worker.jobs',
        );
        expect(rows).toEqual([{ n: 0 }]);
      },
    );
  }
});
