import { expect, test } from 'vitest';
import { FixedClock, Temporal } from '../packages/clock/src/index.ts';
import { planPreview } from './preview-lifecycle.ts';

const now = Temporal.Instant.from('2027-01-02T12:00Z');
const clock = new FixedClock(now);
const key = { repositoryId: '1413816771', pr: 46 };
const rev = { ...key, head: '1'.repeat(40) };
const pull = {
  ...rev,
  state: 'open',
  headRepositoryId: key.repositoryId,
  paths: ['apps/web/src/page.tsx'],
  readyAt: now,
  idleAt: now.add({ hours: 1 }),
};
const verifiedBuild = { ...rev, digest: 'sha256:' + 'a'.repeat(64) };
const admission = {
  ...verifiedBuild,
  privateGateway: true,
  capacityReserved: true,
  databaseIsolated: true,
  expiresAt: pull.idleAt,
};
const proof = { verifiedBuild, admission };

test('only the newest successful revision can reset the same synthetic branch', () => {
  expect(planPreview(clock, pull, proof)).toEqual({
    action: 'prepare',
    target: 'pr-46',
    head: rev.head,
    digest: verifiedBuild.digest,
    database: 'pr-46',
    seed: 'catalog',
    mail: 'capture',
    minInstances: 0,
  });
  expect(planPreview(clock, pull, { ...proof, active: verifiedBuild })).toEqual(
    { action: 'keep', target: 'pr-46' },
  );
  const next = { ...pull, head: '2'.repeat(40) };
  const readyAt = now.add({ seconds: 1 });
  expect(planPreview(clock, { ...next, readyAt }, proof)).toEqual({
    action: 'wait',
    target: 'pr-46',
    until: readyAt,
  });
  expect(planPreview(clock, next, proof).action).toBe('block');
  expect(
    planPreview(clock, next, {
      verifiedBuild: { ...verifiedBuild, head: next.head },
      admission,
    }).action,
  ).toBe('block');
  expect(
    planPreview(clock, next, {
      active: verifiedBuild,
      verifiedBuild: { ...verifiedBuild, head: next.head },
      admission: { ...admission, head: next.head },
    }),
  ).toMatchObject({ action: 'prepare', target: 'pr-46', head: next.head });
});

test('docs and tests need a current request, which cannot override a fork or failed build', () => {
  const docs = { ...pull, paths: ['docs/how.md', 'apps/api/src/app.test.ts'] };
  const requested = { ...proof, authorizedRequest: rev };
  expect(planPreview(clock, docs, proof).action).toBe('skip');
  expect(
    planPreview(clock, docs, {
      ...proof,
      authorizedRequest: { ...rev, pr: 47 },
    }).action,
  ).toBe('skip');
  expect(planPreview(clock, docs, requested).action).toBe('prepare');
  expect(
    planPreview(clock, docs, { authorizedRequest: rev, admission }).action,
  ).toBe('block');
  for (const headRepositoryId of [null, '10'])
    expect(
      planPreview(clock, { ...docs, headRepositoryId }, requested).action,
    ).toBe('block');
});

test('access, image and reserved database capacity must match the current preview', () => {
  for (const patch of [
    { pr: 47 },
    { repositoryId: '10' },
    { digest: 'sha256:' + 'b'.repeat(64) },
    { capacityReserved: false },
    { databaseIsolated: false },
    { privateGateway: false },
    { expiresAt: now },
  ]) {
    expect(
      planPreview(clock, pull, {
        verifiedBuild,
        admission: { ...admission, ...patch },
        active: verifiedBuild,
      }).action,
    ).toBe('block');
  }
  expect(planPreview(clock, { ...pull, idleAt: now }, proof)).toEqual({
    action: 'suspend',
    target: 'pr-46',
  });
});

test('closure preempts batching and requires separate revocation before cleanup', () => {
  const closed = { ...key, state: 'closed' };
  for (const accessRevoked of [undefined, true, { ...key, pr: 47 }]) {
    expect(planPreview(clock, closed, { ...proof, accessRevoked })).toEqual({
      action: 'revoke',
      target: 'pr-46',
    });
  }
  expect(planPreview(clock, closed, { accessRevoked: key })).toEqual({
    action: 'cleanup',
    target: 'pr-46',
  });
  for (const pr of [
    -1,
    0,
    1.1,
    'main',
    '46/../../main',
    Number.MAX_SAFE_INTEGER,
  ]) {
    expect(
      planPreview(clock, { ...closed, pr }, { accessRevoked: key }),
    ).toEqual({ action: 'block' });
  }
});

test('the web shell and shared styles select a preview on their own', () => {
  for (const path of [
    'apps/web/index.html',
    'packages/ui-tokens/tokens.css',
    'packages/ui-tokens/src/index.ts',
  ]) {
    expect(planPreview(clock, { ...pull, paths: [path] }, proof).action).toBe(
      'prepare',
    );
  }
});
