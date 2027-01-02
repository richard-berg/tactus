import { FixedClock, Temporal } from '@tactus/clock';
import { ORG_A, ORG_B, SYNTHETIC_NOW } from '@tactus/test-db/fixtures';
import { expect, test } from 'vitest';
import {
  planWorkerWake,
  scheduleWake,
  type WakeRequest,
  type WorkerState,
} from './wakeup.ts';

const at = (seconds: number) => SYNTHETIC_NOW.add({ seconds });
const clock = (seconds: number) => new FixedClock(at(seconds));
const asleep = { status: 'asleep' } as const;
const busy = { status: 'busy' } as const;
const idle = { status: 'idle', since: at(0) } as const;

function request(
  seconds: number,
  overrides: Partial<WakeRequest> = {},
): WakeRequest {
  return {
    orgId: ORG_A,
    urgency: 'normal',
    readyAt: at(seconds),
    wakeBy: at(seconds + 600),
    ...overrides,
  };
}

test('no work means no timer, even after a long idle', () => {
  expect(planWorkerWake(clock(86_400), asleep, [])).toEqual({
    action: 'sleep',
    batch: [],
    checkAt: null,
  });
  const daily = scheduleWake(request(86_400, { orgId: null, urgency: 'low' }));
  expect(
    planWorkerWake(clock(0), asleep, [daily]).checkAt?.equals(at(86_460)),
  ).toBe(true);
});

test('the earliest workload deadline bounds the default, batching only eligible occurrences', () => {
  const jobs = [
    scheduleWake(request(0)),
    scheduleWake(request(5, { orgId: ORG_B, urgency: 'low', wakeBy: at(7) })),
    scheduleWake(request(8)),
  ];
  const plan = planWorkerWake(clock(6), asleep, jobs);
  expect(plan.action).toBe('sleep');
  expect(plan.checkAt?.equals(at(7))).toBe(true);
  const wake = planWorkerWake(clock(7), asleep, jobs);
  expect(wake.action).toBe('start');
  expect(wake.batch).toEqual([1, 0]);
  expect(wake.checkAt?.equals(at(8))).toBe(true);
});

test('interactive work interrupts a pending batch, even with sub-millisecond ready times', () => {
  const deferred = scheduleWake(request(0, { urgency: 'low' }));
  const readyAt = at(1).add({ nanoseconds: 1 });
  const immediate = scheduleWake(request(1, { urgency: 'urgent', readyAt }));
  const jobs = [deferred, immediate];
  expect(planWorkerWake(clock(1), asleep, jobs).checkAt?.equals(readyAt)).toBe(
    true,
  );
  expect(planWorkerWake(clock(1), busy, jobs).batch).toEqual([0]);
  const wake = planWorkerWake(new FixedClock(readyAt), asleep, jobs);
  expect(wake.action).toBe('start');
  expect(wake.batch).toEqual([1, 0]);
});

test('advanced tolerances are bounded by urgency and the actual workload deadline', () => {
  for (const overrides of [
    { toleranceMs: -1 },
    { toleranceMs: 0.1 },
    { toleranceMs: 60_001 },
    { urgency: 'urgent' as const, toleranceMs: 1 },
    { urgency: 'low' as const, toleranceMs: 300_001 },
    { wakeBy: at(-1) },
    { wakeBy: at(5), toleranceMs: 5_001 },
    { orgId: 'SYNTHETIC-SENSITIVE: invalid' },
  ]) {
    expect(() => scheduleWake(request(0, overrides))).toThrow(
      /^invalid worker wake (request|tolerance)$/,
    );
  }
  const last = scheduleWake(
    request(0, { urgency: 'low', toleranceMs: 300_000, wakeBy: at(300) }),
  );
  expect(last.deadline.equals(at(300))).toBe(true);
});

test('a missed wake catches up work without resetting deadlines or outrunning retry backoff', () => {
  const overdue = scheduleWake(request(0, { urgency: 'low' }));
  const retry = scheduleWake(request(121, { urgency: 'urgent' }));
  const wake = planWorkerWake(clock(120), asleep, [overdue, retry]);
  expect(wake.batch).toEqual([0]);
  expect(wake.checkAt?.equals(at(121))).toBe(true);
  expect(planWorkerWake(clock(121), asleep, [retry]).batch).toEqual([0]);
});

test('a noisy org cannot starve old work, other orgs or the platform during an urgent burst', () => {
  const urgent = scheduleWake(request(70, { urgency: 'urgent' }));
  const jobs = [
    ...Array.from({ length: 1000 }, () => urgent),
    scheduleWake(request(0, { urgency: 'low' })),
    scheduleWake(request(70, { orgId: ORG_B })),
    scheduleWake(request(70, { orgId: null, urgency: 'urgent' })),
  ];
  const { batch } = planWorkerWake(clock(70), asleep, jobs);
  expect(batch.slice(0, 5)).toEqual([1000, 1002, 1001, 0, 1]);
  expect(new Set(batch).size).toBe(jobs.length);
});

test('idle grace absorbs short bursts, never interrupts busy work and scales down at the boundary', () => {
  expect(planWorkerWake(clock(90), busy, []).action).toBe('keep');
  const upcoming = scheduleWake(request(10));
  expect(
    planWorkerWake(clock(3), idle, [upcoming]).checkAt?.equals(at(10)),
  ).toBe(true);
  expect(planWorkerWake(clock(10), idle, [upcoming]).batch).toEqual([0]);
  expect(planWorkerWake(clock(9), idle, []).action).toBe('keep');
  const stopped = planWorkerWake(clock(10), idle, [scheduleWake(request(20))]);
  expect(stopped.action).toBe('stop');
  expect(stopped.checkAt?.equals(at(35))).toBe(true);
});

// Same synthetic trace and prices for both runs. One second of service per
// occurrence, no startup penalty, database suspends 30s after disconnect.
function measure(batch: boolean) {
  let jobs = [
    request(0),
    request(12, { urgency: 'low', orgId: ORG_B }),
    request(40, { urgency: 'urgent' }),
    request(46),
    request(120, { urgency: 'low' }),
    request(170, { urgency: 'low', orgId: ORG_B }),
    request(900, { orgId: null }),
  ].map((job) => scheduleWake(batch ? job : { ...job, toleranceMs: 0 }));

  let now = at(0);
  let worker: WorkerState = asleep;
  let suspendedAt = now;
  let idleSeconds = 0;
  let databaseWakes = 0;
  const jobsPerWake: number[] = [];
  const delaySeconds: number[] = [];
  for (let step = 0; step < 50; step++) {
    const plan = planWorkerWake(new FixedClock(now), worker, jobs);
    if (worker.status === 'idle') {
      idleSeconds += worker.since.until(now).total('seconds');
    }
    if (plan.action === 'start') {
      jobsPerWake.push(0);
      if (Temporal.Instant.compare(now, suspendedAt) >= 0) databaseWakes++;
    }
    if (plan.action === 'stop') {
      suspendedAt = now.add({ seconds: 30 });
      worker = asleep;
    }
    if (plan.batch.length) {
      const admitted = new Set(plan.batch);
      jobs = jobs.filter((job, index) => {
        if (!admitted.has(index)) return true;
        expect(Temporal.Instant.compare(job.readyAt, now)).toBeLessThanOrEqual(
          0,
        );
        expect(Temporal.Instant.compare(now, job.deadline)).toBeLessThanOrEqual(
          0,
        );
        delaySeconds.push(job.readyAt.until(now).total('seconds'));
        return false;
      });
      const current = jobsPerWake.pop();
      if (current === undefined) throw new Error('missing worker wake');
      jobsPerWake.push(current + admitted.size);
      now = now.add({ seconds: admitted.size });
      worker = { status: 'idle', since: now };
    } else if (plan.checkAt) {
      now = plan.checkAt;
    } else {
      expect(jobs).toHaveLength(0);
      expect(worker).toEqual(asleep);
      const workerSeconds = idleSeconds + delaySeconds.length;
      return {
        jobsPerWake,
        databaseWakes,
        delaySeconds,
        idleSeconds,
        microUsd: 20 * workerSeconds + 100 * databaseWakes,
      };
    }
  }
  throw new Error('worker trace did not finish');
}

test('batching reduces worker and database wakes within the synthetic latency budget', () => {
  expect(measure(false)).toEqual({
    jobsPerWake: [1, 1, 2, 1, 1, 1],
    databaseWakes: 4,
    delaySeconds: [0, 0, 0, 0, 0, 0, 0],
    idleSeconds: 65,
    microUsd: 1840,
  });
  expect(measure(true)).toEqual({
    jobsPerWake: [2, 2, 2, 1],
    databaseWakes: 3,
    delaySeconds: [15, 3, 0, 0, 60, 10, 15],
    idleSeconds: 45,
    microUsd: 1340,
  });
});

test('case variants of the same tenant share a turn', () => {
  const orgId = '01920000-0000-7000-8000-000000007f02';
  const jobs = [orgId, orgId.toUpperCase(), ORG_B].map((id) =>
    scheduleWake(request(0, { orgId: id })),
  );
  expect(planWorkerWake(clock(0), busy, jobs).batch).toEqual([0, 2, 1]);
});

test('clamp before adding a default delay at the end of the instant range', () => {
  const last = Temporal.Instant.fromEpochMilliseconds(8_640_000_000_000_000);
  const job = scheduleWake(request(0, { readyAt: last, wakeBy: last }));
  expect(job.deadline.equals(last)).toBe(true);
});
