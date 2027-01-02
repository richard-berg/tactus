import { FixedClock, Temporal } from '@tactus/clock';
import { expect, test } from 'vitest';
import { AUDIENCE_LIMITS } from './audience/index.ts';
import {
  TaskAssignment,
  TaskCompletion,
  taskAssigneeAudience,
  taskCompletionDecision,
  taskStatusAt,
  type TaskAssignee,
  type TaskMembership,
} from './task-assignment.ts';

const id = (n: number) =>
  `01920000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const orgId = id(1),
  taskId = id(2),
  first = id(3),
  second = id(4),
  office = id(5);
const clock = new FixedClock(Temporal.Instant.from('2027-01-02T12:00:00Z'));
const due = clock.now();
const assigned = due.subtract({ hours: 1 });
const late = due.add({ microseconds: 1 });
const audience = {
  version: 1,
  root: { kind: 'people', ids: [first, second] },
} as const;
const person = { kind: 'person', orgPersonId: first } as const;
const assignment = (assignee: TaskAssignee) =>
  TaskAssignment.parse({
    orgId,
    taskId,
    assignedAt: assigned.toString(),
    dueAt: due.toString(),
    assignee,
  });
const group = (kind: 'audience_each' | 'audience_any') =>
  assignment({
    kind,
    audience: { version: 1, root: { kind: 'people', ids: [first, second] } },
  });
const members = (at = due, ...ids: string[]): TaskMembership => ({
  orgId,
  taskId,
  at,
  orgPersonIds: new Set(ids.length ? ids : [first, second]),
});
const finished = TaskCompletion.parse({
  orgId,
  taskId,
  orgPersonId: first,
  completedAt: due.toString(),
});

test('personal deadlines respect the assignment, due and completion instants', () => {
  const task = assignment(person);
  expect(taskAssigneeAudience(task.assignee)).toEqual({
    version: 1,
    root: { kind: 'people', ids: [first] },
  });
  const status = (at: Temporal.Instant, completions: TaskCompletion[] = []) =>
    taskStatusAt(task, members(at), completions, at);
  expect(status(assigned.subtract({ microseconds: 1 })).size).toBe(0);
  expect(status(assigned, [finished])).toEqual(
    new Map([[first, new Set(['assigned', 'not_done'])]]),
  );
  expect(status(due).get(first)).toEqual(new Set(['assigned', 'not_done']));
  expect(status(late).get(first)).toEqual(
    new Set(['assigned', 'not_done', 'overdue']),
  );
  expect(status(due, [finished]).get(first)).toEqual(
    new Set(['assigned', 'done']),
  );
  expect(
    status(late, [{ ...finished, completedAt: late.toString() }]).get(first),
  ).toEqual(new Set(['assigned', 'done']));
  expect(taskCompletionDecision(task, members(), [], due, second)).toEqual({
    kind: 'not_assigned',
  });
});

test('each member has a distinct obligation and retry key', () => {
  const task = group('audience_each');
  expect(taskAssigneeAudience(task.assignee)).toEqual(audience);
  const rows = taskStatusAt(task, members(late), [finished, finished], late);
  expect(rows.get(first)).toEqual(new Set(['assigned', 'done']));
  expect(rows.get(second)).toEqual(
    new Set(['assigned', 'not_done', 'overdue']),
  );
  expect(
    taskCompletionDecision(task, members(), [finished], due, first),
  ).toEqual({ kind: 'already_completed' });
  expect(
    taskCompletionDecision(task, members(), [finished], due, second),
  ).toEqual({
    kind: 'record',
    key: { orgId, taskId, orgPersonId: second },
    completion: { ...finished, orgPersonId: second },
  });
});

test('any one authorized completion fulfills the shared audience obligation', () => {
  const task = group('audience_any');
  for (const orgPersonId of [first, second]) {
    expect(
      taskCompletionDecision(task, members(), [], due, orgPersonId),
    ).toEqual({
      kind: 'record',
      key: { orgId, taskId, orgPersonId: null },
      completion: { ...finished, orgPersonId },
    });
    expect(
      taskCompletionDecision(task, members(), [finished], due, orgPersonId),
    ).toEqual({ kind: 'already_completed' });
  }
});

test('the office follows its holder and an earlier holder can already have completed it', () => {
  const task = assignment({ kind: 'position', positionId: office });
  expect(taskAssigneeAudience(task.assignee)).toEqual({
    version: 1,
    root: { kind: 'holdsPosition', position: office },
  });
  const prior = members(due, first);
  const successor = members(late, second);
  expect(taskCompletionDecision(task, prior, [], due, first)).toMatchObject({
    kind: 'record',
    key: { orgPersonId: null },
  });
  expect(taskCompletionDecision(task, successor, [], late, first)).toEqual({
    kind: 'not_assigned',
  });
  expect(
    taskCompletionDecision(task, successor, [], late, second),
  ).toMatchObject({ kind: 'record' });
  expect(taskStatusAt(task, successor, [finished], late)).toEqual(
    new Map([[second, new Set(['assigned', 'done'])]]),
  );
  expect(
    taskStatusAt(
      task,
      { ...successor, orgPersonIds: new Set() },
      [finished],
      late,
    ).size,
  ).toBe(0);
});

test('cross-tenant, unrelated and stale facts fail closed', () => {
  const task = group('audience_any');
  for (const invalid of [{ orgId: id(8) }, { taskId: id(9) }, { at: late }]) {
    expect(
      taskCompletionDecision(
        task,
        { ...members(), ...invalid },
        [],
        due,
        first,
      ),
    ).toEqual({ kind: 'not_assigned' });
  }
  const irrelevant = [
    { ...finished, orgId: id(8) },
    { ...finished, taskId: id(9) },
    {
      ...finished,
      completedAt: assigned.subtract({ microseconds: 1 }).toString(),
    },
    { ...finished, completedAt: late.toString() },
  ];
  expect(taskStatusAt(task, members(), irrelevant, due).get(second)).toEqual(
    new Set(['assigned', 'not_done']),
  );
});

test('assignment validation bounds recursive audiences and rejects unrelated, case and evidence fields', () => {
  const task = assignment(person);
  for (const invalid of [
    { assignee: { ...person, positionId: office } },
    { assignee: { kind: 'position', positionId: 'invalid' } },
    { assignee: { kind: 'person', personId: first } },
    {
      assignee: {
        kind: 'audience_any',
        audience: { ...audience, extra: true },
      },
    },
    { dueAt: '2027-02-31' },
    { caseNotes: 'synthetic private text' },
  ])
    expect(TaskAssignment.safeParse({ ...task, ...invalid }).success).toBe(
      false,
    );
  let root: unknown = audience.root;
  for (let i = 0; i < AUDIENCE_LIMITS.maxDepth; i++)
    root = { kind: 'not', of: root };
  const deep = TaskAssignment.safeParse({
    ...task,
    assignee: { kind: 'audience_each', audience: { version: 1, root } },
  });
  expect(deep.success).toBe(false);
  if (!deep.success) expect(deep.error.issues[0]?.message).toBe('tooDeep');
  expect(
    TaskCompletion.safeParse({
      ...finished,
      evidence: 'synthetic private evidence',
    }).success,
  ).toBe(false);
});
