// The worker process (#156): the real entrypoint and, for signals and synthetic tasks, a fixture
// that calls the same runWorker(). Each runs as its own process against a fresh database.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { FixedClock } from '@tactus/clock';
import { schema, uuidv7 } from '@tactus/db';
import { deliverEmailTask } from '@tactus/domain';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  createSyntheticTables,
  ORG_A,
  ORG_A_PEOPLE,
  seedOrgs,
  seedSyntheticRows,
  SYNTHETIC_ACTOR,
  SYNTHETIC_NOW,
  SYNTHETIC_REQUEST_ID,
} from '@tactus/test-db/fixtures';
import { drizzle } from 'drizzle-orm/node-postgres';
import { runTaskListOnce } from 'graphile-worker';
import { describe, expect } from 'vitest';

const WORKER = fileURLToPath(new URL('worker.ts', import.meta.url));
const FIXTURE = fileURLToPath(
  new URL('fixtures/worker-child.ts', import.meta.url),
);

const env = (freshDb: FreshDb) => ({
  DATABASE_URL_WORKER: freshDb.url('worker'),
  DATABASE_URL: freshDb.url('app'),
});

/** Starts `script`. `message()` waits for its next IPC message; `exited` has its code and output. */
function start(
  script: string,
  environment: Record<string, string>,
  args: string[] = [],
) {
  const child = spawn(
    process.execPath,
    ['--conditions=@tactus/source', script, ...args],
    {
      env: { PATH: process.env['PATH'] ?? '', ...environment },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    },
  );
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on('data', (chunk) => {
      output += String(chunk);
    });
  }
  const messages: unknown[] = [];
  const waiting: ((message: unknown) => void)[] = [];
  child.on('message', (message) => {
    const next = waiting.shift();
    if (next) next(message);
    else messages.push(message);
  });
  const exited = once(child, 'close').then(([code]) => ({
    code: code as number | null,
    output,
    // The messages not already consumed via message(), for checking the exact report count.
    messages,
  }));
  const message = () =>
    Promise.race([
      messages.length > 0
        ? Promise.resolve(messages.shift())
        : new Promise((resolve) => waiting.push(resolve)),
      exited.then((result) => {
        throw new Error(`the worker exited early: ${result.output}`);
      }),
    ]);
  return { child, message, exited };
}

const records = (output: string) =>
  output
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      if (!line.startsWith('{')) throw new Error(`not a log line:\n${output}`);
      return JSON.parse(line) as Record<string, unknown>;
    });

async function setup(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  await createSyntheticTables(migrator);
  await seedSyntheticRows(migrator);
  const worker = await freshDb.worker();
  const ping = (wait: boolean, runAt: string | null = null) =>
    worker.query(
      `select graphile_worker.add_job('synthetic.ping', $1::json, run_at => $2)`,
      [
        JSON.stringify({
          orgId: ORG_A,
          actor: { kind: 'person', id: SYNTHETIC_ACTOR },
          requestId: SYNTHETIC_REQUEST_ID,
          source: 'admin',
          payload: { wait },
        }),
        runAt,
      ],
    );
  const jobs = async () =>
    (
      await migrator.query(
        `select task_identifier as task, attempts, locked_at is not null as locked
         from graphile_worker.jobs order by id`,
      )
    ).rows as unknown[];
  const touched = async () => {
    await migrator.query('begin');
    await migrator.query('select set_config($1, $2, true)', [
      'tactus.org_id',
      ORG_A,
    ]);
    const { rows } = await migrator.query<{ n: number }>(
      `select count(*)::int as n from synthetic_parent where label = 'touched'`,
    );
    await migrator.query('rollback');
    return rows[0]?.n ?? 0;
  };
  return { migrator, ping, jobs, touched };
}

// Fail the selected queue write with a value that must never reach diagnostics.
// An advisory lock lets a test hold the write in flight until the worker has seen a signal.
async function failingQueue(
  freshDb: FreshDb,
  write: 'claim' | 'result' | 'cron',
) {
  const t = await setup(freshDb);
  const marker = canary('queue-write');
  await t.migrator.query(`
    create function graphile_worker.synthetic_failure() returns trigger language plpgsql as $fn$
    begin
      perform pg_advisory_xact_lock(189);
      raise exception 'queue write failed %', current_setting('synthetic.failure');
    end
    $fn$;
  `);
  const triggers = {
    claim: `create trigger synthetic_failure before update of attempts on graphile_worker._private_jobs
            for each row execute function graphile_worker.synthetic_failure()`,
    result: `create trigger synthetic_failure before delete or update of last_error on graphile_worker._private_jobs
             for each row execute function graphile_worker.synthetic_failure()`,
    cron: `create trigger synthetic_failure before insert on graphile_worker._private_known_crontabs
           for each row execute function graphile_worker.synthetic_failure()`,
  };
  await t.migrator.query(triggers[write]);
  const queue = new URL(freshDb.url('worker'));
  queue.searchParams.set('options', '-c synthetic.failure=' + marker);
  const environment = {
    ...env(freshDb),
    DATABASE_URL_WORKER: queue.href,
    TACTUS_WORKER_CONCURRENCY: '1',
  };
  return { ...t, marker, environment };
}

const queued = (task: string) => ({ task, attempts: 0, locked: false });

describe('--once', () => {
  dbTest(
    'runs the due jobs and exits 0, leaving a future one',
    async ({ freshDb }) => {
      const t = await setup(freshDb);
      await t.ping(false);
      await t.ping(false);
      await t.ping(false, '2100-01-01T00:00:00Z');
      const { exited } = start(FIXTURE, env(freshDb), ['--once']);
      expect((await exited).code).toBe(0);
      expect(await t.jobs()).toEqual([queued('synthetic.ping')]);
      expect(await t.touched()).toBeGreaterThan(0);
    },
  );

  dbTest(
    'reports only a fixed message and job ID for a failed attempt, leaving it queued for retry',
    async ({ freshDb }) => {
      const t = await setup(freshDb);
      await t.ping(false);
      const { rows } = await t.migrator.query<{ id: string }>(
        'select id::text from graphile_worker.jobs',
      );
      const failure = canary('job-failure');
      const { message, exited } = start(
        FIXTURE,
        { ...env(freshDb), TEST_JOB_FAILURE: failure },
        ['--once'],
      );
      const report = await message();
      const { code, output } = await exited;
      expectNoCanaries([output, report], [failure]);
      expect(report).toEqual({ message: 'job failed', jobId: rows[0]?.id });
      expect(code).toBe(0);
      expect(await t.jobs()).toEqual([
        { ...queued('synthetic.ping'), attempts: 1 },
      ]);
    },
  );

  dbTest(
    'reports acquisition failure without Graphile tracing the raw database error in --once mode',
    async ({ freshDb }) => {
      const t = await failingQueue(freshDb, 'claim');
      await t.ping(false);
      const { message, exited } = start(FIXTURE, t.environment, ['--once']);
      const report = await message();
      const { code, output } = await exited;
      expectNoCanaries([output, report], [t.marker]);
      expect(report).toEqual({ message: 'failed to acquire a job' });
      expect(code).toBe(0);
      expect(records(output)).toContainEqual(
        expect.objectContaining({
          level: 'error',
          msg: 'failed to acquire a job',
        }),
      );
      expect(await t.jobs()).toEqual([queued('synthetic.ping')]);
    },
  );

  dbTest(
    'with the product registry and no queued jobs, exits 0',
    async ({ freshDb }) => {
      const { code, output } = await start(WORKER, env(freshDb), ['--once'])
        .exited;
      expect(code).toBe(0);
      expect(records(output).filter((r) => r['level'] === 'error')).toEqual([]);
    },
  );

  dbTest(
    'without provider settings the worker captures a blocked reminder, fails the allowed send and rejects an unverifiable report',
    async ({ freshDb }) => {
      const client = await freshDb.migrator();
      await seedOrgs(client);
      const queue = await freshDb.worker();
      const clock = new FixedClock(SYNTHETIC_NOW);
      const blocked = 'member@example.org';
      const allowed = 'operator@example.org';
      const unverified = 'unverified@example.org';
      // The reminders exercise the provider gate. A report without a schedule
      // and run must be rejected before it can even be captured.
      const deliveries = [
        { address: blocked, origin: 'reminder' },
        { address: allowed, origin: 'reminder' },
        { address: unverified, origin: 'report' },
      ] as const;
      await asTenant(client, ORG_A, async () => {
        const db = drizzle({ client });
        await db.insert(schema.mailAllowlistEntry).values({
          orgId: ORG_A,
          id: uuidv7(clock),
          address: allowed,
          createdAt: SYNTHETIC_NOW,
        });
        for (const [index, { address, origin }] of deliveries.entries()) {
          const recipient = ORG_A_PEOPLE[index];
          if (!recipient) throw new Error('Missing synthetic recipient');
          const notificationId = uuidv7(clock);
          const deliveryId = uuidv7(clock);
          await db.insert(schema.notification).values({
            orgId: ORG_A,
            id: notificationId,
            recipientOrgPersonId: recipient.id,
            category: origin === 'report' ? 'admin_reports' : 'reminders',
            urgency: 'normal',
            origin,
            originId: uuidv7(clock),
            runId: uuidv7(clock),
            payload: { title: 'Synthetic notification', summary: 'Ready' },
            email: {
              origin: { kind: 'org', orgId: ORG_A },
              stream: 'transactional',
              from: { address: 'notify@org-a.example.org' },
              to: [{ address }],
              subject: 'Synthetic notification',
              text: 'The notification is ready.',
            },
            createdAt: SYNTHETIC_NOW,
          });
          await db.insert(schema.notificationDelivery).values({
            orgId: ORG_A,
            id: deliveryId,
            notificationId,
            channel: 'email',
            status: 'queued',
            toAddress: address,
            updatedAt: SYNTHETIC_NOW,
          });
          await queue.query('select graphile_worker.add_job($1, $2::json)', [
            deliverEmailTask.name,
            JSON.stringify({
              orgId: ORG_A,
              actor: { kind: 'person', id: SYNTHETIC_ACTOR },
              requestId: SYNTHETIC_REQUEST_ID,
              payload: { deliveryId },
            }),
          ]);
        }
      });

      const { code, output } = await start(WORKER, env(freshDb), ['--once'])
        .exited;
      expect(code).toBe(0);
      expect(output).not.toContain(blocked);
      expect(output).not.toContain(allowed);
      expect(output).not.toContain(unverified);
      const attempts = records(output).filter((row) => row['deliveryId']);
      expect(attempts).toHaveLength(3);
      expect(attempts).toContainEqual(
        expect.objectContaining({
          level: 'info',
          orgId: ORG_A,
          status: 'captured',
        }),
      );
      expect(attempts).toContainEqual(
        expect.objectContaining({
          level: 'warn',
          orgId: ORG_A,
          errorCode: 'config',
        }),
      );
      expect(attempts).toContainEqual(
        expect.objectContaining({
          level: 'info',
          orgId: ORG_A,
          status: 'failed',
        }),
      );
      const { rows } = await asTenant(client, ORG_A, () =>
        client.query(
          `select d.status, d.error_kind, d.error_code, d.attempts, c.intended_recipients
           from notification_delivery d
           left join captured_mail c on c.org_id = d.org_id and c.id = d.captured_mail_id
           where d.org_id = $1 order by d.to_address`,
          [ORG_A],
        ),
      );
      expect(rows).toEqual([
        {
          status: 'captured',
          error_kind: null,
          error_code: null,
          attempts: 1,
          intended_recipients: [blocked],
        },
        {
          status: 'failed',
          error_kind: 'provider_rejected',
          error_code: 'config',
          attempts: 1,
          intended_recipients: null,
        },
        {
          status: 'failed',
          error_kind: 'gate_error',
          error_code: null,
          attempts: 1,
          intended_recipients: null,
        },
      ]);
    },
  );
});

dbTest(
  'a long-running worker reports a failed acquisition and retries the job after recovery',
  async ({ freshDb }) => {
    const t = await setup(freshDb);
    await t.ping(true);
    // Fail only the UPDATE that claims a job. The queue, role checks and listener stay healthy.
    await t.migrator.query(
      'alter table graphile_worker._private_jobs add constraint synthetic_no_claim check (attempts = 0)',
    );
    const { child, message, exited } = start(FIXTURE, {
      ...env(freshDb),
      TACTUS_WORKER_CONCURRENCY: '1',
    });
    try {
      expect(await message()).toEqual({ message: 'failed to acquire a job' });
      expect(await t.jobs()).toEqual([queued('synthetic.ping')]);
      await t.migrator.query(
        'alter table graphile_worker._private_jobs drop constraint synthetic_no_claim',
      );
      expect(await message()).toBe('started');
      child.kill('SIGTERM');
      expect(await message()).toBe('signalled');
      child.send('release');
      const { code, output } = await exited;
      expect(code).toBe(0);
      expect(output).not.toContain('synthetic_no_claim');
      expect(await t.touched()).toBeGreaterThan(0);
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL');
    }
  },
);

dbTest(
  'one idle connection failure produces one report and one log record',
  async ({ freshDb }) => {
    const t = await setup(freshDb);
    await t.ping(true);
    const app = await freshDb.app();
    const { child, message, exited } = start(FIXTURE, {
      ...env(freshDb),
      DATABASE_URL: freshDb.url('app') + '?application_name=synthetic_idle',
      TACTUS_WORKER_CONCURRENCY: '1',
    });
    try {
      // The worker has released its app posture-check connection and the job is waiting.
      expect(await message()).toBe('started');
      const { rows } = await app.query(
        `select pg_terminate_backend(pid) as terminated from pg_stat_activity
         where datname = current_database() and usename = current_user
           and application_name = $1 and state = 'idle'`,
        ['synthetic_idle'],
      );
      expect(rows).toEqual([{ terminated: true }]);
      const failure = 'a database connection failed';
      expect(await message()).toEqual({ message: failure });
      child.kill('SIGTERM');
      expect(await message()).toBe('signalled');
      child.send('release');
      const { code, output } = await exited;
      expect(code).toBe(0);
      expect(records(output).filter((r) => r['msg'] === failure)).toHaveLength(
        1,
      );
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL');
    }
  },
);

dbTest(
  'a live batch write failure stops the worker and is reported once',
  async ({ freshDb }) => {
    const t = await failingQueue(freshDb, 'result');
    await t.ping(false);
    const { exited } = start(FIXTURE, t.environment);
    const { code, output, messages } = await exited;
    expectNoCanaries([output, messages], [t.marker]);
    expect(code).toBe(1);
    expect(messages).toEqual([{ message: 'failed to record a job result' }]);
  },
);

describe('graceful stop', () => {
  dbTest(
    'a claim that fails after SIGINT is reported once without tracing the database error',
    async ({ freshDb }) => {
      const t = await failingQueue(freshDb, 'claim');
      await t.ping(false);
      await t.migrator.query('select pg_advisory_lock(189)');
      const { child, message, exited } = start(FIXTURE, t.environment);
      try {
        try {
          const blockedClaims = async () => {
            const { rowCount } = await t.migrator.query(`
              select 1 from pg_locks where locktype = 'advisory' and not granted
              and pg_backend_pid() = any(pg_blocking_pids(pid))
            `);
            return rowCount;
          };
          await expect.poll(blockedClaims, { timeout: 20_000 }).toBe(1);
          child.kill('SIGINT');
          expect(await message()).toBe('signalled');
        } finally {
          await t.migrator.query('select pg_advisory_unlock(189)');
        }
        const { code, output, messages } = await exited;
        expectNoCanaries([output, messages], [t.marker]);
        expect(code).toBe(0);
        expect(messages).toEqual([{ message: 'failed to acquire a job' }]);
        expect(records(output)).toContainEqual(
          expect.objectContaining({
            level: 'error',
            msg: 'failed to acquire a job',
          }),
        );
        expect(await t.jobs()).toEqual([queued('synthetic.ping')]);
      } finally {
        if (child.exitCode === null) child.kill('SIGKILL');
      }
    },
  );

  for (const result of ['success', 'failure'] as const) {
    dbTest(
      `one report for a failed queue write after SIGTERM (job ${result})`,
      async ({ freshDb }) => {
        const t = await failingQueue(freshDb, 'result');
        await t.ping(true);
        const { child, message, exited } = start(FIXTURE, {
          ...t.environment,
          ...(result === 'failure' ? { TEST_JOB_FAILURE: t.marker } : {}),
        });
        try {
          expect(await message()).toBe('started');
          child.kill('SIGTERM');
          expect(await message()).toBe('signalled');
          child.send('release');
          const { code, output, messages } = await exited;
          expectNoCanaries([output, messages], [t.marker]);
          expect(code).toBe(0);
          const jobFailure = {
            message: 'job failed',
            jobId: expect.any(String) as unknown,
          };
          const writeFailure = { message: 'failed to record a job result' };
          expect(messages).toEqual(
            result === 'failure' ? [jobFailure, writeFailure] : [writeFailure],
          );
          expect(
            records(output).filter((r) => r['msg'] === writeFailure.message),
          ).toHaveLength(1);
          // The successful command commits both of org A's rows before the queue write.
          expect(await t.touched()).toBe(result === 'success' ? 2 : 0);
          expect(await t.jobs()).toEqual([
            { task: 'synthetic.ping', attempts: 1, locked: true },
          ]);
        } finally {
          if (child.exitCode === null) child.kill('SIGKILL');
        }
      },
    );
  }

  for (const [mode, args] of [
    ['long-running', []],
    ['--once', ['--once']],
  ] as const) {
    dbTest(
      `SIGTERM (${mode}) lets the running job commit, starts no other, and exits 0`,
      async ({ freshDb }) => {
        const t = await setup(freshDb);
        await t.ping(true);
        await t.ping(false);
        const { child, message, exited } = start(
          FIXTURE,
          { ...env(freshDb), TACTUS_WORKER_CONCURRENCY: '1' },
          [...args],
        );
        expect(await message()).toBe('started');
        child.kill('SIGTERM');
        expect(await message()).toBe('signalled');
        expect(await t.touched()).toBe(0);
        child.send('release');

        expect((await exited).code).toBe(0);
        expect(await t.touched()).toBeGreaterThan(0);
        expect(await t.jobs()).toEqual([queued('synthetic.ping')]);
      },
    );
  }
});

dbTest(
  'reports a cron registration failure without exposing the database error',
  async ({ freshDb }) => {
    const t = await failingQueue(freshDb, 'cron');
    const { child, message, exited } = start(FIXTURE, {
      ...t.environment,
      TEST_CRON: '1',
    });
    try {
      const report = await message();
      child.kill('SIGTERM');
      const { code, output, messages } = await exited;
      expectNoCanaries([output, report, messages], [t.marker]);
      expect(report).toEqual({ message: 'failed to schedule cron jobs' });
      expect(code).toBe(0);
      expect(records(output)).toContainEqual(
        expect.objectContaining({ level: 'error', msg: 'graphile-worker' }),
      );
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL');
    }
  },
);

dbTest(
  'long-running, it schedules and runs cron items as tactus_worker',
  async ({ freshDb }) => {
    const t = await setup(freshDb);
    // Known since yesterday, so the worker backfills the runs it missed.
    await t.migrator.query(
      `insert into graphile_worker._private_known_crontabs (identifier, known_since)
       values ('synthetic.tick', now() - interval '1 day')`,
    );
    const { child, message, exited } = start(FIXTURE, {
      ...env(freshDb),
      TEST_CRON: '1',
    });
    expect(await message()).toBe('ticked');
    child.kill('SIGTERM');
    expect((await exited).code).toBe(0);
  },
);

describe('permanently failed jobs', () => {
  const expiredJob = async (freshDb: FreshDb) => {
    const worker = await freshDb.worker();
    await worker.query(`select graphile_worker.add_job('synthetic.failed')`);
    await worker.query(
      `update graphile_worker._private_jobs set attempts = max_attempts,
              run_at = '2020-01-01T00:00:00Z', updated_at = '2020-01-01T00:00:00Z'`,
    );
    return worker;
  };

  const schedule = async (freshDb: FreshDb) => {
    const worker = await freshDb.worker();
    await worker.query(
      `select graphile_worker.add_job('worker.dead_jobs', $1::json)`,
      [
        JSON.stringify({
          _cron: { ts: '2026-11-01T03:15:00Z', backfilled: true },
        }),
      ],
    );
  };

  dbTest(
    'reports just task and ID across batches, deleting only unlocked failures older than 30 days',
    async ({ freshDb }) => {
      const worker = await freshDb.worker();
      const marker = canary('dead-job');
      // The fixture worker's clock is fixed at November 1 at noon UTC.
      const cutoff = '2026-10-02T12:00:00Z';
      const { rows } = await worker.query<{ id: string }>(
        `select (graphile_worker.add_job('synthetic.failed', $1::json,
           queue_name => $2, job_key => $2 || i, flags => array[$2],
           max_attempts => 2)).id
         from generate_series(1, 106) as i`,
        [JSON.stringify({ note: marker }), marker],
      );
      const ids = rows.map(({ id }) => id);
      const [pending, retrying, running, exact, recent, manual] = ids;
      await worker.query(
        `update graphile_worker._private_jobs
         set attempts = case when id = $1 then 0 when id = $2 then 1 else max_attempts end,
             locked_at = case when id = $3 then $7::timestamptz end,
             locked_by = case when id = $3 then $8 end,
             run_at = case when id = $4 then $7::timestamptz
                           when id = $5 then $7::timestamptz + interval '1 microsecond'
                           else $7::timestamptz - interval '1 microsecond' end,
             updated_at = case when id = $6 then $7::timestamptz
                               else $7::timestamptz - interval '1 day' end,
             last_error = $8`,
        [pending, retrying, running, exact, recent, manual, cutoff, marker],
      );
      await schedule(freshDb);
      const { code, output, messages } = await start(FIXTURE, env(freshDb), [
        '--once',
      ]).exited;
      expectNoCanaries([output, messages], [marker]);
      expect(code).toBe(0);
      expect(messages).toEqual([]);
      expect(
        records(output).filter(
          (row) => row['msg'] === 'job permanently failed',
        ),
      ).toEqual(
        ids.slice(3).map((jobId) => ({
          time: '2026-11-01T12:00:00Z',
          level: 'warn',
          msg: 'job permanently failed',
          task: 'synthetic.failed',
          jobId,
        })),
      );
      expect(
        (await worker.query('select id from graphile_worker.jobs order by id'))
          .rows,
      ).toEqual(ids.slice(0, 6).map((id) => ({ id })));
    },
  );

  dbTest(
    'reusing keys leaves expired failures eligible and preserves replacements and recent failures',
    async ({ freshDb }) => {
      const worker = await freshDb.worker();
      const modes = ['replace', 'preserve_run_at', 'unsafe_dedupe'];
      const { rows: original } = await worker.query<{ id: string }>(
        `select (graphile_worker.add_job('synthetic.ping', $1::json,
                 max_attempts => 1, job_key => k)).id
         from unnest($2::text[]) as k`,
        [
          JSON.stringify({
            orgId: ORG_A,
            actor: { kind: 'person', id: SYNTHETIC_ACTOR },
            requestId: SYNTHETIC_REQUEST_ID,
            payload: { wait: false },
          }),
          [...modes, 'recent'],
        ],
      );
      const failure = canary('failed-attempt');
      const failed = await start(
        FIXTURE,
        { ...env(freshDb), TEST_JOB_FAILURE: failure },
        ['--once'],
      ).exited;
      expectNoCanaries([failed.output, failed.messages], [failure]);
      expect(failed.code).toBe(0);
      expect(failed.messages).toHaveLength(4);

      // Simulate the passage of time after the final attempt. The fourth job
      // has an old updated_at too, but its last attempt just failed.
      await worker.query(
        `update graphile_worker._private_jobs
         set updated_at = '2026-09-01T00:00:00Z',
             run_at = case when key = 'recent' then '2026-11-01T12:00:00Z'::timestamptz
                           else '2026-09-02T00:00:00Z'::timestamptz end`,
      );
      // Graphile bumps updated_at even on permanently failed rows.
      for (const mode of [...modes, 'unsafe_dedupe']) {
        await worker.query(
          `select (graphile_worker.add_job('synthetic.replacement',
                   job_key => $1, job_key_mode => $1)).id`,
          [mode],
        );
      }
      await schedule(freshDb);
      const { code, output } = await start(FIXTURE, env(freshDb), ['--once'])
        .exited;
      expectNoCanaries([output], [failure]);
      expect(code).toBe(0);
      expect(
        records(output)
          .filter((row) => row['msg'] === 'job permanently failed')
          .map((row) => row['jobId']),
      ).toEqual(original.map(({ id }) => id));
      const { rows } = await worker.query(
        `select task_identifier as task, key, attempts from graphile_worker.jobs order by id`,
      );
      expect(rows).toEqual([
        { task: 'synthetic.ping', key: 'recent', attempts: 1 },
        { task: 'synthetic.replacement', key: 'replace', attempts: 0 },
        { task: 'synthetic.replacement', key: 'preserve_run_at', attempts: 0 },
      ]);
    },
  );

  dbTest(
    'repeated unsafe_dedupe cannot extend retention after a stale final attempt',
    async ({ freshDb }) => {
      const worker = await freshDb.worker();
      await worker.query(
        `select graphile_worker.add_job('synthetic.failed', max_attempts => 1,
                 job_key => 'interrupted', run_at => now() - interval '1 day')`,
      );
      // The worker died after claiming its only attempt. Let Graphile reset the lock.
      await worker.query(
        `update graphile_worker._private_jobs set attempts = 1,
                locked_at = now() - interval '5 hours', locked_by = 'synthetic.worker'`,
      );
      const client = await freshDb.workerPool().connect();
      try {
        await runTaskListOnce(
          { noHandleSignals: true },
          { 'synthetic.failed': () => Promise.resolve() },
          client,
        ).promise;
      } finally {
        client.release();
      }
      const { rows } = await worker.query(
        `select locked_at, locked_by, last_error, run_at > created_at as advanced
         from graphile_worker.jobs`,
      );
      expect(rows).toEqual([
        { locked_at: null, locked_by: null, last_error: null, advanced: true },
      ]);

      // Age the recovery past the fixture clock's cutoff, then reuse the same key twice.
      await worker.query(
        `update graphile_worker._private_jobs
         set run_at = '2026-09-01T00:00:00Z', updated_at = '2026-09-01T00:00:00Z'`,
      );
      for (let i = 0; i < 2; i++) {
        await worker.query(
          `select graphile_worker.add_job('synthetic.replacement',
                   job_key => 'interrupted', job_key_mode => 'unsafe_dedupe')`,
        );
      }
      await schedule(freshDb);
      const { code, output } = await start(FIXTURE, env(freshDb), ['--once'])
        .exited;
      expect(code).toBe(0);
      expect(records(output)).toContainEqual(
        expect.objectContaining({
          msg: 'job permanently failed',
          task: 'synthetic.failed',
        }),
      );
      expect(
        (await worker.query('select id from graphile_worker.jobs')).rows,
      ).toEqual([]);
    },
  );

  dbTest(
    'a concurrent retry survives cleanup and Graphile retries the maintenance job',
    async ({ freshDb }) => {
      const worker = await expiredJob(freshDb);
      await schedule(freshDb);
      await worker.query('begin');
      let running: ReturnType<typeof start> | undefined;
      try {
        await worker.query(
          `select id from graphile_worker.reschedule_jobs(
            array(select id from graphile_worker.jobs where task_identifier = 'synthetic.failed'),
            attempts => 0)`,
        );
        running = start(FIXTURE, env(freshDb), ['--once']);
        const blocked = async () =>
          (
            await worker.query(
              'select 1 from pg_locks where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))',
            )
          ).rowCount;
        await expect.poll(blocked, { timeout: 20_000 }).toBe(1);
        await worker.query('commit');
        const { code, messages } = await running.exited;
        expect(code).toBe(0);
        expect(messages).toEqual([
          { message: 'job failed', jobId: expect.any(String) as unknown },
        ]);
        expect(
          (
            await worker.query(
              'select task_identifier, attempts from graphile_worker.jobs order by id',
            )
          ).rows,
        ).toEqual([
          { task_identifier: 'synthetic.failed', attempts: 0 },
          { task_identifier: 'worker.dead_jobs', attempts: 1 },
        ]);
      } finally {
        if (running?.child.exitCode === null) running.child.kill('SIGKILL');
        await worker.query('rollback');
      }
    },
  );

  dbTest(
    'the production worker backfills the daily cleanup at 03:15 UTC',
    async ({ freshDb }) => {
      const worker = await expiredJob(freshDb);
      await worker.query(
        `insert into graphile_worker._private_known_crontabs (identifier, known_since)
         values ('worker.dead_jobs', now() - interval '2 days')`,
      );
      const { child, exited } = start(WORKER, env(freshDb));
      try {
        const remaining = async () =>
          (
            await worker.query(
              `select id from graphile_worker.jobs where task_identifier = 'synthetic.failed'`,
            )
          ).rowCount;
        await expect.poll(remaining, { timeout: 20_000 }).toBe(0);
        child.kill('SIGTERM');
        expect((await exited).code).toBe(0);
        expect(
          (
            await worker.query(
              `select (last_execution at time zone 'UTC')::time as scheduled
         from graphile_worker._private_known_crontabs where identifier = 'worker.dead_jobs'`,
            )
          ).rows,
        ).toEqual([{ scheduled: '03:15:00' }]);
      } finally {
        if (child.exitCode === null) child.kill('SIGKILL');
      }
    },
  );
});

describe('startup', () => {
  const refuses = async (
    environment: Record<string, string>,
    msg: string,
    args: string[] = ['--once'],
  ) => {
    const { code, output } = await start(WORKER, environment, args).exited;
    expect(code).toBe(1);
    expect(records(output)).toContainEqual(
      expect.objectContaining({ level: 'fatal', msg }),
    );
    return output;
  };

  dbTest(
    'refuses a queue connection as tactus_app, and commands as tactus_worker',
    async ({ freshDb }) => {
      const message = 'the database role posture check failed';
      for (const role of ['app', 'worker'] as const) {
        const output = await refuses(
          {
            DATABASE_URL_WORKER: freshDb.url(role),
            DATABASE_URL: freshDb.url(role),
          },
          message,
        );
        const other = role === 'app' ? 'tactus_worker' : 'tactus_app';
        expect(output).toContain(
          `connected as tactus_${role}; expected ${other}`,
        );
      }
    },
  );

  const url = 'DATABASE_URL_WORKER must be a postgres:// connection string';
  for (const [name, settings, msg] of [
    ['no queue URL', { DATABASE_URL_WORKER: undefined }, url],
    ['a queue URL that is not one', { DATABASE_URL_WORKER: 'nope' }, url],
    [
      'no app URL',
      { DATABASE_URL: undefined },
      'DATABASE_URL must be a postgres:// connection string',
    ],
    ...['0', '33', 'five', '', '1.5'].map(
      (bad) =>
        [
          `a concurrency of "${bad}"`,
          { TACTUS_WORKER_CONCURRENCY: bad },
          'TACTUS_WORKER_CONCURRENCY must be an integer from 1 to 32',
        ] as const,
    ),
  ] as const) {
    dbTest(`refuses ${name}, naming no value`, async ({ freshDb }) => {
      const environment = Object.fromEntries(
        Object.entries({ ...env(freshDb), ...settings }).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      );
      const output = await refuses(environment, msg);
      expect(output).not.toContain('postgresql://');
    });
  }

  dbTest('refuses an unknown argument', async ({ freshDb }) => {
    await refuses(env(freshDb), 'the only argument is --once', ['--onec']);
  });

  dbTest(
    "fails on a queue schema that isn't up to date, rather than migrating it",
    async ({ freshDb }) => {
      const migrator = await freshDb.migrator();
      await migrator.query(
        `delete from graphile_worker.migrations
         where id = (select max(id) from graphile_worker.migrations)`,
      );
      for (const args of [['--once'], []]) {
        await refuses(env(freshDb), 'the worker failed', args);
      }
    },
  );
});
