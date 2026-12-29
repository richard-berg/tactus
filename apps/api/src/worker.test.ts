// The worker process (#156): the real entrypoint and, for signals and synthetic tasks, a fixture
// that calls the same runWorker(). Each runs as its own process against a fresh database.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  createSyntheticTables,
  ORG_A,
  seedSyntheticRows,
  SYNTHETIC_ACTOR,
  SYNTHETIC_REQUEST_ID,
} from '@tactus/test-db/fixtures';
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
    'with the product registry, which is empty, exits 0',
    async ({ freshDb }) => {
      const { code, output } = await start(WORKER, env(freshDb), ['--once'])
        .exited;
      expect(code).toBe(0);
      expect(records(output).filter((r) => r['level'] === 'error')).toEqual([]);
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
