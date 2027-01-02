import { FixedClock, Temporal } from '@tactus/clock';
import { expect, test } from 'vitest';
import { orgMailCircuit, type OrgMailCircuitReview } from './mail-circuit.ts';
import { orgMailEligibility } from './mail-consent.ts';

const orgId = '01920000-0000-7000-8000-0000000000aa';
const other = '01920000-0000-7000-8000-0000000000bb';
const clock = new FixedClock(Temporal.Instant.from('2027-01-02T12:00:00Z'));

// Synthetic values only. The two rates need not use the same population or window.
function fixture(id = orgId): OrgMailCircuitReview {
  const bounce = { from: '2027-01-01T12:00:00Z', to: '2027-01-02T12:00:00Z' };
  const complaint = {
    from: '2026-12-20T00:00:00Z',
    to: '2027-01-02T11:00:00Z',
  };
  return {
    policy: {
      orgId: id,
      bounce: {
        ...bounce,
        threshold: '0.02',
        expiresAt: '2027-01-02T14:00:00Z',
      },
      complaint: {
        ...complaint,
        threshold: '0.0005',
        expiresAt: '2027-01-02T13:00:00Z',
      },
    },
    previous: { orgId: id, circuitOpen: false },
    bounce: { ...bounce, orgId: id, complete: true, affected: 19, total: 1000 },
    complaint: {
      ...complaint,
      orgId: id,
      complete: true,
      affected: 4,
      total: 10000,
    },
  };
}

const healthy = { circuitOpen: false, reason: 'healthy' };
const blocked = { circuitOpen: true, reason: 'unverified' };

test('each rate trips at equality and above, even when the other is healthy', () => {
  const snapshot = fixture();
  for (const [bounce, complaint, reason] of [
    [19, 4, 'healthy'],
    [20, 4, 'bounce'],
    [21, 4, 'bounce'],
    [19, 5, 'complaint'],
    [19, 6, 'complaint'],
    [20, 5, 'both'],
  ] as const) {
    snapshot.bounce.affected = bounce;
    snapshot.complaint.affected = complaint;
    expect(orgMailCircuit(orgId, clock, snapshot)).toEqual({
      circuitOpen: reason !== 'healthy',
      reason,
    });
  }
});

test('comparison remains exact when a rounded quotient would trip one recipient early', () => {
  const snapshot = fixture();
  snapshot.policy.bounce.threshold = '0.030000000000038';
  snapshot.bounce.total = Number.MAX_SAFE_INTEGER;
  snapshot.bounce.affected = 270_215_977_642_572;
  expect(orgMailCircuit(orgId, clock, snapshot)).toEqual(healthy);
  snapshot.bounce.affected++;
  expect(orgMailCircuit(orgId, clock, snapshot)).toEqual({
    circuitOpen: true,
    reason: 'bounce',
  });
});

test('the intended tenant must own policy, prior state and both measurements', () => {
  const current = fixture();
  const foreign = fixture(other);
  for (const field of ['policy', 'previous', 'bounce', 'complaint'] as const)
    expect(
      orgMailCircuit(orgId, clock, { ...current, [field]: foreign[field] }),
    ).toEqual(blocked);
  expect(orgMailCircuit(other, clock, current)).toEqual(blocked);
  expect(orgMailCircuit(orgId.toUpperCase(), clock, current)).toEqual(healthy);
  current.complaint.affected = 5;
  expect(orgMailCircuit(orgId, clock, current).circuitOpen).toBe(true);
  expect(orgMailCircuit(other, clock, foreign)).toEqual(healthy);
});

test('both windows must match trusted instants and have ended, with exclusive expiry', () => {
  const current = fixture();
  const at = (iso: string) =>
    orgMailCircuit(orgId, new FixedClock(Temporal.Instant.from(iso)), current);
  expect(at('2027-01-02T11:59:59.999999999Z')).toEqual(blocked);
  expect(at('2027-01-02T12:00:00Z')).toEqual(healthy);
  expect(at('2027-01-02T12:59:59.999999999Z')).toEqual(healthy);
  expect(at('2027-01-02T13:00:00Z')).toEqual(blocked);
  current.bounce.to = '2027-01-02T07:00:00-05:00';
  expect(orgMailCircuit(orgId, clock, current)).toEqual(healthy);
  for (const field of ['bounce', 'complaint'] as const) {
    const sample = fixture();
    for (const from of [sample[field].to, '2027-01-03T00:00:00Z']) {
      sample[field].from = from;
      sample.policy[field].from = from;
      expect(orgMailCircuit(orgId, clock, sample)).toEqual(blocked);
    }
  }
});

test('missing, partial, mismatched and impossible measurements fail closed', () => {
  const current = fixture();
  const check = (value: unknown) => {
    expect(orgMailCircuit(orgId, clock, value)).toEqual(blocked);
  };
  for (const invalid of [
    undefined,
    null,
    {},
    { ...current, previous: null },
    { ...current, previous: { orgId } },
    { ...current, policy: undefined },
    { ...current, reset: true },
  ])
    check(invalid);
  for (const field of ['bounce', 'complaint'] as const) {
    check({ ...current, [field]: undefined });
    for (const patch of [
      { from: '2027-01-01T00:00:00Z' },
      { to: '2027-01-02T10:59:59Z' },
      { complete: false },
      { complete: undefined },
      { affected: -1 },
      { affected: 0.5 },
      { affected: '0' },
      { affected: 0, total: 0 },
      { total: 1 },
      { total: Infinity },
      { total: Number.MAX_SAFE_INTEGER + 1 },
    ])
      check({ ...current, [field]: { ...current[field], ...patch } });
    for (const threshold of [
      undefined,
      null,
      0.0001,
      '0.0',
      '-0.01',
      '1e-4',
      '0.0000000000000001',
      field === 'bounce' ? '0.05' : '0.001',
      '0.9',
    ])
      check({
        ...current,
        policy: {
          ...current.policy,
          [field]: { ...current.policy[field], threshold },
        },
      });
    const expired = fixture();
    expired.policy[field].expiresAt = expired.policy[field].to;
    check(expired);
    expired.policy[field].expiresAt = 'not an instant';
    check(expired);
  }
});

test('healthy readings after a trip never reopen delivery, even for mandatory mail', () => {
  const current = fixture();
  current.complaint.affected = 5;
  const trip = orgMailCircuit(orgId, clock, current);
  expect(trip.reason).toBe('complaint');
  const next = fixture();
  const later = new FixedClock(Temporal.Instant.from('2027-01-03T12:00:00Z'));
  next.previous.circuitOpen = trip.circuitOpen;
  for (const field of ['bounce', 'complaint'] as const) {
    const period = { from: current[field].to, to: later.now().toString() };
    next[field] = { ...next[field], ...period, affected: 0 };
    next.policy[field] = {
      ...next.policy[field],
      ...period,
      expiresAt: '2027-01-03T13:00:00Z',
    };
  }
  const recovery = orgMailCircuit(orgId, later, next);
  expect(recovery).toEqual({ circuitOpen: true, reason: 'recovered' });
  expect(orgMailCircuit(orgId, later, { ...next, reset: true })).toEqual(
    blocked,
  );
  const target = {
    orgId,
    orgPersonId: '01920000-0000-7000-8000-0000000000cc',
    address: 'member@example.test',
    kind: 'notification',
    category: 'account_security',
  } as const;
  const eligible = (circuitOpen: boolean) =>
    orgMailEligibility(target, {
      tenant: { orgId, circuitOpen, withinLimit: true, enforcement: 'active' },
      suppression: { address: target.address, blocked: false },
      consent: {
        ...target,
        defaultEmail: true,
        mandatoryEmail: true,
        emailPreference: null,
        optedOut: false,
      },
    });
  expect(eligible(trip.circuitOpen)).toBeNull();
  expect(eligible(recovery.circuitOpen)).toBeNull();
  expect(eligible(orgMailCircuit(orgId, clock, fixture()).circuitOpen)).toBe(
    'manage_preferences',
  );
});
