import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { chmod, mkdtempDisposable, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FixedClock, timeContext } from '@tactus/clock';
import {
  cancelImportRunCommand,
  createImportSourceCommand,
  defineCron,
  ensureImportProfileCommand,
  runCommand,
  setImportSourceSecretCommand,
  startImportRunCommand,
  taskHandlers,
} from '@tactus/commands';
import { createGuardedClient } from '@tactus/http-guard';
import {
  defaultImportRegistration,
  importSchemaRegistry,
} from '@tactus/import/api';
import { fakeCg, renderChoirGeniusSchedule } from '@tactus/import/testing';
import * as storage from '@tactus/object-store';
import { createMemoryObjectStore } from '@tactus/object-store/testing';
import { createLogger, redactionPolicy } from '@tactus/observability';
import {
  canary,
  captureLogs,
  expectNoCanaries,
} from '@tactus/observability/testing';
import { secretWriterFromEnv } from '@tactus/secrets';
import { generateOrg } from '@tactus/synthetic';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_B,
  PERSON_LINKED,
  seedTaxonomy,
  SYNTHETIC_NOW,
  SYNTHETIC_REQUEST_ID,
} from '@tactus/test-db/fixtures';
import { Pool, type Client } from 'pg';
import { expect, test, vi } from 'vitest';
import { failQueueWrite } from './fixtures/queue-failure.ts';
import type { WorkerOccurrence } from './jobs/activation.ts';
import {
  createLocalWorkerActivation,
  createLocalWorkerController,
  parseSettings,
  runWorker,
} from './run-worker.ts';

// The only transport in this file is the synthetic in-process ChoirGenius site.
vi.mock(import('@tactus/http-guard'), async (original) => ({
  ...(await original()),
  createGuardedClient: vi.fn(),
}));

const urls = {
  DATABASE_URL_WORKER: 'postgres://tactus_worker@localhost/synthetic',
  DATABASE_URL: 'postgres://tactus_app@localhost/synthetic',
};

async function expectStartupFailure(
  env: NodeJS.ProcessEnv,
  msg: string,
  markers: string[],
) {
  const { logs, failures, ...options } = worker();
  using connect = vi.spyOn(Pool.prototype, 'connect');
  const code = await runWorker({ ...options, env });
  expect(connect).not.toHaveBeenCalled();
  expect(options.signals.eventNames()).toEqual([]);
  expect(code).toBe(1);
  expect(logs.records()).toEqual([
    { level: 'fatal', msg, time: SYNTHETIC_NOW.toString() },
  ]);
  expect(failures).toEqual([msg]);
  expectNoCanaries([logs.text(), failures], markers);
}

test('the worker rejects invalid Monday org IDs before opening connections and never reports their values', async () => {
  const marker = canary('invalid-org');
  await expectStartupFailure(
    { ...urls, TACTUS_MONDAY_IMPORT_ORGS: ORG_A + ',' + marker },
    'TACTUS_MONDAY_IMPORT_ORGS contains an invalid entry',
    [marker, ORG_A],
  );
});

test('the worker starts with Monday disabled unless the org is explicitly listed', () => {
  for (const env of [
    urls,
    { ...urls, TACTUS_MONDAY_IMPORT_ORGS: '  ' },
    { ...urls, TACTUS_MONDAY_IMPORT_ORGS: ORG_A },
  ]) {
    const settings = parseSettings({ env, args: [] });
    if ('problem' in settings)
      throw new Error('Expected valid worker settings');
    expect(settings.importMode).toBe('off');
    const enabled =
      'TACTUS_MONDAY_IMPORT_ORGS' in env &&
      env.TACTUS_MONDAY_IMPORT_ORGS === ORG_A;
    expect(settings.importFlags.connectorEnabled(ORG_A, 'monday')).toBe(
      enabled,
    );
    expect(settings.importFlags.connectorEnabled(ORG_B, 'monday')).toBe(false);
  }
});

function localSettings(dir: string) {
  return {
    TACTUS_ENV: 'local',
    TACTUS_IMPORT_WORKER: 'local',
    TACTUS_WORKER_CONCURRENCY: '1',
    TACTUS_SECRET_STORE: 'file',
    TACTUS_SECRETS_DIR: dir,
    TACTUS_SECRETS_KEY: randomBytes(32).toString('base64url'),
    TACTUS_S3_ENDPOINT: 'http://127.0.0.1:3900',
    TACTUS_S3_REGION: 'garage',
    TACTUS_S3_BUCKET_IMPORTS: 'tactus-imports',
    TACTUS_S3_ACCESS_KEY_ID: 'GK' + randomBytes(12).toString('hex'),
    TACTUS_S3_SECRET_ACCESS_KEY: randomBytes(32).toString('hex'),
  };
}

function worker() {
  const logs = captureLogs();
  const clock = new FixedClock(SYNTHETIC_NOW);
  const failures: string[] = [];
  return {
    logs,
    failures,
    clock,
    log: createLogger({
      clock,
      policy: redactionPolicy([]),
      destination: logs.destination,
    }),
    args: ['--once'],
    reportFailure: (message: string) => {
      failures.push(message);
    },
    signals: new EventEmitter(),
    taskHandlers,
    cronHandlers: [],
  };
}

function localEnv(dir: string, db: FreshDb) {
  const localUrl = (role: 'app' | 'worker') => {
    const url = new URL(db.url(role));
    url.hostname = '127.0.0.1';
    return url.href;
  };
  return {
    ...localSettings(dir),
    DATABASE_URL: localUrl('app'),
    DATABASE_URL_WORKER: localUrl('worker'),
  };
}

dbTest(
  'SIGTERM during local import setup stops startup before connecting to Postgres',
  async ({ freshDb }) => {
    await using dir = await mkdtempDisposable(join(tmpdir(), 'tactus-import-'));
    const env = localEnv(dir.path, freshDb);
    const { logs, failures, ...options } = worker();
    using connect = vi.spyOn(Pool.prototype, 'connect');
    const running = runWorker({ ...options, env });
    options.signals.emit('SIGTERM');
    expect(await running).toBe(0);
    expect(connect).not.toHaveBeenCalled();
    expect(options.signals.eventNames()).toEqual([]);
    expect(logs.records()).toEqual([
      { level: 'info', msg: 'shutting down', time: SYNTHETIC_NOW.toString() },
    ]);
    expect(failures).toEqual([]);
  },
);

test('on-demand imports require explicit local mode and an isolated local environment', () => {
  const options = worker();
  for (const env of [
    { ...urls, TACTUS_ENV: 'local' },
    { ...urls, TACTUS_ENV: 'staging', TACTUS_IMPORT_WORKER: 'local' },
    { ...urls, TACTUS_ENV: 'production', TACTUS_IMPORT_WORKER: 'local' },
  ]) {
    expect(() => createLocalWorkerActivation({ ...options, env })).toThrow(
      'local worker activation requires local imports',
    );
  }
});

test('unsafe local mode fails before opening either pool and omits input values', async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), 'tactus-import-'));
  const link = join(dir.path, 'link');
  await symlink(dir.path, link);
  const marker = canary('invalid-setting');
  const target = ':' + marker + '@127.0.0.1:5432/synthetic';
  const env = {
    ...localSettings(dir.path),
    DATABASE_URL: 'postgres://tactus_app' + target,
    DATABASE_URL_WORKER: 'postgres://tactus_worker' + target,
  };
  const rejected = (
    changes: NodeJS.ProcessEnv,
    expected = 'invalid local import worker configuration',
  ) =>
    expectStartupFailure({ ...env, ...changes }, expected, [
      marker,
      dir.path,
      env.TACTUS_S3_SECRET_ACCESS_KEY,
      env.TACTUS_SECRETS_KEY,
    ]);

  await rejected(
    { TACTUS_IMPORT_WORKER: marker },
    'TACTUS_IMPORT_WORKER must be off or local',
  );
  for (const TACTUS_ENV of [undefined, '', 'preview', 'staging', 'production'])
    await rejected({ TACTUS_ENV });
  for (const TACTUS_S3_ENDPOINT of [
    undefined,
    'https://storage.example.test',
    'http://localhost:3900',
    'http://127.0.0.1:3900@storage.example.test',
    'http://127.0.0.1:3900/path',
    'http://127.0.0.1:3900?query=' + marker,
    'http://127.0.0.1:65536',
    'http://127.0.0.1:0',
  ])
    await rejected({ TACTUS_S3_ENDPOINT });
  for (const changes of [
    { NODE_ENV: 'production' },
    { K_SERVICE: 'synthetic' },
    { CLOUD_RUN_JOB: 'synthetic' },
    { PGHOST: 'database.example.test' },
    { AWS_ENDPOINT_URL_S3: 'https://storage.example.test' },
    { DATABASE_URL: env.DATABASE_URL.replace('127.0.0.1', 'db.example.test') },
    { DATABASE_URL_WORKER: env.DATABASE_URL_WORKER + '?host=db.example.test' },
    { DATABASE_URL_WORKER: env.DATABASE_URL_WORKER + '_other' },
    {
      DATABASE_URL_WORKER: env.DATABASE_URL_WORKER.replace(':5432/', ':5433/'),
    },
    { DATABASE_URL_WORKER: env.DATABASE_URL },
    { TACTUS_SECRET_STORE: 'gcp' },
    { TACTUS_SECRETS_KEY: marker },
    { TACTUS_SECRETS_DIR: link },
    { TACTUS_SECRETS_DIR: join(dir.path, marker) },
    { TACTUS_S3_ACCESS_KEY_ID: undefined },
    { TACTUS_S3_SECRET_ACCESS_KEY: marker },
    { TACTUS_S3_REGION: 'auto' },
    { TACTUS_S3_BUCKET_IMPORTS: undefined },
    { TACTUS_S3_BUCKET_IMPORTS: 'tactus-media' },
    { TACTUS_S3_IMPORTS_BUCKET: 'arn:aws:s3:us-east-1:123:accesspoint/test' },
  ])
    await rejected(changes);
  await chmod(dir.path, 0o755);
  await rejected({});
  expect(createGuardedClient).not.toHaveBeenCalled();
});

dbTest(
  'only local mode drains import jobs through a private reader, guarded transport and the single app connection',
  async ({ freshDb }) => {
    await using dir = await mkdtempDisposable(join(tmpdir(), 'tactus-import-'));
    const env = {
      ...localEnv(dir.path, freshDb),
      TACTUS_MONDAY_IMPORT_ORGS: ORG_A,
    };
    const { logs, failures, ...options } = worker();
    const db = await freshDb.migrator();
    await seedTaxonomy(db);
    const pool = freshDb.appPool();
    const admin = {
      ...timeContext(options.clock, null),
      orgId: ORG_A,
      requestId: SYNTHETIC_REQUEST_ID,
      actor: { kind: 'person', id: PERSON_LINKED },
      source: 'admin',
      imports: importSchemaRegistry(defaultImportRegistration()),
    } as const;
    const credentials = {
      username: canary('user'),
      password: canary('password'),
    };
    const schedule = renderChoirGeniusSchedule(
      generateOrg({ seed: 'cg-only', shape: 'tiny' }),
    );
    const cg = fakeCg({ ...credentials, schedule });
    vi.mocked(createGuardedClient).mockReturnValue(cg.ctx.http);
    const objects = createMemoryObjectStore();
    using store = vi
      .spyOn(storage, 'objectStoreFromEnv')
      .mockReturnValue(objects);
    await runCommand(pool, admin, ensureImportProfileCommand, {
      preset: 'generic',
    });
    const { sourceId } = await runCommand(
      pool,
      admin,
      createImportSourceCommand,
      {
        connector: 'choirgenius',
        label: 'Synthetic',
        config: cg.ctx.config,
      },
    );
    const secretRef = await secretWriterFromEnv(env).put({
      orgId: ORG_A,
      name: 'import-' + sourceId,
      value: JSON.stringify(credentials),
    });
    await runCommand(pool, admin, setImportSourceSecretCommand, {
      sourceId,
      secretRef,
    });
    const { runId } = await runCommand(pool, admin, startImportRunCommand, {
      mode: 'initial',
      autoCommit: false,
    });
    const queued = async () =>
      (
        await db.query<{ task_identifier: string; attempts: number }>(
          "select task_identifier, attempts from graphile_worker.jobs where task_identifier like 'import.%' order by id",
        )
      ).rows;
    const activate = createLocalWorkerActivation({ ...options, env });
    const once = async (mode?: string) => {
      await db.query(
        "update graphile_worker._private_jobs set run_at=now()-interval '1 second'",
      );
      if (mode === 'local') {
        const pending = await queued();
        const activation = await activate(
          pending.map(({ task_identifier: task, attempts }) => ({
            task,
            attempts,
            maxAttempts: 3,
            locked: false,
            cancelled: false,
            orgId: ORG_A,
            runAt: options.clock.now(),
            wakeBy: options.clock.now().add({ minutes: 1 }),
            urgency: 'normal',
          })),
        );
        expect(activation.batch).toHaveLength(pending.length);
      } else {
        const result = await runWorker({
          ...options,
          env: { ...env, TACTUS_IMPORT_WORKER: mode },
        });
        expect(result).toBe(0);
      }
      expect(failures).toEqual([]);
    };
    await once();
    await once('off');
    expect(store).not.toHaveBeenCalled();
    expect(createGuardedClient).not.toHaveBeenCalled();
    expect(await queued()).toEqual([
      { task_identifier: 'import.check_source', attempts: 0 },
      { task_identifier: 'import.fetch', attempts: 0 },
    ]);
    await once('local');
    if ((await queued()).length) await once('local');
    expect(await queued()).toEqual([]);
    expect(store.mock.calls[0]?.[1]).toBe('imports');
    expect(createGuardedClient).toHaveBeenCalledTimes(2);
    expect(cg.loginAttempts).toBe(2);
    await asTenant(db, ORG_A, async () => {
      const result = await db.query(
        `select s.connection_status, r.status from import_source s
          join import_run r on r.org_id=s.org_id and r.profile_id=s.profile_id
          where s.org_id=$1 and s.id=$2 and r.id=$3`,
        [ORG_A, sourceId, runId],
      );
      expect(result.rows).toEqual([
        { connection_status: 'ok', status: 'awaiting_review' },
      ]);
    });
    expect(objects.keys().length).toBeGreaterThan(0);
    await runCommand(pool, admin, cancelImportRunCommand, { runId });
    await once('local');
    expect(await queued()).toEqual([]);
    expect(objects.keys()).toEqual([]);
    expectNoCanaries(logs.text(), [
      ...Object.values(credentials),
      secretRef,
      env.TACTUS_SECRETS_KEY,
      env.TACTUS_S3_SECRET_ACCESS_KEY,
    ]);
  },
);

async function enqueueCron(client: Client, task: string, key?: string) {
  const firesAt = SYNTHETIC_NOW;
  await client.query(
    'select graphile_worker.add_job($1, $2::json, run_at => $3, job_key => $4)',
    [
      task,
      JSON.stringify({ _cron: { ts: firesAt.toString(), backfilled: false } }),
      firesAt.toString(),
      key ?? null,
    ],
  );
  return {
    task,
    orgId: null,
    firesAt,
    runAt: firesAt,
    wakeBy: firesAt,
    urgency: 'urgent',
    attempts: 0,
    maxAttempts: 25,
    locked: false,
    cancelled: false,
  } satisfies WorkerOccurrence;
}

dbTest(
  'local activation checks each built-in cron before an interactive wake and drains it alone',
  async ({ freshDb }) => {
    await using dir = await mkdtempDisposable(join(tmpdir(), 'tactus-import-'));
    const env = localEnv(dir.path, freshDb);
    const options = worker();
    const queue = await freshDb.worker();
    const db = await freshDb.migrator();
    const activate = createLocalWorkerActivation({ ...options, env });
    const withBootstrap = createLocalWorkerActivation({
      ...options,
      env: { ...env, TACTUS_BOOTSTRAP_EMAILS: 'bootstrap@example.test' },
    });
    for (const task of ['worker.dead_jobs', 'auth.bootstrap_people']) {
      const cron = await enqueueCron(queue, task);
      const run = task === 'worker.dead_jobs' ? activate : withBootstrap;
      if (task === 'auth.bootstrap_people')
        expect((await activate([cron])).batch).toEqual([]);
      const { firesAt, ...job } = cron;
      await expect(
        run([
          { ...job, task: 'import.fetch', orgId: ORG_A },
          { ...cron, firesAt: firesAt.add({ seconds: 1 }) },
        ]),
      ).rejects.toThrow(/^invalid worker occurrence$/);
      expect(
        (await db.query('select task_identifier from graphile_worker.jobs'))
          .rows,
      ).toEqual([{ task_identifier: task }]);
      expect(await run([cron])).toMatchObject({ action: 'start', batch: [0] });
      expect(
        (await db.query('select task_identifier from graphile_worker.jobs'))
          .rows,
      ).toEqual([]);
    }
    expect((await db.query('select login_email from person')).rows).toEqual([
      { login_email: 'bootstrap@example.test' },
    ]);
    expect(options.failures).toEqual([]);
  },
);

for (const write of ['claim', 'result'] as const) {
  dbTest(
    'a failed queue ' + write + ' leaves the local drain unacknowledged',
    async ({ freshDb }) => {
      await using dir = await mkdtempDisposable(
        join(tmpdir(), 'tactus-import-'),
      );
      const db = await freshDb.migrator();
      const marker = canary('queue-write');
      const cron = await enqueueCron(
        await freshDb.worker(),
        'worker.dead_jobs',
        marker,
      );
      await failQueueWrite(db, write);
      const { reportFailure, failures, logs, ...options } = worker();
      const activate = createLocalWorkerActivation({
        ...options,
        env: localEnv(dir.path, freshDb),
        ...(write === 'result' && { reportFailure }),
      });
      await expect(activate([cron])).rejects.toThrow(/^worker drain failed$/);
      const message =
        write === 'claim'
          ? 'failed to acquire a job'
          : 'failed to record a job result';
      expect(failures).toEqual(write === 'claim' ? [] : [message]);
      expect(logs.records()).toContainEqual(
        expect.objectContaining({ level: 'error', msg: message }),
      );
      expectNoCanaries([logs.text(), failures], [marker]);
      expect(
        (await db.query('select attempts from graphile_worker.jobs')).rows,
      ).toEqual([{ attempts: write === 'claim' ? 0 : 1 }]);
      if (write === 'claim') {
        await db.query(
          'drop trigger synthetic_failure on graphile_worker._private_jobs',
        );
        expect(await activate([cron])).toMatchObject({
          action: 'start',
          batch: [0],
        });
        expect(
          (await db.query('select attempts from graphile_worker.jobs')).rows,
        ).toEqual([]);
      }
    },
  );
}

dbTest(
  'the local controller rereads the queue after a missed claim retry and drains the remaining cron once',
  async ({ freshDb }) => {
    await using dir = await mkdtempDisposable(join(tmpdir(), 'tactus-import-'));
    const db = await freshDb.migrator();
    const marker = canary('worker-claim');
    const cron = await enqueueCron(
      await freshDb.worker(),
      'worker.dead_jobs',
      marker,
    );
    await failQueueWrite(db, 'claim');
    const options = worker();
    let now = options.clock.now();
    const snapshot = vi.fn(async () => {
      const { rows } = await db.query<{ attempts: number; locked: boolean }>(
        'select attempts, locked_at is not null as locked from graphile_worker.jobs where task_identifier = $1',
        [cron.task],
      );
      return rows.map((row) => ({ ...cron, ...row }));
    });
    const cancel = vi.fn();
    const controller = createLocalWorkerController(
      {
        ...options,
        clock: { now: () => now },
        env: localEnv(dir.path, freshDb),
      },
      { snapshot, schedule: () => cancel, retryDelaysMs: [1000], maxPasses: 3 },
    );
    await controller.notify();
    expect(options.failures).toEqual(['failed to acquire a job']);
    expect(controller.status().checkAt?.equals(now.add({ seconds: 1 }))).toBe(
      true,
    );
    expect(snapshot).toHaveBeenCalledOnce();
    await db.query(
      'drop trigger synthetic_failure on graphile_worker._private_jobs',
    );
    now = now.add({ seconds: 2 });
    await controller.check();
    expect(cancel).toHaveBeenCalledOnce();
    expect(snapshot).toHaveBeenCalledTimes(3);
    expect(controller.status()).toMatchObject({ retries: 0, scheduled: true });
    expect(
      (await db.query('select attempts from graphile_worker.jobs')).rows,
    ).toEqual([]);
    await controller.stop();
    expect(cancel).toHaveBeenCalledTimes(2);
    expectNoCanaries(
      [controller.status(), options.failures, options.logs.text()],
      [marker],
    );
  },
);

dbTest(
  'a handler failure with a recorded retry completes the local drain',
  async ({ freshDb }) => {
    await using dir = await mkdtempDisposable(join(tmpdir(), 'tactus-import-'));
    const options = worker();
    const marker = canary('job-failure');
    const handler = defineCron({
      name: 'synthetic.retry',
      pattern: '* * * * *',
      handler: () => Promise.reject(new Error(marker)),
    });
    const cron = await enqueueCron(await freshDb.worker(), handler.name);
    const activate = createLocalWorkerActivation({
      ...options,
      env: localEnv(dir.path, freshDb),
      cronHandlers: [handler],
    });
    expect(await activate([cron])).toMatchObject({
      action: 'start',
      batch: [0],
    });
    expect(options.failures).toEqual(['job failed']);
    const db = await freshDb.migrator();
    const { rows } = await db.query(
      'select attempts, last_error, run_at > $1 as delayed, locked_at is null as released from graphile_worker.jobs',
      [cron.runAt.toString()],
    );
    expectNoCanaries([options.logs.text(), options.failures, rows], [marker]);
    expect(rows).toEqual([
      { attempts: 1, last_error: 'job failed', delayed: true, released: true },
    ]);
  },
);
