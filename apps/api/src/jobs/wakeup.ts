// Hosted worker activation policy (#383). No provider calls or queue access here.
import { Temporal, type Clock } from '@tactus/clock';
import { URGENCIES, type Urgency } from '@tactus/domain';
import { z } from 'zod';

const delayMs = {
  urgent: { default: 0, max: 0 },
  normal: { default: 15_000, max: 60_000 },
  low: { default: 60_000, max: 300_000 },
} as const satisfies Record<Urgency, { default: number; max: number }>;
const idleGraceMs = 10_000;

const instant = z.instanceof(Temporal.Instant);
const Work = z.strictObject({
  orgId: z.uuid().toLowerCase().nullable(), // null is the platform queue
  urgency: z.enum(URGENCIES),
  // The queue's current run_at (including backoff), or one periodic fire instant.
  readyAt: instant,
  // Latest permissible wake after reserving time for startup and processing.
  wakeBy: instant,
  toleranceMs: z.int().nonnegative().optional(),
});

export type WakeRequest = z.input<typeof Work>;

function earlier(a: Temporal.Instant, b: Temporal.Instant) {
  return Temporal.Instant.compare(a, b) <= 0 ? a : b;
}

/** Validate each occurrence separately at admission, before it can affect other work. */
export function scheduleWake(request: WakeRequest) {
  const parsed = Work.safeParse(request);
  if (!parsed.success) throw new TypeError('invalid worker wake request');
  const { orgId, urgency, readyAt, wakeBy, toleranceMs } = parsed.data;
  const limit = delayMs[urgency];
  const remaining = wakeBy.epochNanoseconds - readyAt.epochNanoseconds;
  const delay = toleranceMs ?? limit.default;
  const exceedsDeadline = BigInt(delay) * 1_000_000n > remaining;
  if (
    remaining < 0n ||
    (toleranceMs !== undefined && (delay > limit.max || exceedsDeadline))
  )
    throw new RangeError('invalid worker wake tolerance');
  return {
    orgId,
    urgency,
    readyAt,
    deadline: exceedsDeadline ? wakeBy : readyAt.add({ milliseconds: delay }),
  } as const;
}

type Scheduled = ReturnType<typeof scheduleWake>;

export type WorkerState =
  | { status: 'asleep' }
  | { status: 'busy' }
  | { status: 'idle'; since: Temporal.Instant };

interface WakePlan {
  action: 'start' | 'keep' | 'stop' | 'sleep';
  /** Indices in this snapshot, in dispatch order. Admit the entire cohort. */
  batch: number[];
  /** Replace the timer on queue changes, completions and reconciliation. */
  checkAt: Temporal.Instant | null;
}

// Old deadlines age ahead of fresh urgent work. Each org gets one turn before
// any gets a second. Stable ties keep the queue's existing order.
function fairOrder(due: { job: Scheduled; index: number }[]): number[] {
  due.sort(
    (a, b) =>
      Temporal.Instant.compare(a.job.deadline, b.job.deadline) ||
      URGENCIES.indexOf(a.job.urgency) - URGENCIES.indexOf(b.job.urgency) ||
      Temporal.Instant.compare(a.job.readyAt, b.job.readyAt),
  );
  const counts = new Map<string | null, number>();
  const rounds: number[][] = [];
  for (const { job, index } of due) {
    const round = counts.get(job.orgId) ?? 0;
    (rounds[round] ??= []).push(index);
    counts.set(job.orgId, round + 1);
  }
  return rounds.flat();
}

/** Plan one compatible worker pool at one wall-clock instant. Never poll while asleep. */
export function planWorkerWake(
  clock: Clock,
  worker: WorkerState,
  jobs: readonly Scheduled[],
): WakePlan {
  const now = clock.now();
  let deadline: Temporal.Instant | null = null;
  let nextReady: Temporal.Instant | null = null;
  const due: { job: Scheduled; index: number }[] = [];
  for (const [index, job] of jobs.entries()) {
    deadline =
      deadline === null ? job.deadline : earlier(deadline, job.deadline);
    if (Temporal.Instant.compare(job.readyAt, now) <= 0) {
      due.push({ job, index });
    } else {
      nextReady =
        nextReady === null ? job.readyAt : earlier(nextReady, job.readyAt);
    }
  }

  if (
    worker.status === 'asleep' &&
    (!deadline || Temporal.Instant.compare(now, deadline) < 0)
  ) {
    return { action: 'sleep', batch: [], checkAt: deadline };
  }

  // Work becoming ready at the grace boundary wins over shutdown. Busy workers
  // stay up until the last completion, even if the waiting queue is empty.
  if (worker.status === 'idle' && due.length === 0) {
    const stopAt = worker.since.add({ milliseconds: idleGraceMs });
    if (Temporal.Instant.compare(now, stopAt) >= 0) {
      return { action: 'stop', batch: [], checkAt: deadline };
    }
    return {
      action: 'keep',
      batch: [],
      checkAt: nextReady ? earlier(stopAt, nextReady) : stopAt,
    };
  }

  return {
    action: worker.status === 'asleep' ? 'start' : 'keep',
    batch: fairOrder(due),
    checkAt: nextReady,
  };
}
