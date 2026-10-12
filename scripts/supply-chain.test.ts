// Guards the supply-chain settings (ADR-021) against silent loosening.
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const workspace = readFileSync('pnpm-workspace.yaml', 'utf8');
const renovate = JSON.parse(readFileSync('renovate.json', 'utf8')) as Record<
  string,
  unknown
>;
const DAY_MINUTES = 24 * 60;

function topLevel(key: string): string | undefined {
  return new RegExp(`^${key}:[ \\t]*(.*?)\\s*$`, 'm').exec(workspace)?.[1];
}

function listItems(key: string): string[] {
  const block = new RegExp(`^${key}:\\s*\\n((?:[ \\t]+-.*\\n?)*)`, 'm').exec(
    workspace,
  )?.[1];
  return (block ?? '')
    .split(/\r?\n/)
    .map((line) => /^\s+-\s+['"]?([^'"\s#]+)/.exec(line)?.[1])
    .filter((item) => item !== undefined);
}

test('dependency build scripts need an explicit, empty-by-default allowlist', () => {
  expect(topLevel('strictDepBuilds')).toBe('true');
  expect(topLevel('allowBuilds')).toBe('{}');
  expect(topLevel('dangerouslyAllowAllBuilds')).toBeUndefined();
  expect(topLevel('ignoreScripts')).toBeUndefined();
});

test('pnpm and Renovate both wait 7 days before taking a new release', () => {
  expect(Number(topLevel('minimumReleaseAge'))).toBe(7 * DAY_MINUTES);
  expect(topLevel('minimumReleaseAgeStrict')).not.toBe('false');
  expect(topLevel('trustLockfile')).toBeUndefined();
  expect(renovate['minimumReleaseAge']).toBe('7 days');
  expect(renovate['internalChecksFilter']).toBe('strict');
});

test('release-age exemptions name exact versions, never whole packages', () => {
  for (const item of listItems('minimumReleaseAgeExclude')) {
    expect(item).toMatch(/^(@[^/@]+\/)?[^/@]+@\d+\.\d+\.\d+$/);
  }
});

test('Renovate pins Actions by digest, batches weekly, and maintains the lockfile monthly', () => {
  expect(renovate['extends']).toEqual(
    expect.arrayContaining([
      'helpers:pinGitHubActionDigests',
      'group:allNonMajor',
    ]),
  );
  expect(renovate['schedule']).toEqual(['before 6am on monday']);
  expect(renovate['lockFileMaintenance']).toEqual({
    enabled: true,
    schedule: ['before 6am on the first day of the month'],
  });
});

test('CI installs from the frozen lockfile', () => {
  const setup = readFileSync('.github/actions/setup/action.yml', 'utf8');
  expect(setup).toMatch(/^\s*- run: pnpm install --frozen-lockfile\s*$/m);
});
