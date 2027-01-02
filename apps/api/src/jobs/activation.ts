// Local, event-driven activation (#123, #126, #383). Only a trusted queue
// projection enters here. The runner retains the sole authority to claim work.
import { Temporal, type Clock } from '@tactus/clock';
import type { CronHandler, TaskHandler } from '@tactus/commands';
import { check, fetchTask, map, commit } from '@tactus/import/api';
import { z } from 'zod';
import {
  planWorkerWake,
  scheduleWake,
  type WorkerState,
  type WakeRequest,
} from './wakeup.ts';

const interactive = new Set<string>([
  check.name,
  fetchTask.name,
  map.name,
  commit.name,
]);
const instant = z.instanceof(Temporal.Instant);
const queue = z.strictObject({
  task: z.string(),
  runAt: instant,
  attempts: z.int().nonnegative(),
  maxAttempts: z.int().positive(),
  locked: z.boolean(),
  cancelled: z.boolean(),
  // Original scheduled occurrence, even after Graphile retries.
  firesAt: instant.optional(),
});

export interface WorkerOccurrence
  extends z.input<typeof queue>, Omit<WakeRequest, 'readyAt'> {}

interface WorkerPool {
  taskHandlers: readonly Pick<TaskHandler, 'task'>[];
  cronHandlers: readonly Pick<CronHandler, 'name'>[];
  clock: Clock;
  /** A single queue drain. Indices are advisory, never job IDs or payloads. */
  drain(batch: readonly number[]): Promise<void>;
}

/**
 * Call serially on queue changes, alarms and reconciliation. Each call replaces
 * the entire projection. Keep only lifecycle state between calls. After a
 * drain, immediately supply a fresh snapshot, including retries and new jobs.
 */
export function createWorkerActivation(pool: WorkerPool) {
  const tasks = new Set(pool.taskHandlers.map(({ task }) => task.name));
  const crons = new Set(pool.cronHandlers.map(({ name }) => name));
  let state: WorkerState = { status: 'asleep' };

  return async (snapshot: readonly WorkerOccurrence[]) => {
    if (state.status === 'busy')
      throw new Error('worker drain already in progress');
    const indices: number[] = [];
    const work = snapshot.flatMap(
      ({ orgId, urgency, wakeBy, toleranceMs, ...metadata }, index) => {
        const parsed = queue.safeParse(metadata);
        if (!parsed.success) throw new TypeError('invalid worker occurrence');
        const {
          task,
          runAt,
          attempts,
          maxAttempts,
          locked,
          cancelled,
          firesAt,
        } = parsed.data;
        if (locked || cancelled || attempts >= maxAttempts) return [];
        if (!tasks.has(task) && !crons.has(task)) return [];
        const periodic = crons.has(task);
        if (
          periodic !== (firesAt !== undefined) ||
          periodic !== (orgId === null) ||
          // Graphile can claim every eligible job during a shared wake.
          // A later alarm alone cannot protect an early queue timestamp.
          (firesAt && Temporal.Instant.compare(runAt, firesAt) < 0)
        )
          throw new TypeError('invalid worker occurrence');
        indices.push(index);
        return [
          scheduleWake({
            orgId,
            urgency: interactive.has(task) ? 'urgent' : urgency,
            readyAt: runAt,
            wakeBy,
            toleranceMs,
          }),
        ];
      },
    );
    const plan = planWorkerWake(pool.clock, state, work);
    if (plan.action === 'stop') state = { status: 'asleep' };
    if (!plan.batch.length) return plan;
    const batch = plan.batch.map((index) => {
      const original = indices[index];
      if (original === undefined) throw new Error('invalid worker batch');
      return original;
    });
    state = { status: 'busy' };
    try {
      await pool.drain(batch);
    } catch {
      // Never acknowledge an uncertain result or retain raw runner errors.
      state = { status: 'asleep' };
      throw new Error('worker drain failed');
    }
    const since = pool.clock.now();
    state = { status: 'idle', since };
    return { action: plan.action, batch, checkAt: since };
  };
}
