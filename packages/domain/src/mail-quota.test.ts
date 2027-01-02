import { FixedClock, Temporal } from '@tactus/clock';
import { expect, test, vi } from 'vitest';
import { createSyntheticMailQuota, type OrgMailDay } from './mail-quota.ts';

const orgId = '01920000-0000-7000-8000-0000000000aa';
const other = '01920000-0000-7000-8000-0000000000bb';
const day: OrgMailDay = {
  orgId,
  from: '2027-03-14T05:00:00Z',
  to: '2027-03-15T04:00:00Z',
  limit: 3,
  used: 2,
};
const next = {
  ...day,
  from: day.to,
  to: '2027-03-16T04:00:00Z',
  used: 0,
  limit: 1,
};
const start = Temporal.Instant.from(day.from);
const end = Temporal.Instant.from(day.to);
const clock = new FixedClock(start);
const list = { orgId, kind: 'list' };
const notification = {
  orgId: orgId.toUpperCase(),
  kind: 'notification',
  category: 'tasks',
  urgency: 'normal',
};

test('list and ordinary notification contenders share exactly one last slot per tenant and day', async () => {
  for (const pair of [
    [list, notification],
    [notification, list],
  ]) {
    const reserve = createSyntheticMailQuota([
      next,
      { ...day, orgId: other },
      day,
    ]);
    const outcomes = await Promise.all(
      pair.map((mail) => reserve(mail, clock)),
    );
    expect(outcomes).toContainEqual({ result: 'reserved', conflicts: 0 });
    expect(outcomes).toContainEqual({ result: 'exhausted', conflicts: 1 });
    for (const mail of pair)
      expect((await reserve(mail, clock)).result).toBe('exhausted');
    expect((await reserve({ ...list, orgId: other }, clock)).result).toBe(
      'reserved',
    );
    expect((await reserve(notification, new FixedClock(end))).result).toBe(
      'reserved',
    );
    expect((await reserve(list, new FixedClock(end))).result).toBe('exhausted');
    expect((await reserve(list, clock)).result).toBe('exhausted');
  }
});

test('failed exchanges retry against the latest count without rounding a large cap', async () => {
  const limit = Number.MAX_SAFE_INTEGER;
  const reserve = createSyntheticMailQuota([
    { ...day, limit, used: limit - 4 },
  ]);
  const attempts = await Promise.all(
    Array.from({ length: 20 }, () => reserve(list, clock)),
  );
  expect(attempts.filter((a) => a.result === 'reserved')).toHaveLength(4);
  expect(attempts.filter((a) => a.result === 'exhausted')).toHaveLength(16);
  expect(attempts.filter((a) => a.conflicts === 1)).toHaveLength(19);
});

test('only a trusted active interval may be charged, even across a day change during a reservation', async () => {
  const reserve = createSyntheticMailQuota([day, next]);
  const before = new FixedClock(start.subtract({ nanoseconds: 1 }));
  const last = new FixedClock(end.subtract({ nanoseconds: 1 }));
  expect((await reserve(list, before)).result).toBe('unverified');
  expect((await reserve({ ...list, orgId: other }, clock)).result).toBe(
    'unverified',
  );
  const crossing = {
    now: vi.fn().mockReturnValueOnce(start).mockReturnValue(end),
  };
  expect((await reserve(list, crossing)).result).toBe('unverified');
  expect((await reserve(list, last)).result).toBe('reserved');
  expect((await reserve(list, new FixedClock(end))).result).toBe('reserved');
  expect(
    (await reserve(list, new FixedClock(Temporal.Instant.from(next.to))))
      .result,
  ).toBe('unverified');
});

test('invariant 36: urgent notifications and account security do not spend or require a slot', async () => {
  const reserve = createSyntheticMailQuota([day]);
  const urgent = {
    ...notification,
    category: 'schedule_changes',
    urgency: 'urgent',
  };
  const security = { ...notification, category: 'account_security' };
  for (const mail of [urgent, security]) {
    expect((await reserve(mail, clock)).result).toBe('exempt');
    expect((await reserve(mail, new FixedClock(end))).result).toBe('exempt');
  }
  expect((await reserve(list, clock)).result).toBe('reserved');
  for (const mail of [urgent, security])
    expect((await reserve(mail, clock)).result).toBe('exempt');
  expect((await reserve(notification, clock)).result).toBe('exhausted');
});

test('invalid metadata or extra exemption flags cannot spend or grant a slot', async () => {
  const reserve = createSyntheticMailQuota([day]);
  for (const mail of [
    null,
    {},
    { ...list, urgency: 'urgent' },
    { ...list, limit: 100 },
    { ...notification, orgId: 'bad' },
    { ...notification, urgency: undefined },
    { ...notification, category: 'unknown' },
    { ...notification, exempt: true },
    { kind: 'platform', purpose: 'auth' },
  ])
    expect((await reserve(mail, clock)).result).toBe('unverified');
  expect((await reserve(list, clock)).result).toBe('reserved');
});

test('invalid days fail closed with a fixed diagnostic and no inferred limit', async () => {
  for (const input of [
    null,
    [],
    [day, { ...day, orgId: orgId.toUpperCase() }],
    [next, { ...day, to: '2027-03-15T04:00:01Z' }],
    ...[
      { orgId: 'synthetic-private' },
      { from: undefined },
      { to: day.from },
      { limit: undefined },
      { limit: -1 },
      { used: undefined },
      { used: 1.5 },
      { limit: Number.MAX_SAFE_INTEGER + 1 },
      { address: 'synthetic-private' },
    ].map((patch) => [{ ...day, ...patch }]),
  ])
    expect(() => createSyntheticMailQuota(input)).toThrow(
      /^Invalid synthetic mail quota\.$/,
    );
  for (const limit of [0, 1, 2]) {
    const reserve = createSyntheticMailQuota([{ ...day, limit }]);
    expect((await reserve(list, clock)).result).toBe('exhausted');
  }
});
