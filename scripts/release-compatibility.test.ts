import { expect, test } from 'vitest';
import { checkCompatibility } from './release-compatibility.ts';

function image(letter: string) {
  return { release: letter.repeat(40), digest: 'sha256:' + letter.repeat(64) };
}
const previousStable = image('a');
const target = image('b');
const older = image('c');
const before = {
  application: [image('d').digest],
  worker: [image('f').digest],
};
const after = {
  application: [...before.application, image('e').digest],
  worker: before.worker,
};
const job = {
  environment: 'production',
  runId: '12',
  attempt: '1',
  target,
} as const;
const rehearsal = {
  from: before,
  to: after,
  migrator: target,
  passed: [previousStable, target, older],
};
const record = {
  ...job,
  previousStable,
  supported: [previousStable, older],
  verified: rehearsal.passed,
  before,
  after,
  retirements: [],
  rehearsal,
};

test('a direct stable release must match the live journal at both gates', () => {
  checkCompatibility('target', job, record, before);
  checkCompatibility('promote', job, record, after);
  expect(() => {
    checkCompatibility('target', job, record, after);
  }).toThrow();
  expect(() => {
    checkCompatibility('promote', job, record, before);
  }).toThrow();
});

test('reject unknown, incompatible, substituted or stale evidence', () => {
  for (const patch of [
    { environment: 'staging' },
    { environment: 'preview' },
    { attempt: '2' },
    { runId: '2' },
    { target: { ...target, digest: older.digest } },
    { target: { ...target, release: older.release } },
    { verified: [target, previousStable] },
    { verified: [previousStable, older] },
    { supported: [older] },
    { after: { ...after, application: [older.digest] } },
    { after: { ...after, worker: [older.digest] } },
    { rehearsal: { ...rehearsal, from: after } },
    { rehearsal: { ...rehearsal, to: before } },
    { rehearsal: { ...rehearsal, migrator: older } },
    { rehearsal: { ...rehearsal, passed: [older, target] } },
    { rehearsal: { ...rehearsal, passed: [older, previousStable] } },
    { retirements: [{ ...previousStable, review: 1 }] },
    { retirements: [{ ...older, review: 0 }] },
    { extra: 'canary' },
  ]) {
    expect(() => {
      checkCompatibility('target', job, { ...record, ...patch }, before);
    }).toThrow('Release compatibility unverified.');
  }
});

test('retiring older support requires an explicit review for that exact build', () => {
  const change = {
    ...record,
    rehearsal: { ...rehearsal, passed: [target, previousStable] },
  };
  expect(() => {
    checkCompatibility('target', job, change, before);
  }).toThrow();
  checkCompatibility(
    'target',
    job,
    {
      ...change,
      retirements: [{ ...older, review: 34 }],
    },
    before,
  );
});

test('an older verified image can roll back on the current schema without any migration', () => {
  const rollback = { ...job, target: older };
  const compatible = {
    ...record,
    ...rollback,
    before: after,
    rehearsal: { ...rehearsal, from: after, migrator: null },
  };
  checkCompatibility('rollback', rollback, compatible, after);
  expect(() => {
    checkCompatibility(
      'rollback',
      rollback,
      {
        ...compatible,
        rehearsal: { ...compatible.rehearsal, migrator: older },
      },
      after,
    );
  }).toThrow();
  expect(() => {
    checkCompatibility('rollback', rollback, compatible, before);
  }).toThrow();
  expect(() => {
    checkCompatibility('rollback', job, record, after);
  }).toThrow();
  expect(() => {
    checkCompatibility(
      'rollback',
      rollback,
      {
        ...compatible,
        after: before,
        rehearsal: { ...compatible.rehearsal, to: before },
      },
      before,
    );
  }).toThrow();
});

test('permits an independently appended worker migration and detects its absence', () => {
  const migrated = { ...before, worker: [...before.worker, image('e').digest] };
  const upgraded = {
    ...record,
    after: migrated,
    rehearsal: { ...rehearsal, to: migrated },
  };
  checkCompatibility('target', job, upgraded, before);
  checkCompatibility('promote', job, upgraded, migrated);
  expect(() => {
    checkCompatibility('promote', job, upgraded, before);
  }).toThrow('Release compatibility unverified.');
});
