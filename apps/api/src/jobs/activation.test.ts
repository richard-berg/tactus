import { FixedClock, Temporal } from '@tactus/clock';
import { taskHandlers, cronHandlers } from '@tactus/commands';
import { check, fetchTask, map, commit, cleanup } from '@tactus/import/api';
import { ORG_A, ORG_B, SYNTHETIC_NOW } from '@tactus/test-db/fixtures';
import { expect, test, vi } from 'vitest';
import { createWorkerActivation, type WorkerOccurrence } from './activation.ts';

const start = SYNTHETIC_NOW.round({ smallestUnit: 'minute' });
const at = (seconds: number) => start.add({ seconds });
const registry = {
  taskHandlers: [
    ...taskHandlers,
    ...[check, fetchTask, map, commit, cleanup].map((task) => ({ task })),
  ],
  cronHandlers,
};

function work(
  seconds: number,
  patch: Partial<WorkerOccurrence> = {},
): WorkerOccurrence {
  return {
    task: 'audience.refresh_org',
    orgId: ORG_A,
    urgency: 'normal',
    runAt: at(seconds),
    wakeBy: at(seconds + 600),
    attempts: 0,
    maxAttempts: 3,
    locked: false,
    cancelled: false,
    ...patch,
  };
}

test('registered wizard jobs preempt deferred work and replace the sleeping alarm', async () => {
  for (const task of [check, fetchTask, map, commit]) {
    let now = at(0);
    const drain = vi.fn(() => Promise.resolve());
    const reconcile = createWorkerActivation({
      ...registry,
      clock: { now: () => now },
      drain,
    });
    const deferred = work(0, { urgency: 'low' });
    expect((await reconcile([deferred])).checkAt?.equals(at(60))).toBe(true);
    const pending = [
      deferred,
      work(4, { orgId: ORG_B, task: task.name, urgency: 'low' }),
    ];
    expect((await reconcile(pending)).checkAt?.equals(at(4))).toBe(true);
    expect(drain).not.toHaveBeenCalled();
    now = at(4);
    expect((await reconcile(pending)).action).toBe('start');
    expect(drain).toHaveBeenCalledExactlyOnceWith([1, 0]);
    now = at(9);
    expect((await reconcile([])).checkAt?.equals(at(14))).toBe(true);
    now = at(14);
    expect((await reconcile([])).action).toBe('stop');
  }
});

test('recovery uses fresh registrations and retry timing without reviving cancelled or claimed work', async () => {
  let now = at(0);
  const drain = vi.fn(() => Promise.resolve());
  const reconcile = createWorkerActivation({
    clock: { now: () => now },
    taskHandlers,
    cronHandlers,
    drain,
  });
  const ineligible = [
    work(0, { task: fetchTask.name }), // local imports disabled
    work(0, { locked: true }),
    work(0, { attempts: 3 }),
    work(0, { cancelled: true }),
  ];
  expect((await reconcile(ineligible)).checkAt).toBeNull();
  const cron = work(60, {
    task: 'notify.tick',
    orgId: null,
    firesAt: at(60),
    urgency: 'urgent',
  });
  expect((await reconcile([cron])).checkAt?.equals(at(60))).toBe(true);
  now = at(65);
  const retry = { ...cron, runAt: at(90), attempts: 1 };
  expect((await reconcile([retry])).checkAt?.equals(at(90))).toBe(true);
  expect(drain).not.toHaveBeenCalled();
  now = at(120);
  await reconcile([...ineligible, retry, work(120, { urgency: 'urgent' })]);
  expect(drain).toHaveBeenCalledExactlyOnceWith([4, 5]);
});

test('invalid projection, overlapping drains and an uncertain result cannot start a second drain', async () => {
  const deferred = Promise.withResolvers<undefined>();
  const drain = vi.fn(() => deferred.promise);
  const reconcile = createWorkerActivation({
    ...registry,
    clock: new FixedClock(start),
    drain,
  });
  for (const patch of [
    { orgId: null },
    { task: 'notify.tick' },
    { task: 'notify.tick', orgId: null, firesAt: at(60) },
    { firesAt: start },
    { attempts: -1 },
    { maxAttempts: 0 },
  ]) {
    await expect(reconcile([work(0, patch)])).rejects.toThrow(
      'invalid worker occurrence',
    );
  }
  const jobs = [work(0, { task: fetchTask.name })];
  const pending = reconcile(jobs);
  await expect(reconcile(jobs)).rejects.toThrow(
    'worker drain already in progress',
  );
  deferred.reject(new Error('synthetic-private-detail'));
  await expect(pending).rejects.toThrow(/^worker drain failed$/);
  expect(drain).toHaveBeenCalledTimes(1);
  drain.mockResolvedValueOnce(undefined);
  expect((await reconcile(jobs)).action).toBe('start');
});

// Compare admission on the same registered workload with supplied synthetic rates.
// The simulated queue owns claims. Only the admitted indices leave this snapshot.
async function measure(
  batch: boolean,
  rates: { workerSecond: number; databaseWake: number },
) {
  let jobs = [
    work(0),
    work(12, { urgency: 'low', orgId: ORG_B }),
    work(40, { task: fetchTask.name }),
    work(46),
    work(120, { urgency: 'low' }),
    work(170, { task: cleanup.name, urgency: 'low', orgId: ORG_B }),
    work(900, { task: 'notify.tick', orgId: null, firesAt: at(900) }),
    work(902, { task: check.name, orgId: ORG_B }),
  ].map((job) => (batch ? job : { ...job, toleranceMs: 0 }));
  let now = at(0);
  let suspendedAt = now;
  let databaseWakes = 0;
  let idleSince: Temporal.Instant | undefined;
  let idleSeconds = 0;
  const jobsPerWake: number[] = [];
  const delaySeconds: number[] = [];
  const reconcile = createWorkerActivation({
    ...registry,
    clock: { now: () => now },
    drain(indices) {
      const admitted = new Set(indices);
      jobs = jobs.filter((job, index) => {
        if (!admitted.has(index)) return true;
        const latency = job.runAt.until(now).total('seconds');
        expect(latency).toBeGreaterThanOrEqual(0);
        expect(Temporal.Instant.compare(now, job.wakeBy)).toBeLessThanOrEqual(
          0,
        );
        delaySeconds.push(latency);
        return false;
      });
      now = now.add({ seconds: indices.length });
      return Promise.resolve();
    },
  });
  for (let step = 0; step < 60; step++) {
    const before = now;
    const result = await reconcile(jobs);
    if (result.action === 'start') {
      jobsPerWake.push(0);
      if (Temporal.Instant.compare(before, suspendedAt) >= 0) databaseWakes++;
    }
    if (result.batch.length || result.action === 'stop') {
      if (idleSince) idleSeconds += idleSince.until(before).total('seconds');
      idleSince = undefined;
    }
    if (result.batch.length) {
      const count = jobsPerWake.pop();
      if (count === undefined) throw new Error('missing worker wake');
      jobsPerWake.push(count + result.batch.length);
      idleSince = now;
    }
    if (result.action === 'stop') suspendedAt = now.add({ seconds: 30 });
    if (!result.checkAt) {
      expect(jobs).toHaveLength(0);
      return {
        jobsPerWake,
        databaseWakes,
        delaySeconds,
        idleSeconds,
        microUsd:
          (idleSeconds + delaySeconds.length) * rates.workerSecond +
          databaseWakes * rates.databaseWake,
      };
    }
    now = result.checkAt;
  }
  throw new Error('worker trace did not finish');
}

test('measure registered work under immediate and batched activation', async () => {
  const rates = { workerSecond: 20, databaseWake: 100 };
  expect(await measure(false, rates)).toEqual({
    jobsPerWake: [1, 1, 2, 1, 1, 2],
    databaseWakes: 4,
    delaySeconds: [0, 0, 0, 0, 0, 0, 0, 0],
    idleSeconds: 66,
    microUsd: 1880,
  });
  expect(await measure(true, rates)).toEqual({
    jobsPerWake: [2, 2, 2, 2],
    databaseWakes: 3,
    delaySeconds: [15, 3, 0, 0, 60, 10, 2, 0],
    idleSeconds: 45,
    microUsd: 1360,
  });
});
