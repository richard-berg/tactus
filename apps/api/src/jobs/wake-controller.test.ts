import type { Temporal } from '@tactus/clock';
import { cronHandlers } from '@tactus/commands';
import { fetchTask } from '@tactus/import/api';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { ORG_A, SYNTHETIC_NOW } from '@tactus/test-db/fixtures';
import { expect, test, vi } from 'vitest';
import { createWorkerActivation, type WorkerOccurrence } from './activation.ts';
import { createWakeController } from './wake-controller.ts';

const at = (seconds: number) => SYNTHETIC_NOW.add({ seconds });
const tick: WorkerOccurrence = {
  task: 'notify.tick',
  orgId: null,
  firesAt: at(0),
  runAt: at(0),
  wakeBy: at(60),
  locked: false,
  cancelled: false,
  attempts: 0,
  maxAttempts: 5,
  urgency: 'normal',
};

function interactive(seconds = 0): WorkerOccurrence {
  return {
    task: fetchTask.name,
    orgId: ORG_A,
    runAt: at(seconds),
    wakeBy: at(seconds + 60),
    locked: false,
    cancelled: false,
    attempts: 0,
    maxAttempts: 3,
    urgency: 'low',
  };
}

function fixture(...queue: WorkerOccurrence[]) {
  let now = at(0);
  const clock = { now: () => now };
  const drain = vi.fn((indices: readonly number[]) => {
    for (const index of [...indices].sort((a, b) => b - a))
      queue.splice(index, 1);
    return Promise.resolve();
  });
  const activate = createWorkerActivation({
    taskHandlers: [{ task: fetchTask }],
    cronHandlers,
    clock,
    drain,
  });
  const snapshot = vi.fn(() => Promise.resolve([...queue]));
  const schedule = vi.fn<
    (at: Temporal.Instant, fire: () => Promise<void>) => () => void
  >(() => vi.fn());
  const sources = {
    snapshot,
    schedule,
    retryDelaysMs: [1000, 3000],
    maxPasses: 4,
  };
  const controller = createWakeController(clock, activate, sources);
  return {
    clock,
    activate,
    sources,
    queue,
    drain,
    snapshot,
    schedule,
    controller,
    advance: (seconds: number) => {
      now = at(seconds);
    },
    alarm: () => {
      const args = schedule.mock.calls.at(-1);
      if (!args) throw new Error('missing alarm');
      return args[1];
    },
  };
}

test('interactive arrivals replace the sleeping alarm and stale callbacks cannot wake an idle queue', async () => {
  const { controller, drain, schedule, snapshot, alarm, queue, advance } =
    fixture(tick);
  await Promise.all([controller.notify(), controller.notify()]);
  expect(snapshot).toHaveBeenCalledTimes(1);
  expect(schedule.mock.calls[0]?.[0].equals(at(15))).toBe(true);
  const stale = alarm();
  advance(2);
  queue.push(interactive(2));
  await controller.notify();
  expect(schedule.mock.results[0]?.value).toHaveBeenCalledOnce();
  expect(drain).toHaveBeenCalledExactlyOnceWith([1, 0]);
  expect(controller.status().checkAt?.equals(at(12))).toBe(true);
  advance(12);
  await alarm()();
  expect(controller.status().checkAt).toBeNull();
  advance(15);
  await stale();
  await controller.check();
  expect(snapshot).toHaveBeenCalledTimes(4);
  expect(schedule).toHaveBeenCalledTimes(2);
});

test('an early callback rearms the original deadline and an independent check recovers a missed alarm once', async () => {
  const { controller, drain, schedule, snapshot, alarm, advance } =
    fixture(tick);
  await controller.notify();
  advance(12);
  await alarm()();
  expect(schedule.mock.calls[1]?.[0].equals(at(15))).toBe(true);
  const missed = alarm();
  await controller.check();
  expect(snapshot).toHaveBeenCalledOnce();
  advance(17);
  await Promise.all([controller.check(), missed()]);
  await missed();
  expect(drain).toHaveBeenCalledExactlyOnceWith([0]);
  expect(controller.status().checkAt?.equals(at(27))).toBe(true);
  expect(snapshot).toHaveBeenCalledTimes(3);
});

test('a failed timer registration keeps its deadline available for recovery', async () => {
  const { controller, drain, schedule, advance } = fixture(tick);
  schedule.mockImplementationOnce(() => {
    throw new Error('synthetic alarm failure');
  });
  await controller.notify();
  expect(controller.status().scheduled).toBe(false);
  expect(controller.status().checkAt?.equals(at(15))).toBe(true);
  advance(15);
  await controller.check();
  expect(drain).toHaveBeenCalledOnce();
  expect(controller.status().scheduled).toBe(true);
});

test('a cancellation during a read invalidates due work before it can start a drain', async () => {
  const due = interactive();
  const { controller, drain, snapshot, queue, schedule } = fixture(due);
  const reading = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<WorkerOccurrence[]>();
  snapshot.mockImplementationOnce(() => {
    reading.resolve(undefined);
    return release.promise;
  });
  const first = controller.notify();
  await reading.promise;
  queue[0] = { ...due, cancelled: true };
  const changed = controller.notify();
  release.resolve([due]);
  await Promise.all([first, changed]);
  expect(snapshot).toHaveBeenCalledTimes(2);
  expect(drain).not.toHaveBeenCalled();
  expect(schedule).not.toHaveBeenCalled();
});

test('changes during reads and drains coalesce into fresh serial snapshots including unsignalled follow-up work', async () => {
  const { controller, drain, snapshot, queue } = fixture();
  const reading = Promise.withResolvers<undefined>();
  const releaseRead = Promise.withResolvers<WorkerOccurrence[]>();
  const started = Promise.withResolvers<undefined>();
  const releaseDrain = Promise.withResolvers<undefined>();
  snapshot.mockImplementationOnce(() => {
    reading.resolve(undefined);
    return releaseRead.promise;
  });
  drain.mockImplementationOnce(() => {
    queue.shift();
    started.resolve(undefined);
    return releaseDrain.promise;
  });
  const first = controller.notify();
  await reading.promise;
  queue.push(interactive());
  const second = controller.notify();
  releaseRead.resolve([]);
  await started.promise;
  queue.push(interactive());
  const during = Array.from({ length: 20 }, () => controller.notify());
  queue.push(tick);
  expect(drain).toHaveBeenCalledOnce();
  expect(snapshot).toHaveBeenCalledTimes(2);
  releaseDrain.resolve(undefined);
  await Promise.all([first, second, ...during]);
  expect(drain.mock.calls).toEqual([[[0]], [[0, 1]]]);
  expect(snapshot).toHaveBeenCalledTimes(4);
  expect(queue).toEqual([]);
});

test('a failed drain backs off despite arriving signals and rechecks current queue eligibility', async () => {
  const { controller, drain, snapshot, queue, alarm, advance } =
    fixture(interactive());
  const marker = canary('wake');
  drain.mockRejectedValueOnce(new Error(marker));
  await controller.notify();
  expect(controller.status().checkAt?.equals(at(1))).toBe(true);
  expectNoCanaries([controller.status()], [marker]);
  queue[0] = { ...interactive(40), attempts: 1 };
  await controller.notify();
  expect(snapshot).toHaveBeenCalledOnce();
  advance(1);
  await alarm()();
  expect(drain).toHaveBeenCalledOnce();
  expect(controller.status().retries).toBe(0);
  expect(controller.status().checkAt?.equals(at(40))).toBe(true);
  advance(40);
  await alarm()();
  expect(drain).toHaveBeenCalledTimes(2);
});

test('snapshot and drain failures share a bounded budget and require explicit resume after exhaustion', async () => {
  const { controller, drain, snapshot, alarm, advance } =
    fixture(interactive());
  const marker = canary('wake');
  snapshot.mockRejectedValueOnce(new Error(marker));
  drain
    .mockRejectedValueOnce(new Error(marker))
    .mockRejectedValueOnce(new Error(marker));
  await controller.notify();
  advance(1);
  await alarm()();
  expect(controller.status().checkAt?.equals(at(4))).toBe(true);
  advance(4);
  await alarm()();
  expect(controller.status()).toMatchObject({
    paused: true,
    retries: 2,
    checkAt: null,
  });
  advance(100);
  await Promise.all([controller.notify(), controller.check(), alarm()()]);
  expect(snapshot).toHaveBeenCalledTimes(3);
  expectNoCanaries([controller.status()], [marker]);
  await controller.resume();
  expect(drain).toHaveBeenCalledTimes(3);
  expect(controller.status()).toMatchObject({
    paused: false,
    retries: 0,
    scheduled: true,
  });
});

test('a stale projection cannot spin indefinitely after apparently successful drains', async () => {
  const { controller, drain, snapshot } = fixture(interactive());
  drain.mockResolvedValue(undefined);
  await controller.notify();
  expect(snapshot).toHaveBeenCalledTimes(4);
  expect(controller.status().checkAt?.equals(at(1))).toBe(true);
});

test('stop invalidates alarms and waits for a pending read without admitting its result', async () => {
  const { controller, drain, snapshot, alarm, advance, schedule } =
    fixture(tick);
  await controller.notify();
  const stale = alarm();
  const reading = Promise.withResolvers<undefined>();
  const deferred = Promise.withResolvers<WorkerOccurrence[]>();
  snapshot.mockImplementationOnce(() => {
    reading.resolve(undefined);
    return deferred.promise;
  });
  const running = controller.notify();
  await reading.promise;
  const stopping = controller.stop();
  expect(stopping).toBe(running);
  deferred.resolve([interactive()]);
  await stopping;
  advance(20);
  await stale();
  await controller.notify();
  expect(drain).not.toHaveBeenCalled();
  expect(schedule).toHaveBeenCalledOnce();
  expect(controller.status()).toMatchObject({ stopped: true, checkAt: null });
});

test('stop joins a drain and discards pending changes even on failure', async () => {
  const { controller, drain, snapshot, schedule } = fixture(interactive());
  const started = Promise.withResolvers<undefined>();
  const deferred = Promise.withResolvers<undefined>();
  drain.mockImplementationOnce(() => {
    started.resolve(undefined);
    return deferred.promise;
  });
  const running = controller.notify();
  await started.promise;
  const pending = controller.notify();
  const stopping = controller.stop();
  expect(stopping).toBe(running);
  deferred.reject(new Error('synthetic failure'));
  await Promise.all([running, pending, stopping, controller.stop()]);
  expect(snapshot).toHaveBeenCalledOnce();
  expect(schedule).not.toHaveBeenCalled();
});

test('unsafe recovery limits are rejected before any reads', () => {
  const { clock, activate, sources, snapshot } = fixture();
  for (const patch of [
    { retryDelaysMs: [] },
    { retryDelaysMs: [0] },
    { retryDelaysMs: [0.5] },
    { maxPasses: 1 },
  ])
    expect(() =>
      createWakeController(clock, activate, { ...sources, ...patch }),
    ).toThrow('invalid wake controller limits');
  expect(snapshot).not.toHaveBeenCalled();
});
