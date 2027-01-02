import { FixedClock, Temporal } from '@tactus/clock';
import { assert, test, expect } from 'vitest';
import {
  planAttendanceAction,
  prepareAttendanceStepActions,
  type AttendanceStepAction,
  type AttendanceActionEvaluation,
  type AttendanceActionState,
} from './attendance-actions.ts';
import { stepFor, type PolicyEvaluation } from './attendance-policy.ts';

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

const steps = ['1', '2', '3'].map((threshold, index) => ({
  threshold,
  position: index + 1,
  name: 'Synthetic step',
  guidance: '',
}));
const configured: AttendanceStepAction = {
  orgId: sample.orgId,
  orgPersonId: sample.orgPersonId,
  ladderId: sample.ladderId,
  stepId: sample.stepId,
  action: sample.action,
  period: sample.period,
  versionId: sample.versionId,
  position: 2,
  explicitlyEnabled: true,
  repetition: { kind: 'recrossing', cooldownSeconds: 60 },
};
function observed(
  sequence: number,
  points: string,
  seconds = 0,
  kind: 'production' | 'season' = 'season',
) {
  const policy: PolicyEvaluation = {
    asOf: at(seconds).clock.now().toString(),
    ladder: {
      id: sample.ladderId,
      ensembleId: id(9),
      scope: kind,
      steps,
      name: 'Synthetic policy',
      windowDays: null,
      atRiskThreshold: '1',
      atRiskCountsProjected: true,
    },
    scope: {
      kind,
      productionId: kind === 'production' ? sample.period.id : null,
      seasonId: kind === 'season' ? sample.period.id : null,
      windowDays: null,
    },
    events: [],
    atRisk: { threshold: '1', countsProjected: true },
    people: [
      {
        orgPersonId: sample.orgPersonId,
        expectedEventIds: [],
        absences: [],
        flagged: [],
        pointsSoFar: points,
        pointsProjected: '0',
        pointsTotal: points,
        stepPosition: stepFor(points, steps),
        atRisk: true,
      },
    ],
  };
  return {
    orgId: sample.orgId,
    versionId: sample.versionId,
    sequence,
    source: 'live' as const,
    policy,
  };
}

test.each(['production', 'season'] as const)(
  '%s corrections must recross after cooldown, with no deferred action on a continuous match',
  (kind) => {
    const action = { ...configured, period: { kind, id: sample.period.id } };
    let state: AttendanceActionState | null = null;
    function evaluate(sequence: number, points: string, seconds: number) {
      const plan = prepareAttendanceStepActions(
        at(seconds),
        observed(sequence, points, seconds, kind),
      );
      const change = plan?.(action, state);
      expect(change?.expectedSequence).toBe(state?.sequence ?? null);
      if (change) state = change.next;
      return change?.intent;
    }
    expect(evaluate(1, '3', 0)).toMatchObject({ sequence: 1 });
    expect(evaluate(2, '1.99', 3)).toBeNull();
    expect(evaluate(3, '2', 59)).toBeNull();
    expect(evaluate(4, '3', 60)).toBeNull();
    expect(evaluate(5, '1', 60)).toBeNull();
    expect(evaluate(6, '2', 60)).toMatchObject({ sequence: 6 });
  },
);

test('only explicit recrossing permits a repeat, even with a zero cooldown', () => {
  const entered = prepareAttendanceStepActions(at(), observed(1, '2'))?.(
    configured,
    null,
  );
  const exited = prepareAttendanceStepActions(at(), observed(2, '0'))?.(
    configured,
    entered?.next ?? null,
  );
  const plan = prepareAttendanceStepActions(at(), observed(3, '2'));
  const prior = exited?.next ?? null;
  expect(
    plan?.({ ...configured, repetition: undefined }, prior)?.intent,
  ).toBeNull();
  for (const cooldownSeconds of [-1, 0.5]) {
    expect(
      plan?.(
        { ...configured, repetition: { kind: 'recrossing', cooldownSeconds } },
        prior,
      ),
    ).toBeNull();
  }
  expect(
    plan?.(
      { ...configured, repetition: { kind: 'recrossing', cooldownSeconds: 0 } },
      prior,
    )?.intent,
  ).toMatchObject({ sequence: 3 });
});

test('a projection cannot match, and an absent or ambiguous person cannot rearm a crossing', () => {
  const facts = observed(2, '0');
  const person = facts.policy.people[0];
  assert(person);
  person.pointsProjected = person.pointsTotal = '3';
  const plan = prepareAttendanceStepActions(at(), facts);
  expect(plan?.(configured, null)?.next.matched).toBe(false);
  const missing = { ...facts, policy: { ...facts.policy, people: [] } };
  expect(
    prepareAttendanceStepActions(at(), missing)?.(configured, first),
  ).toBeNull();
  facts.policy.people.push(person);
  expect(prepareAttendanceStepActions(at(), facts)).toBeNull();
});

test('a binding requires the evaluated tenant, version, ladder, step and stable period', () => {
  const facts = observed(1, '3');
  const plan = prepareAttendanceStepActions(at(), facts);
  for (const patch of [
    { orgId: id(7) },
    { versionId: id(7) },
    { ladderId: id(7) },
    { position: 0 },
    { position: 4 },
    { period: { kind: 'production' as const, id: sample.period.id } },
    { period: { kind: 'season' as const, id: id(7) } },
  ])
    expect(plan?.({ ...configured, ...patch }, null)).toBeNull();
  const { ladder, scope } = facts.policy;
  assert(ladder);
  for (const patch of [
    { ladder: null },
    { scope: { ...scope, seasonId: null } },
    { scope: { ...scope, productionId: id(7) } },
    {
      scope: {
        ...scope,
        kind: 'rolling_window' as const,
        windowDays: 30,
        seasonId: null,
      },
      ladder: { ...ladder, scope: 'rolling_window' as const, windowDays: 30 },
    },
  ]) {
    expect(
      prepareAttendanceStepActions(at(), {
        ...facts,
        policy: { ...facts.policy, ...patch },
      }),
    ).toBeNull();
  }
});

test('historical and simulated exits cannot consume or rearm a recrossing', () => {
  const facts = observed(2, '1');
  for (const source of ['history', 'import', 'simulation', 'replay'] as const) {
    expect(prepareAttendanceStepActions(at(), { ...facts, source })).toBeNull();
  }
  expect(
    prepareAttendanceStepActions(
      { ...at(), timeTravel: { instant: now } },
      facts,
    ),
  ).toBeNull();
  expect(prepareAttendanceStepActions(at(1), facts)).toBeNull();
  expect(
    prepareAttendanceStepActions(at(60), observed(3, '2', 60))?.(
      configured,
      first,
    )?.intent,
  ).toBeNull();
});

test('racing recrossings commit one intent and retry against the winning state', async () => {
  const exit = prepareAttendanceStepActions(at(), observed(2, '1'))?.(
    configured,
    first,
  );
  let stored = exit?.next ?? null;
  const commit = async (sequence: number) => {
    const plan = prepareAttendanceStepActions(
      at(60),
      observed(sequence, '2', 60),
    );
    const change = plan?.(configured, stored);
    await Promise.resolve();
    if (!change || change.expectedSequence !== stored?.sequence) return false;
    stored = change.next;
    return change.intent !== null;
  };
  expect(await Promise.all([commit(3), commit(4)])).toEqual([true, false]);
  expect(await commit(3)).toBe(false);
  expect(await commit(4)).toBe(false);
  expect(stored?.sequence).toBe(4);
});

test('snapshot time uses database precision while cooldown retains the exact instant', () => {
  const almost = now.add({ seconds: 60 }).subtract({ nanoseconds: 1 });
  const ctx = { clock: new FixedClock(almost), timeTravel: null };
  const facts = observed(2, '2');
  facts.policy.asOf = '2027-01-02 00:00:59.999999+00';
  assert(first);
  const plan = prepareAttendanceStepActions(ctx, facts);
  expect(plan?.(configured, { ...first, matched: false })?.intent).toBeNull();
  facts.policy.asOf = 'invalid';
  expect(prepareAttendanceStepActions(ctx, facts)).toBeNull();
});

test('a newly applicable step needs a separate confirmation against the same effective version', () => {
  const adopted = prepareAttendanceStepActions(at(), {
    ...observed(1, '2'),
    source: 'adoption',
  })?.(configured, null);
  expect(adopted?.intent).toBeNull();
  expect(adopted?.next.awaitingConfirmation).toBe(sample.versionId);
  const current = prepareAttendanceStepActions(at(60), observed(2, '3', 60))?.(
    configured,
    adopted?.next ?? null,
  );
  expect(current?.intent).toBeNull();
  const confirmed = prepareAttendanceStepActions(at(60), {
    ...observed(3, '3', 60),
    source: 'confirmation',
  })?.(configured, current?.next ?? null);
  expect(confirmed?.intent).toMatchObject({
    sequence: 3,
    versionId: sample.versionId,
  });
});
