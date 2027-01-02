import { FixedClock, Temporal } from '@tactus/clock';
import { test, expect } from 'vitest';
import {
  planAttendanceAction,
  type AttendanceActionEvaluation,
  type AttendanceActionState,
} from './attendance-actions.ts';

const now = Temporal.Instant.from('2027-01-02T00:00Z');
const at = (seconds = 0) => ({
  clock: new FixedClock(now.add({ seconds })),
  timeTravel: null,
});
const id = (n: number) => '01920000-0000-7000-8000-00000000000' + String(n);
const sample: AttendanceActionEvaluation = {
  orgId: id(1),
  orgPersonId: id(2),
  ladderId: id(3),
  stepId: id(4),
  period: { kind: 'season', id: id(5) },
  action: 'automatic_email',
  source: 'live',
  versionId: id(6),
  matched: true,
  sequence: 1,
  explicitlyEnabled: true,
};
const first = planAttendanceAction(at(), sample, null)?.next ?? null;
test('the first crossing plans once per action even after a correction and another version', () => {
  for (const action of ['follow_up', 'draft', 'automatic_email'] as const) {
    const input = { ...sample, action };
    const entered = planAttendanceAction(at(), input, null);
    expect(entered?.intent).toMatchObject({ action, sequence: 1 });
    const prior = entered?.next ?? null;
    expect(planAttendanceAction(at(), input, prior)).toBeNull();
    const left = planAttendanceAction(
      at(),
      { ...input, matched: false, sequence: 2 },
      prior,
    );
    expect(left?.intent).toBeNull();
    expect(
      planAttendanceAction(
        at(1),
        { ...input, sequence: 3, versionId: id(7) },
        left?.next ?? null,
      )?.intent,
    ).toBeNull();
  }
});
test('a preview, historical read or invalid identity can never plan or change state', () => {
  for (const source of ['import', 'replay', 'history', 'simulation'] as const)
    expect(planAttendanceAction(at(), { ...sample, source }, null)).toBeNull();
  expect(
    planAttendanceAction(
      { ...at(), timeTravel: { instant: now } },
      sample,
      null,
    ),
  ).toBeNull();
  for (const patch of [
    { orgId: id(7) },
    { orgPersonId: id(8) },
    { period: { kind: 'production' as const, id: id(5) } },
    { stepId: id(6) },
  ])
    expect(
      planAttendanceAction(at(), { ...sample, sequence: 2, ...patch }, first),
    ).toBeNull();
  for (const patch of [
    { explicitlyEnabled: false },
    { period: { kind: 'rolling_window', id: id(5) } },
    { action: 'remove_member' },
  ])
    expect(
      planAttendanceAction(
        at(),
        { ...sample, ...patch } as AttendanceActionEvaluation,
        null,
      ),
    ).toBeNull();
});
test('saving or ordinarily reevaluating newly applicable communications never confirms them', () => {
  const adopted = planAttendanceAction(
    at(),
    { ...sample, source: 'adoption' },
    null,
  );
  expect(adopted?.intent).toBeNull();
  const live = planAttendanceAction(
    at(),
    { ...sample, sequence: 2 },
    adopted?.next ?? null,
  );
  expect(live?.intent).toBeNull();
  const confirm = { ...sample, sequence: 3, source: 'confirmation' as const };
  for (const patch of [{ matched: false }, { versionId: id(7) }])
    expect(
      planAttendanceAction(at(), { ...confirm, ...patch }, live?.next ?? null),
    ).toBeNull();
  const ok = planAttendanceAction(at(), confirm, live?.next ?? null);
  expect(ok?.intent).toMatchObject({ versionId: id(6) });
  expect(
    planAttendanceAction(at(), { ...confirm, sequence: 4 }, ok?.next ?? null),
  ).toBeNull();
});
test('opt-in recurrence and recrossing honor exact clock boundaries without firing early', () => {
  const left =
    planAttendanceAction(
      at(),
      { ...sample, matched: false, sequence: 2 },
      first,
    )?.next ?? null;
  for (const repetition of [
    { kind: 'recrossing', cooldownSeconds: 60 },
    { kind: 'recurring', intervalSeconds: 60 },
  ] as const) {
    const facts = { ...sample, repetition, sequence: 3 };
    expect(planAttendanceAction(at(59), facts, left)?.intent).toBeNull();
    expect(planAttendanceAction(at(60), facts, left)?.intent).toMatchObject({
      sequence: 3,
    });
    expect(Boolean(planAttendanceAction(at(60), facts, first)?.intent)).toBe(
      repetition.kind === 'recurring',
    );
  }
});
test('two competing evaluations propose the same conditional write and the losing retry is inert', async () => {
  let stored: AttendanceActionState | null = null;
  const commit = async () => {
    const change = planAttendanceAction(at(), sample, stored);
    await Promise.resolve();
    if (!change || change.expectedSequence !== (stored?.sequence ?? null))
      return false;
    stored = change.next;
    return change.intent !== null;
  };
  expect(await Promise.all([commit(), commit()])).toEqual([true, false]);
  expect(await commit()).toBe(false);
});

test('a continuous match cannot recross on adoption or lose an existing reminder', () => {
  for (const repetition of [
    { kind: 'recrossing', cooldownSeconds: 10 },
    { kind: 'recurring', intervalSeconds: 10 },
  ] as const) {
    const current = { ...sample, repetition };
    const initial = planAttendanceAction(at(), current, null);
    const changed = { ...current, versionId: id(7), sequence: 2 };
    const adopted = planAttendanceAction(
      at(10),
      { ...changed, source: 'adoption' },
      initial?.next ?? null,
    );
    expect(adopted?.intent).toBeNull();
    expect(adopted?.next.awaitingConfirmation).toBeNull();
    const next = { ...changed, sequence: 3 };
    expect(
      planAttendanceAction(
        at(11),
        { ...next, source: 'confirmation' },
        adopted?.next ?? null,
      ),
    ).toBeNull();
    expect(
      Boolean(
        planAttendanceAction(at(11), next, adopted?.next ?? null)?.intent,
      ),
    ).toBe(repetition.kind === 'recurring');
  }
});

test('an outstanding hold follows a superseding adoption', () => {
  const held = planAttendanceAction(
    at(),
    { ...sample, source: 'adoption' },
    null,
  );
  const next = planAttendanceAction(
    at(1),
    { ...sample, versionId: id(7), sequence: 2, source: 'adoption' },
    held?.next ?? null,
  );
  expect(next?.next.awaitingConfirmation).toBe(id(7));
  expect(
    planAttendanceAction(
      at(2),
      { ...sample, source: 'confirmation', sequence: 3 },
      next?.next ?? null,
    ),
  ).toBeNull();
});

test('re-enabling a matching recurring action requires a new confirmation', () => {
  const input = {
    ...sample,
    repetition: { kind: 'recurring' as const, intervalSeconds: 1 },
  };
  const initial = planAttendanceAction(at(), input, null);
  const disabled = planAttendanceAction(
    at(1),
    {
      ...input,
      source: 'adoption',
      versionId: id(7),
      sequence: 2,
      explicitlyEnabled: false,
    },
    initial?.next ?? null,
  );
  expect(disabled?.intent).toBeNull();
  expect(disabled?.next.matched).toBe(false);
  expect(disabled?.next.lastPlannedAt).toEqual(now);
  const enabled = { ...input, versionId: id(8) };
  const adoption = planAttendanceAction(
    at(2),
    { ...enabled, source: 'adoption', sequence: 3 },
    disabled?.next ?? null,
  );
  expect(adoption?.intent).toBeNull();
  const live = planAttendanceAction(
    at(3),
    { ...enabled, sequence: 4 },
    adoption?.next ?? null,
  );
  expect(live?.intent).toBeNull();
  expect(
    planAttendanceAction(
      at(4),
      { ...enabled, sequence: 5, source: 'confirmation' },
      live?.next ?? null,
    )?.intent,
  ).toMatchObject({ versionId: id(8) });
});
