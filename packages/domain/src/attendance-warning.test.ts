import { Temporal } from '@tactus/clock';
import { expect, test } from 'vitest';
import { planAttendanceOverride } from './attendance-warning.ts';

const id = (n: number) => '01920000-0000-7000-8000-00000000000' + String(n);
const response = { operationId: id(1), decisionId: id(2) };
const issued = {
  ...response,
  orgId: id(3),
  orgPersonId: id(4),
  actorOrgPersonId: id(5),
};
const context = {
  timeTravel: null,
  issued,
  current: issued,
  alreadyRecorded: false,
};

test('only a current warning produces an audit and a notification reference for the same operation', () => {
  expect(planAttendanceOverride(context, response)).toEqual({
    audit: issued,
    notifyConfigured: { orgId: id(3), operationId: id(1) },
  });
  for (const input of [
    null,
    { ...response, operationId: id(6) },
    { ...response, decisionId: id(6) },
    { ...response, orgId: id(3) },
    { ...response, note: 'synthetic private text' },
  ])
    expect(planAttendanceOverride(context, input)).toBeNull();
});

test('revocation, account or tenant switch, stale decision, changed proposal and replay cannot record an override', () => {
  expect(
    planAttendanceOverride({ ...context, alreadyRecorded: null }, response),
  ).toBeNull();
  for (const key of Object.keys(issued)) {
    const current = { ...issued, [key]: id(6) };
    expect(
      planAttendanceOverride({ ...context, current }, response),
    ).toBeNull();
    expect(
      planAttendanceOverride(
        { ...context, current },
        { operationId: current.operationId, decisionId: current.decisionId },
      ),
    ).toBeNull();
  }
  expect(
    planAttendanceOverride({ ...context, current: null }, response),
  ).toBeNull();
  expect(
    planAttendanceOverride({ ...context, alreadyRecorded: true }, response),
  ).toBeNull();
  expect(
    planAttendanceOverride(
      {
        ...context,
        timeTravel: { instant: Temporal.Instant.from('2027-01-02T00:00:00Z') },
      },
      response,
    ),
  ).toBeNull();
});
