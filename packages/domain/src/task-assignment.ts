// Product deadlines (§6). Worker job definitions live separately in tasks.ts.
import { Temporal } from '@tactus/clock';
import { z } from 'zod';
import {
  AudienceExpressionInput,
  type AudienceExpression,
} from './audience/index.ts';
import { IsoInstant } from './structure.ts';

const id = z.uuid({ error: 'Invalid ID' }).toLowerCase();

export const TaskAssignee = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('person'), orgPersonId: id }),
  z.strictObject({ kind: z.literal('position'), positionId: id }),
  z.strictObject({
    kind: z.enum(['audience_each', 'audience_any']),
    audience: AudienceExpressionInput,
  }),
]);
export type TaskAssignee = z.infer<typeof TaskAssignee>;

/** Only the facts needed to evaluate an assignment. Treat ownership as personal. */
export const TaskAssignment = z.strictObject({
  orgId: id,
  taskId: id,
  assignee: TaskAssignee,
  assignedAt: IsoInstant,
  dueAt: IsoInstant,
});
export type TaskAssignment = z.infer<typeof TaskAssignment>;

/** Personal completion facts. Evidence and case data stay behind separate access checks. */
export const TaskCompletion = z.strictObject({
  orgId: id,
  taskId: id,
  orgPersonId: id,
  completedAt: IsoInstant,
});
export type TaskCompletion = z.infer<typeof TaskCompletion>;

export const TaskStatus = z.enum(['assigned', 'done', 'not_done', 'overdue']);
export type TaskStatus = z.infer<typeof TaskStatus>;

/**
 * Resolve with @tactus/audience in this task's tenant. Resolve a position at
 * the evaluation instant, never by storing the original holder's person ID.
 */
export function taskAssigneeAudience(
  assignee: TaskAssignee,
): AudienceExpression {
  switch (assignee.kind) {
    case 'person':
      return {
        version: 1,
        root: { kind: 'people', ids: [assignee.orgPersonId] },
      };
    case 'position':
      return {
        version: 1,
        root: { kind: 'holdsPosition', position: assignee.positionId },
      };
    case 'audience_any':
    case 'audience_each':
      return assignee.audience;
  }
}

/** Server-resolved membership for one task. Never accept membership from a client. */
export interface TaskMembership {
  orgId: string;
  taskId: string;
  at: Temporal.Instant;
  orgPersonIds: ReadonlySet<string>;
}

/** One completion key per person for individual tasks or one shared key for the whole task. */
function taskCompletionKey(task: TaskAssignment, orgPersonId: string) {
  const { orgId, taskId, assignee } = task;
  const shared =
    assignee.kind === 'position' || assignee.kind === 'audience_any';
  return { orgId, taskId, orgPersonId: shared ? null : orgPersonId };
}

/**
 * Enumerate only assignees. Consume previously authorized completions, including
 * a former holder's completion of a shared task. A late completion still counts.
 * This read grants no capability to view or change a task.
 */
export function taskStatusAt(
  task: TaskAssignment,
  membership: TaskMembership,
  completions: readonly TaskCompletion[],
  at: Temporal.Instant,
): ReadonlyMap<string, ReadonlySet<TaskStatus>> {
  const result = new Map<string, ReadonlySet<TaskStatus>>();
  if (
    task.orgId !== membership.orgId ||
    task.taskId !== membership.taskId ||
    !membership.at.equals(at) ||
    Temporal.Instant.compare(task.assignedAt, at) > 0
  )
    return result;

  const completed = new Set<string | null>();
  for (const completion of completions) {
    if (
      completion.orgId !== task.orgId ||
      completion.taskId !== task.taskId ||
      Temporal.Instant.compare(completion.completedAt, task.assignedAt) < 0 ||
      Temporal.Instant.compare(completion.completedAt, at) > 0
    )
      continue;
    completed.add(taskCompletionKey(task, completion.orgPersonId).orgPersonId);
  }
  const pastDue = Temporal.Instant.compare(at, task.dueAt) > 0;
  for (const orgPersonId of membership.orgPersonIds) {
    if (
      task.assignee.kind === 'person' &&
      task.assignee.orgPersonId !== orgPersonId
    )
      continue;
    const done = completed.has(
      taskCompletionKey(task, orgPersonId).orgPersonId,
    );
    const statuses = new Set<TaskStatus>([
      'assigned',
      done ? 'done' : 'not_done',
    ]);
    if (!done && pastDue) statuses.add('overdue');
    result.set(orgPersonId, statuses);
  }
  return result;
}

/**
 * Determine ownership after authorization, inside the completing command's
 * lock. The shared key still records the actual completer in TaskCompletion.
 */
export function taskCompletionDecision(
  task: TaskAssignment,
  membership: TaskMembership,
  completions: readonly TaskCompletion[],
  at: Temporal.Instant,
  orgPersonId: string,
) {
  const status = taskStatusAt(task, membership, completions, at).get(
    orgPersonId,
  );
  if (!status) return { kind: 'not_assigned' } as const;
  if (status.has('done')) return { kind: 'already_completed' } as const;
  return {
    kind: 'record',
    key: taskCompletionKey(task, orgPersonId),
    completion: {
      orgId: task.orgId,
      taskId: task.taskId,
      orgPersonId,
      completedAt: at.toString(),
    },
  } as const;
}
