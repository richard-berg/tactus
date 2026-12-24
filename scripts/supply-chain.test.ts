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

function mapEntries(key: string): [string, string][] {
  const block = new RegExp(`^${key}:\\s*\\n((?:[ \\t]+.*\\r?\\n?)*)`, 'm').exec(
    workspace,
  )?.[1];
  return (block ?? '')
    .split(/\r?\n/)
    .map((line) => /^\s+['"]?([^'":\s#]+)['"]?:\s*([^\s#]+)/.exec(line))
    .filter((match) => match !== null)
    .map(([, name, value]) => [name ?? '', value ?? '']);
}

test('dependency build scripts need an explicit allowlist that approves nothing', () => {
  expect(topLevel('strictDepBuilds')).toBe('true');
  // Denials (`false`) silence strictDepBuilds; an approval must change this test in a reviewed PR.
  const builds = mapEntries('allowBuilds');
  if (builds.length === 0) expect(topLevel('allowBuilds')).toBe('{}');
  for (const [name, value] of builds) {
    expect(`${name}: ${value}`).toBe(`${name}: false`);
  }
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

test('Renovate never proposes a new Node major for the image: it moves with .nvmrc', () => {
  expect(renovate['packageRules']).toContainEqual(
    expect.objectContaining({
      matchDatasources: ['docker'],
      matchDepNames: ['node'],
      matchUpdateTypes: ['major'],
      enabled: false,
    }),
  );
});

interface CustomManager {
  managerFilePatterns: string[];
  matchStrings: string[];
  datasourceTemplate: string;
}

test.each([
  ['.github/workflows/ci.yml', ['BUILDKIT_IMAGE', 'SYFT_IMAGE', 'GRYPE_IMAGE']],
  [
    '.github/workflows/image-rescan.yml',
    ['BUILDKIT_IMAGE', 'SYFT_IMAGE', 'GRYPE_IMAGE'],
  ],
  ['.github/workflows/code-scanning.yml', ['SEMGREP_IMAGE']],
])(
  'Renovate updates every *_IMAGE digest in %s and nothing exempts them from the release-age delay',
  (file, names) => {
    const managers = renovate['customManagers'] as CustomManager[];
    const manager = managers.find((entry) =>
      entry.matchStrings.some((pattern) => pattern.includes('_IMAGE')),
    );
    expect(manager?.datasourceTemplate).toBe('docker');
    expect(manager?.managerFilePatterns).toEqual([
      '/^\\.github/workflows/[^/]+\\.ya?ml$/',
    ]);
    const text = readFileSync(file, 'utf8');
    const matched = (manager?.matchStrings ?? []).flatMap((source) => [
      ...text.matchAll(new RegExp(source, 'g')),
    ]);
    expect(matched.map((match) => match.groups?.['envName'])).toEqual(names);
    for (const match of matched) {
      expect(match.groups?.['depName']).toMatch(
        /^(moby\/buildkit|anchore\/(syft|grype)|semgrep\/semgrep)$/,
      );
      expect(match.groups?.['currentValue']).toMatch(/^v?\d+\.\d+\.\d+$/);
      expect(match.groups?.['currentDigest']).toMatch(/^sha256:[0-9a-f]{64}$/);
    }
    const rules = renovate['packageRules'] as Record<string, unknown>[];
    for (const rule of rules) {
      expect(rule).not.toHaveProperty('minimumReleaseAge');
    }
  },
);
