import { expect, test } from 'vitest';
import { FixedClock, Temporal } from '../packages/clock/src/index.ts';
import {
  assessNightlyRecovery,
  assessRestoreDrill,
} from './recovery-evidence.ts';

const now = Temporal.Instant.from('2027-01-02T10:00:00Z');
const clock = new FixedClock(now);
const start = now.subtract({ hours: 1 });
const retention = {
  locked: true,
  seconds: 3024000,
  deleteAtDays: 36,
  softDeleteSeconds: 0,
  versioning: false,
  deleteDenied: true,
  overwriteDenied: true,
  objects: [{ createdAt: now.subtract({ hours: 36 * 24 }), deletedAt: now }],
};
const nightly = Array.from({ length: 14 }, (_, i) => {
  const snapshotAt = now.subtract({ hours: 24 * i + 2 });
  return {
    snapshotAt,
    finishedAt: snapshotAt.add({ minutes: 3 }),
    result: 'complete',
  };
});
const evidence = {
  environment: 'staging',
  observedAt: now,
  monthlyCents: 25,
  retention,
  nightly,
  missedAlertVerified: true,
  failureAlertVerified: true,
};
const check = (patch: Record<string, unknown> = {}) =>
  assessNightlyRecovery(clock, 'staging', start, { ...evidence, ...patch });

test('the window needs distinct UTC nights for seven staging and fourteen production points', () => {
  const week = nightly.slice(0, 7);
  expect(check({ nightly: week })).toMatchObject({
    status: 'observed',
    missingNights: 0,
    snapshotAgeSeconds: 7200,
    monthlyCents: 25,
  });
  const production = { ...evidence, environment: 'production' };
  expect(
    assessNightlyRecovery(clock, 'production', start, production).status,
  ).toBe('observed');
  expect(
    assessNightlyRecovery(clock, 'production', start, {
      ...production,
      nightly: [...week, ...week],
    }),
  ).toMatchObject({ status: 'gap', missingNights: 7 });
  expect(check({ environment: 'production' }).status).toBe('invalid_evidence');
  expect(
    check({ observedAt: start.subtract({ microseconds: 1 }) }).status,
  ).toBe('invalid_evidence');
  expect(check({ observedAt: now.add({ microseconds: 1 }) }).status).toBe(
    'invalid_evidence',
  );
  expect(check({ monthlyCents: null }).status).toBe('gap');
});

test('retention protects both the lock floor and erasure ceiling', () => {
  for (const change of [
    { seconds: 3023999 },
    { seconds: 3024001 },
    { locked: false },
    { deleteAtDays: 35 },
    { deleteAtDays: 37 },
    { softDeleteSeconds: 1 },
    { versioning: true },
    { deleteDenied: false },
    { overwriteDenied: false },
    {
      objects: [
        {
          createdAt: now.subtract({ hours: 35 * 24 }).add({ microseconds: 1 }),
          deletedAt: now,
        },
      ],
    },
    {
      objects: [
        { createdAt: now.subtract({ hours: 36 * 24 }), deletedAt: null },
      ],
    },
    {
      objects: [
        {
          createdAt: now.subtract({ hours: 36 * 24, microseconds: 1 }),
          deletedAt: now,
        },
      ],
    },
  ])
    expect(check({ retention: { ...retention, ...change } })).toMatchObject({
      status: 'gap',
      retentionGap: true,
    });
});

test('missed, failed and incomplete runs surface even if a later retry succeeded', () => {
  const previous = now.subtract({ hours: 26 });
  const old = [
    { snapshotAt: previous, finishedAt: previous, result: 'complete' },
  ];
  expect(check({ nightly: old })).toMatchObject({
    absent: true,
    snapshotAgeSeconds: 93600,
  });
  expect(
    check({
      nightly: [{ ...old[0], finishedAt: previous.add({ microseconds: 1 }) }],
    }),
  ).toMatchObject({ absent: false });
  expect(check({ nightly: [] })).toMatchObject({
    missingNights: 7,
    snapshotAgeSeconds: null,
    absent: true,
  });
  const failures = ['failed', 'incomplete'].map((result) => ({
    ...nightly[0],
    result,
  }));
  expect(check({ nightly: failures })).toMatchObject({
    failedRuns: 2,
    missingNights: 7,
  });
  expect(check({ nightly: [...failures, ...nightly] })).toMatchObject({
    status: 'gap',
    failedRuns: 2,
    missingNights: 0,
  });
  expect(check({ failureAlertVerified: false })).toMatchObject({
    status: 'gap',
    alertsGap: true,
  });
  expect(check({ missedAlertVerified: false })).toMatchObject({
    status: 'gap',
    alertsGap: true,
  });
});

const source = '01920000-0000-7000-8000-000000000001';
const dump = {
  id: '01920000-0000-7000-8000-000000000002',
  stagingOnly: true,
  isolated: true,
  snapshotAt: start,
  finishedAt: now,
  startedEmpty: true,
  archiveComplete: true,
  verification: 'full',
};
const attempt = {
  id: '01920000-0000-7000-8000-000000000003',
  stagingOnly: true,
  isolated: true,
  earlierPresent: true,
  laterPresent: false,
  verification: 'full',
};
const restoreAt = now.subtract({ minutes: 20 });
const history = { kind: 'available', from: restoreAt, through: now };
const pitr = {
  earlierCommittedAt: restoreAt.subtract({ seconds: 1 }),
  restoreAt,
  laterCommittedAt: restoreAt.add({ seconds: 1 }),
  observedAt: now,
  history,
  attempt,
};
const run = (
  change: Record<string, unknown> = {},
  patch: Record<string, unknown> = {},
) =>
  assessRestoreDrill(clock, start, {
    source,
    dump,
    stagingOnly: true,
    cleanedUp: true,
    pitr: { ...pitr, ...change },
    ...patch,
  });

test('fresh PITR evidence needs full verification on a second isolated target bracketed by marker commits', () => {
  expect(run()).toEqual({
    status: 'verified',
    dumpVerified: true,
    pitr: 'verified',
    reason: null,
    cleanupFailed: false,
  });
  for (const change of [
    { earlierCommittedAt: restoreAt },
    { laterCommittedAt: restoreAt },
    { earlierCommittedAt: start.subtract({ seconds: 1 }) },
    { observedAt: restoreAt },
    { observedAt: now.add({ seconds: 1 }) },
    { attempt: { ...attempt, id: source } },
    { attempt: { ...attempt, id: dump.id } },
    { attempt: { ...attempt, stagingOnly: false } },
  ])
    expect(run(change).status).toBe('invalid_evidence');
  for (const change of [
    { earlierPresent: false },
    { laterPresent: true },
    { verification: 'schema_only' },
    { verification: 'failed' },
  ])
    expect(run({ attempt: { ...attempt, ...change } })).toMatchObject({
      status: 'failed',
      pitr: 'failed',
      dumpVerified: true,
    });
  expect(run({ attempt: null })).toMatchObject({
    status: 'failed',
    pitr: 'failed',
  });
});

test('PITR gaps never become success and a valid PITR attempt cannot rescue an incomplete dump or cleanup failure', () => {
  const outside = { ...history, from: restoreAt.add({ microseconds: 1 }) };
  expect(run({ attempt: null, history: outside })).toMatchObject({
    status: 'dump_only',
    pitr: 'skipped',
    reason: 'outside_window',
  });
  for (const reason of ['volume_limit', 'unsupported']) {
    expect(
      run({ attempt: null, history: { kind: 'unavailable', reason } }),
    ).toMatchObject({ status: 'dump_only', pitr: 'skipped', reason });
  }
  for (const change of [
    { startedEmpty: false },
    { archiveComplete: false },
    { verification: 'schema_only' },
    { verification: 'failed' },
  ]) {
    expect(run({}, { dump: { ...dump, ...change } })).toMatchObject({
      status: 'failed',
      dumpVerified: false,
      pitr: 'verified',
    });
  }
  expect(run({}, { cleanedUp: false })).toMatchObject({
    status: 'failed',
    cleanupFailed: true,
  });
  for (const change of [
    { snapshotAt: start.subtract({ seconds: 1 }) },
    { finishedAt: now.add({ seconds: 1 }) },
    { id: source },
    { stagingOnly: false },
    { isolated: false },
  ])
    expect(run({}, { dump: { ...dump, ...change } }).status).toBe(
      'invalid_evidence',
    );
  expect(run({}, { credential: 'synthetic canary' })).toEqual({
    status: 'invalid_evidence',
  });
});
