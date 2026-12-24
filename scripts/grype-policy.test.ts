import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { expiredReviews, ignoredCriticals } from './grype-policy.ts';

const DEB_RULE = { 'fix-state': 'wont-fix', package: { type: 'deb' } };
const REVIEWED = {
  vulnerability: 'CVE-2026-0001',
  package: { name: 'libexample1', type: 'deb' },
};

function report(severity: string, ...rules: object[]) {
  return {
    matches: [],
    ignoredMatches: [
      {
        vulnerability: { id: 'CVE-2026-0001', severity },
        artifact: { type: 'deb', name: 'libexample1' },
        appliedIgnoreRules: rules,
      },
    ],
  };
}

test('a Critical that only the deb wont-fix rule ignored fails', () => {
  expect(ignoredCriticals(report('Critical', DEB_RULE))).toEqual([
    'CVE-2026-0001 libexample1',
  ]);
});

test.each(['High', 'Medium', 'Low', 'Negligible', 'Unknown'])(
  'the deb wont-fix rule covers a %s finding',
  (severity) => {
    expect(ignoredCriticals(report(severity, DEB_RULE))).toEqual([]);
  },
);

test('a reviewed exception for that CVE and package covers a Critical', () => {
  expect(ignoredCriticals(report('Critical', REVIEWED))).toEqual([]);
  expect(ignoredCriticals(report('Critical', DEB_RULE, REVIEWED))).toEqual([]);
});

test('a report without matches is an error, not a pass', () => {
  expect(() => ignoredCriticals({})).toThrow();
  expect(() => ignoredCriticals(null)).toThrow();
  expect(ignoredCriticals({ matches: [] })).toEqual([]);
});

test('an exception holds through its review-by date and fails the day after', () => {
  const yaml = 'ignore:\n  # review-by: 2027-01-31\n  - vulnerability: x\n';
  expect(expiredReviews(yaml, '2027-01-31')).toEqual([]);
  expect(expiredReviews(yaml, '2027-02-01')).toEqual(['2027-01-31']);
  expect(() => expiredReviews(yaml, 'today')).toThrow();
});

const read = (path: string) => readFileSync(path, 'utf8');
/** The lines of a workflow or action that run Grype. */
const scans = (yaml: string) =>
  yaml.split('\n').filter((line) => /docker run .*\$GRYPE_IMAGE/.test(line));

test('the gate action scans with .grype.yaml, then checks the policy even if Grype failed', () => {
  const action = read('.github/actions/gate-image/action.yml');
  expect(scans(action)).toHaveLength(1);
  expect(scans(action)[0]).toContain('--config /w/.grype.yaml');
  expect(action).toMatch(
    /if: always\(\)\n\s+shell: bash\n\s+run: node scripts\/grype-policy\.ts /,
  );
  expect(action).not.toContain('continue-on-error');
});

test('CI, the nightly rescan, and releases all use the gate action', () => {
  const uses = /^\s+(?:- )?uses: \.\/\.github\/actions\/gate-image$/gm;
  expect(read('.github/workflows/ci.yml').match(uses)).toHaveLength(1);
  const rescan = read('.github/workflows/image-rescan.yml');
  expect(rescan.match(uses)).toHaveLength(2);
  expect(rescan).not.toContain('continue-on-error');
});

test('the full scans that go to code scanning have no config, so they hide nothing', () => {
  const full = scans(read('.github/workflows/image-rescan.yml'));
  expect(full).toHaveLength(2);
  for (const line of full) expect(line).not.toMatch(/--config|\.grype\.yaml/);
});
