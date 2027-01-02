import { EventEmitter } from 'node:events';
import { Temporal, timeContext } from '@tactus/clock';
import {
  cancelImportRunCommand,
  createImportSourceCommand,
  cronHandlers,
  ensureImportProfileCommand,
  runCommand,
  setImportSourceSecretCommand,
  startImportRunCommand,
  taskHandlers,
} from '@tactus/commands';
import { createJobRunner } from '@tactus/commands/jobs';
import {
  createImportRegistry,
  importFlagsFromEnv,
  ImportError,
} from '@tactus/import';
import { createImportWorker } from '@tactus/import/jobs';
import {
  fakeJobConnector,
  fakeJobStage,
  fakeWriter,
} from '@tactus/import/testing';
import { createMemoryObjectStore } from '@tactus/object-store/testing';
import { createLogger, redactionPolicy } from '@tactus/observability';
import {
  canary,
  captureLogs,
  expectNoCanaries,
} from '@tactus/observability/testing';
import { createMemorySecrets } from '@tactus/secrets/testing';
import { dbTest } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_B,
  PERSON_LINKED,
  seedTaxonomy,
  SYNTHETIC_REQUEST_ID,
} from '@tactus/test-db/fixtures';
import { runOnce, type WorkerEvents } from 'graphile-worker';
import { afterEach, expect, vi } from 'vitest';
import { createWorkerActivation, type WorkerOccurrence } from './activation.ts';

afterEach(() => {
  vi.useRealTimers();
});

dbTest(
  'a local wake drains a scheduled tick and interactive import, then honors the queue retry and cancellation',
  async ({ freshDb }) => {
    const db = await freshDb.migrator();
    await seedTaxonomy(db);
    const pool = freshDb.appPool();
    const pgPool = freshDb.workerPool();
    const worker = await freshDb.worker();
    // Graphile 0.18 claims by injected Node time but advances a failed job from
    // greatest(database now, run_at). Place the fixture ahead of database now.
    const fire = Temporal.Instant.from('2099-01-01T12:00:00Z');
    let now = fire;
    const clock = { now: () => now };
    vi.useFakeTimers({ toFake: ['Date'], now: now.epochMilliseconds });
    const logs = captureLogs();
    const log = createLogger({
      clock,
      policy: redactionPolicy([]),
      destination: logs.destination,
    });
    pgPool.on('error', () => {
      log.error('worker pool failed');
    });
    pgPool.on('connect', (client) =>
      client.on('error', () => {
        log.error('worker connection failed');
      }),
    );
    const password = canary('synthetic-import');
    const objects = createMemoryObjectStore();
    const secrets = createMemorySecrets();
    const registration = {
      connectors: [
        fakeJobConnector({
          password,
          data: { people: [], things: [] },
          attempt(n) {
            return n === 1
              ? Promise.reject(new ImportError('timeout', { retryable: true }))
              : Promise.resolve();
          },
        }),
      ],
      stages: [fakeJobStage],
      flags: importFlagsFromEnv({}),
    };
    const handlers = createImportWorker({
      ...registration,
      pool,
      clock,
      logger: log,
      secrets: secrets.reader,
      objects,
      writers: [fakeWriter],
      http: () => ({
        fetch: () => Promise.reject(new Error('Unexpected network call')),
      }),
    });
    const registry = {
      taskHandlers: [...taskHandlers, ...handlers],
      cronHandlers,
    };
    const runner = createJobRunner({ ...registry, pool, clock, log });
    const events: WorkerEvents = new EventEmitter();
    const started: string[] = [];
    events.on('job:start', ({ job }) => {
      started.push(job.task_identifier);
    });
    const reconcile = createWorkerActivation({
      ...registry,
      clock,
      async drain() {
        vi.setSystemTime(clock.now().epochMilliseconds);
        await runOnce({
          ...runner.options,
          events,
          pgPool,
          useNodeTime: true,
          concurrency: 1,
          noHandleSignals: true,
        });
      },
    });
    // A scheduled occurrence already committed to the queue. --once never
    // synthesizes cron jobs. Its normal handler fans out through commands.
    await worker.query(
      "select graphile_worker.add_job('notify.tick', $1::json, run_at => $2)",
      [
        JSON.stringify({ _cron: { ts: fire.toString(), backfilled: false } }),
        fire.toString(),
      ],
    );
    // Only the fixture reads queue metadata. No payloads reach the driver.
    async function snapshot(): Promise<WorkerOccurrence[]> {
      const { rows } = await db.query<{
        task: string;
        run_at: string;
        attempts: number;
        max_attempts: number;
        locked: boolean;
      }>(
        `select task_identifier as task, run_at::text, attempts, max_attempts,
         locked_at is not null or locked_by is not null as locked
       from graphile_worker.jobs where task_identifier='notify.tick' or task_identifier like 'import.%' order by id`,
      );
      return rows.map(({ task, run_at, attempts, max_attempts, locked }) => {
        const runAt = Temporal.Instant.from(run_at);
        return {
          task,
          runAt,
          attempts,
          maxAttempts: max_attempts,
          locked,
          cancelled: false,
          ...(task === 'notify.tick'
            ? { firesAt: fire, orgId: null }
            : { orgId: ORG_A }),
          urgency: 'normal',
          wakeBy: runAt.add({ seconds: 30 }),
        };
      });
    }
    const pending = await snapshot();
    expect(
      (await reconcile(pending)).checkAt?.equals(fire.add({ seconds: 15 })),
    ).toBe(true);
    expect(started).toEqual([]);
    now = fire.add({ seconds: 3 });
    const admin = {
      ...timeContext(clock, null),
      requestId: SYNTHETIC_REQUEST_ID,
      orgId: ORG_A,
      actor: { kind: 'person', id: PERSON_LINKED },
      source: 'admin',
      imports: createImportRegistry(registration),
    } as const;
    await runCommand(pool, admin, ensureImportProfileCommand, {
      preset: 'generic',
    });
    const { sourceId } = await runCommand(
      pool,
      admin,
      createImportSourceCommand,
      { connector: 'choirgenius', label: 'Synthetic', config: { pageSize: 1 } },
    );
    const secretRef = await secrets.writer.put({
      orgId: ORG_A,
      name: 'import-' + sourceId,
      value: JSON.stringify({ password }),
    });
    await runCommand(pool, admin, setImportSourceSecretCommand, {
      sourceId,
      secretRef,
    });
    const { runId } = await runCommand(pool, admin, startImportRunCommand, {
      mode: 'initial',
      autoCommit: false,
    });
    const first = await reconcile(await snapshot());
    expect(first.action).toBe('start');
    expect(first.batch).toEqual([1, 0, 2]);
    expect(started).toContain('notify.tick');
    expect(started).toContain('notify.org_tick');
    expect(started).toContain('import.check_source');
    expect(started.filter((task) => task === 'import.fetch')).toHaveLength(1);
    const retry = await snapshot();
    expect(retry).toMatchObject([{ task: 'import.fetch', attempts: 1 }]);
    const alarm = (await reconcile(retry)).checkAt;
    if (!alarm) throw new Error('expected retry alarm');
    expect(retry[0]?.runAt.equals(alarm)).toBe(true);
    expect(Temporal.Instant.compare(alarm, now)).toBeGreaterThan(0);
    now = alarm.subtract({ nanoseconds: 1 });
    expect((await reconcile(retry)).batch).toEqual([]);
    expect(started.filter((task) => task === 'import.fetch')).toHaveLength(1);
    // Lose the alarm and reconcile after the backoff. No queue edits or sleeps.
    now = alarm
      .add({ seconds: 2 })
      .round({ smallestUnit: 'millisecond', roundingMode: 'ceil' });
    await reconcile(await snapshot());
    expect(started.filter((task) => task === 'import.fetch')).toHaveLength(2);
    // Graphile may release the named queue after the final lookup of a drain.
    // Reconcile its newly committed work without waiting for idle grace.
    await reconcile(await snapshot());
    expect(await snapshot()).toEqual([]);
    expect(started).toContain('import.map');
    await asTenant(db, ORG_A, async () => {
      const result = await db.query(
        'select status from import_run where org_id=$1 and id=$2',
        [ORG_A, runId],
      );
      expect(result.rows).toEqual([{ status: 'awaiting_review' }]);
    });
    expect(objects.keys().length).toBeGreaterThan(0);
    const foreign = 'orgs/' + ORG_B + '/imports/' + runId + '/synthetic';
    await objects.put(foreign, Uint8Array.of(1));
    await runCommand(pool, admin, cancelImportRunCommand, { runId });
    await reconcile(await snapshot());
    expect(started).toContain('import.cleanup');
    expect(objects.keys()).toEqual([foreign]);
    expect(await snapshot()).toEqual([]);
    expect(started).not.toContain('notify.deliver_email');
    expectNoCanaries(logs.text(), [password, secretRef]);
  },
);
