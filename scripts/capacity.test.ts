import { expect, test } from 'vitest';
import { FixedClock, Temporal } from '../packages/clock/src/index.ts';
import { planCapacity } from './capacity.ts';

const now = Temporal.Instant.from('2027-01-02T12:00Z');
const clock = new FixedClock(now);
const tomorrow = now.add({ hours: 24 });
const nextWeek = now.add({ hours: 168 });
const fixed = { productionRun: 3000, stagingRun: 500, other: 3000 };
function forecast(...inventory: unknown[]) {
  return { asOf: now, validUntil: now.add({ minutes: 5 }), fixed, inventory };
}

const production = {
  kind: 'production',
  id: '01920000-0000-7000-8000-000000000001',
  run: 1000,
  other: 0,
};
const backup = {
  kind: 'essential',
  project: 'production',
  id: '01920000-0000-7000-8000-000000000002',
  run: 500,
  other: 0,
};
const staging = {
  kind: 'staging',
  id: '01920000-0000-7000-8000-000000000003',
  run: 750,
  other: 0,
};
const active = {
  kind: 'activePreview',
  id: '01920000-0000-7000-8000-000000000004',
  run: 500,
  other: 0,
  expiresAt: tomorrow,
};
const idle = {
  ...active,
  kind: 'idlePreview',
  id: '01920000-0000-7000-8000-000000000005',
  run: 250,
};
const experiment = {
  ...active,
  kind: 'experiment',
  id: '01920000-0000-7000-8000-000000000006',
  run: 150,
};
const image = { release: 'a'.repeat(40), digest: 'sha256:' + 'b'.repeat(64) };
const newer = { release: 'c'.repeat(40), digest: 'sha256:' + 'd'.repeat(64) };
const pin = {
  kind: 'pin',
  id: '01920000-0000-7000-8000-000000000007',
  run: 1000,
  other: 100,
  expiresAt: tomorrow,
  image,
};
const another = {
  ...pin,
  id: '01920000-0000-7000-8000-000000000008',
  image: newer,
  expiresAt: nextWeek,
};
const denied = { admitted: false, notifyOperator: true, reason: 'budget' };

test('counts both projects and retained expenses before credits, up to exactly $10', () => {
  const snapshot = forecast(production, backup, staging);
  const exact = { ...pin, other: 250 };
  expect(planCapacity(clock, snapshot, exact, [image])).toMatchObject({
    admitted: true,
    combined: 10_000,
    productionRun: 4500,
    stagingRun: 2250,
    suspend: [],
  });
  expect(
    planCapacity(clock, snapshot, { ...exact, other: 251 }, [image]),
  ).toMatchObject({
    admitted: true,
    combined: 9251,
    suspend: [staging.id],
  });
});

test('reclaims expired compute first and keeps storage in the monthly total', () => {
  const expired = { ...active, expiresAt: now, other: 250 };
  const snapshot = forecast(production, backup, staging, idle, expired);
  expect(
    planCapacity(clock, snapshot, { ...pin, run: 500 }, [image]),
  ).toMatchObject({
    admitted: true,
    combined: 9850,
    reclaim: [active.id],
    suspend: [],
  });
});

test('suspends lower priorities first and never preempts peers or active pins', () => {
  const snapshot = forecast(
    staging,
    active,
    production,
    experiment,
    idle,
    backup,
  );
  const request = { ...pin, run: 1500 };
  expect(planCapacity(clock, snapshot, request, [image])).toMatchObject({
    admitted: true,
    combined: 9600,
    suspend: [idle.id, experiment.id, active.id, staging.id],
  });
  expect(
    planCapacity(clock, forecast(pin, staging, active, idle, experiment), {
      ...production,
      run: 2500,
    }),
  ).toEqual(denied);
  expect(
    planCapacity(clock, forecast(production, backup, staging, active, idle), {
      ...experiment,
      run: 600,
    }),
  ).toEqual(denied);
  expect(
    planCapacity(clock, forecast(production, backup, staging, idle), {
      ...active,
      run: 1200,
    }),
  ).toMatchObject({
    admitted: true,
    suspend: [idle.id],
  });
});

test('enforces both Cloud Run caps below the combined ceiling', () => {
  const snapshot = {
    ...forecast(),
    fixed: { productionRun: 0, stagingRun: 0, other: 0 },
  };
  expect(planCapacity(clock, snapshot, { ...production, run: 7001 })).toEqual(
    denied,
  );
  expect(planCapacity(clock, snapshot, { ...pin, run: 3001 }, [image])).toEqual(
    denied,
  );
});

test('denies stale, future and previous-month estimates and signals the operator', () => {
  for (const patch of [
    { validUntil: now },
    { asOf: now.add({ nanoseconds: 1 }) },
    { asOf: now.subtract({ hours: 48 }) },
  ]) {
    expect(
      planCapacity(clock, { ...forecast(), ...patch }, production),
    ).toEqual({
      ...denied,
      reason: 'stale',
    });
  }
});

test('rejects incomplete, ambiguous or discounted input with fixed diagnostics', () => {
  const invalid = { ...denied, reason: 'invalid' };
  for (const estimate of [
    {},
    forecast(active, active),
    forecast({ ...backup, expiresAt: now }),
    forecast({ ...idle, run: -1 }),
    forecast({ ...staging, other: 0.1 }),
    { ...forecast(), credits: 500 },
    { ...forecast(), increaseBudget: true },
  ])
    expect(planCapacity(clock, estimate, production)).toEqual(invalid);
  expect(
    planCapacity(clock, forecast(), {
      ...production,
      upgrade: 'SYNTHETIC-SENSITIVE: unexpected',
    }),
  ).toEqual(invalid);
});

test('pins require an independent exact release and digest, and cannot opt into delivery or staging', () => {
  for (const evidence of [
    null,
    [null],
    [pin],
    [],
    [newer],
    [{ ...image, digest: newer.digest }],
    [{ ...image, release: newer.release }],
  ]) {
    expect(planCapacity(clock, forecast(), pin, evidence)).toEqual({
      ...denied,
      reason: 'unverified',
    });
  }
  for (const patch of [
    { mail: 'live' },
    { data: 'production' },
    { environment: 'staging' },
    { database: 'shared' },
    { STAGING_RECORD: 'forged' },
    { minInstances: 1 },
    { expiresAt: now },
    { image: { ...image, digest: 'latest' } },
  ])
    expect(
      planCapacity(clock, forecast(), { ...pin, ...patch }, [image]),
    ).toEqual({ ...denied, reason: 'invalid' });
});

test('separate synthetic databases and capture persist while staging advances and only one pin expires', () => {
  const first = planCapacity(clock, forecast(staging), pin, [image]);
  const second = planCapacity(clock, forecast(staging, pin), another, [newer]);
  if (!first.admitted || !first.pin || !second.admitted || !second.pin)
    throw new Error('pin refused');
  expect(first.pin).toEqual({
    environment: 'pin',
    id: pin.id,
    image,
    expiresAt: tomorrow,
    database: 'pin_01920000000070008000000000000007',
    data: 'synthetic',
    mail: 'capture',
    minInstances: 0,
    workerInstances: 0,
  });
  expect(second.pin.database).not.toBe(first.pin.database);
  expect(second.pin.image).toEqual(newer);
  const cleanup = planCapacity(
    new FixedClock(tomorrow),
    {
      ...forecast(staging, pin, another),
      asOf: tomorrow,
      validUntil: nextWeek,
    },
    null,
  );
  expect(cleanup).toMatchObject({
    admitted: true,
    reclaim: [pin.id],
    expiredPins: [first.pin],
    suspend: [],
    pin: null,
  });
});

test('renewal must extend an active pin in place, preserve the image and pass a new budget check', () => {
  const snapshot = forecast(pin);
  const extension = { ...pin, expiresAt: nextWeek };
  expect(planCapacity(clock, snapshot, extension, [image])).toMatchObject({
    admitted: true,
    combined: 7600,
    pin: { id: pin.id, image, expiresAt: nextWeek },
  });
  expect(
    planCapacity(clock, snapshot, { ...extension, run: 3000 }, [image]),
  ).toEqual(denied);
  for (const [prior, proposed] of [
    [pin, pin],
    [pin, { ...extension, run: 0 }],
    [{ ...pin, expiresAt: now }, extension],
    [{ ...pin, image: newer }, extension],
    [{ ...staging, id: pin.id }, extension],
  ] as const) {
    expect(planCapacity(clock, forecast(prior), proposed, [image])).toEqual({
      ...denied,
      reason: 'invalid',
    });
  }
});

test('expiration cleanup survives project and combined budget refusals', () => {
  const snapshot = forecast({ ...pin, expiresAt: now }, another, idle);
  for (const excess of [{ productionRun: 7001 }, { other: 10001 }]) {
    const result = planCapacity(
      clock,
      {
        ...snapshot,
        fixed: { ...fixed, ...excess },
      },
      null,
    );
    expect(result).toMatchObject({
      ...denied,
      reclaim: [pin.id],
      expiredPins: [{ id: pin.id, image: pin.image }],
    });
    expect(result).not.toHaveProperty('pin');
    expect(result).not.toHaveProperty('suspend');
  }
});
