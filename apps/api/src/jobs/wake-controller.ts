// Opt-in, in-process scheduling for an isolated local queue (#123, #383).
import { Temporal, type Clock } from '@tactus/clock';
import { z } from 'zod';
import type { createWorkerActivation, WorkerOccurrence } from './activation.ts';

export interface WakeSources {
  /** Fresh committed metadata for one pool. Never job payloads. */
  snapshot(): Promise<readonly WorkerOccurrence[]>;
  /** Register a one-shot callback asynchronously and return its cancellation. */
  schedule(at: Temporal.Instant, fire: () => Promise<void>): () => void;
  /** A finite delay per automatic retry. No live retry policy is implied. */
  retryDelaysMs: readonly number[];
  /** Bound immediate rereads even if a stale source keeps returning due work. */
  maxPasses: number;
}

interface Alarm {
  at: Temporal.Instant;
  cancel?: () => void;
}

const limits = z.object({
  retryDelaysMs: z.array(z.int().positive().max(2_147_483_647)).min(1),
  maxPasses: z.int().min(2),
});

/**
 * One controller owns one activation. Call notify on startup and queue changes.
 * Call check independently after a missed alarm. Only notify reads an unknown
 * queue. Stop is terminal and joins an in-flight read or drain.
 */
export function createWakeController(
  clock: Clock,
  activate: ReturnType<typeof createWorkerActivation>,
  sources: WakeSources,
) {
  const policy = limits.safeParse(sources);
  if (!policy.success) throw new TypeError('invalid wake controller limits');
  const { maxPasses, retryDelaysMs } = policy.data;
  let running: Promise<void> | undefined;
  let pending = false;
  let stopped = false;
  let paused = false;
  let retries = 0;
  let alarm: Alarm | undefined;

  // Read signals afresh across awaits. Both can change while a source is busy.
  const isStopped = () => stopped;
  const needsRefresh = () => pending;

  function clearAlarm() {
    const previous = alarm;
    alarm = undefined;
    try {
      previous?.cancel?.();
    } catch {
      // The callback checks identity even if cancellation was too late.
    }
  }

  function arm(at: Temporal.Instant) {
    const next: Alarm = { at };
    alarm = next;
    try {
      next.cancel = sources.schedule(at, () => {
        if (alarm !== next) return Promise.resolve();
        // Keep the same deadline if the timer fired early or the clock moved.
        if (Temporal.Instant.compare(clock.now(), at) < 0) {
          arm(at);
          return Promise.resolve();
        }
        return notify();
      });
    } catch {
      // Keep the deadline available to check() if the timer source fails.
    }
  }

  function check() {
    if (alarm && Temporal.Instant.compare(clock.now(), alarm.at) >= 0)
      return notify();
    return running ?? Promise.resolve();
  }

  function notify(): Promise<void> {
    if (stopped || paused) return Promise.resolve();
    if (running) {
      pending = true;
      return running;
    }
    // A burst of arrivals must not bypass recovery backoff.
    if (retries && alarm && Temporal.Instant.compare(clock.now(), alarm.at) < 0)
      return Promise.resolve();

    // Publish the single flight before touching any injected source.
    running = Promise.resolve().then(async () => {
      try {
        clearAlarm();
        for (let pass = 0; !stopped && pass < maxPasses; pass++) {
          pending = false;
          const snapshot = await sources.snapshot();
          if (isStopped()) return;
          // A change during the read can invalidate even an urgent occurrence.
          if (needsRefresh()) continue;
          const { batch, checkAt } = await activate(snapshot);
          if (isStopped()) return;
          if (needsRefresh() || batch.length) continue;
          retries = 0;
          if (checkAt) arm(checkAt);
          return;
        }
      } catch {
        // Snapshot and runner failures share one recovery budget. Never retain
        // raw exceptions, snapshot contents or uncertain admission results.
      } finally {
        running = undefined;
      }
      if (isStopped()) return;
      const delay = retryDelaysMs[retries];
      if (delay === undefined) {
        paused = true;
        return;
      }
      retries++;
      arm(clock.now().add({ milliseconds: delay }));
    });
    return running;
  }

  return {
    notify,
    check,
    status: () => ({
      stopped,
      paused,
      retries,
      checkAt: alarm?.at ?? null,
      scheduled: !!alarm?.cancel,
    }),
    resume() {
      if (!paused || stopped) return running ?? Promise.resolve();
      paused = false;
      retries = 0;
      return notify();
    },
    stop() {
      stopped = true;
      clearAlarm();
      return running ?? Promise.resolve();
    },
  };
}
