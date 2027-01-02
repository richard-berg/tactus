import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { checkReleaseCandidate } from './release-candidate.ts';

const data: unknown = JSON.parse(
  readFileSync('infra/environments.json', 'utf8'),
);
const root = 'repos/tactus-project/tactus';
const head = 'a'.repeat(40);
const main = 'b'.repeat(40);
const ci = [
  'typecheck',
  'lint',
  'test',
  'format',
  'action-pins',
  'migrations',
  'e2e',
  'infra',
  'image',
];
const scanning = [
  'codeql (javascript-typescript)',
  'codeql (actions)',
  'dependency-review',
];
const required = [
  ...[...ci, ...scanning].map((context) => ({
    context,
    integration_id: 15368,
  })),
  { context: 'license/cla' },
];
const run = {
  head_sha: head,
  head_branch: 'gh-readonly-queue/main/pr-42-' + main,
  event: 'merge_group',
  conclusion: 'success',
  run_attempt: 3,
};
const ciRun = { ...run, id: 10, path: '.github/workflows/ci.yml' };
const scanRun = { ...run, id: 20, path: '.github/workflows/code-scanning.yml' };

function check(changes: Record<string, unknown> = {}) {
  const api: Record<string, unknown> = {
    '': {
      id: 1413816771,
      full_name: 'tactus-project/tactus',
      owner: { id: 374112408 },
    },
    '/git/ref/heads/main': { object: { sha: main } },
    ['/compare/' + head + '...' + main]: {
      status: 'ahead',
      behind_by: 0,
      merge_base_commit: { sha: head },
    },
    '/rules/branches/main': [
      {
        type: 'required_status_checks',
        parameters: { required_status_checks: required },
      },
    ],
    ['/actions/workflows/ci.yml/runs?head_sha=' + head]: {
      workflow_runs: [ciRun],
    },
    ['/actions/workflows/code-scanning.yml/runs?head_sha=' + head]: {
      workflow_runs: [scanRun],
    },
    '/actions/runs/10': ciRun,
    '/actions/runs/20': scanRun,
    '/actions/runs/10/jobs?filter=latest&per_page=100': [
      {
        jobs: ci.map((name) => ({
          name,
          head_sha: head,
          conclusion: 'success',
        })),
      },
    ],
    '/actions/runs/20/jobs?filter=latest&per_page=100': [
      {
        jobs: scanning.map((name) => ({
          name,
          head_sha: head,
          conclusion: 'success',
        })),
      },
    ],
    ['/commits/' + head + '/status']: {
      sha: head,
      statuses: [{ context: 'license/cla', state: 'success' }],
    },
    ...changes,
  };
  return checkReleaseCandidate(head, data, (path, options) => {
    expect(path.startsWith(root)).toBe(true);
    const key = path.slice(root.length);
    expect(options?.paginate === true).toBe(key.includes('/jobs?'));
    expect(options?.filter).toBe(
      key.startsWith('/compare/')
        ? '{status,behind_by,merge_base_commit:{sha:.merge_base_commit.sha}}'
        : undefined,
    );
    if (!(key in api)) throw new Error('Unexpected GitHub request.');
    return api[key];
  });
}

test('preflights a historical main commit with exact merge-group CI and CLA evidence', () => {
  expect(check()).toEqual({
    candidate: head,
    main,
    ciRun: { id: 10, attempt: 3 },
    scanRun: { id: 20, attempt: 3 },
  });
});

test('refuses unrelated history, weaker rules, foreign runs and stale evidence', () => {
  for (const changes of [
    {
      ['/compare/' + head + '...' + main]: {
        status: 'ahead',
        behind_by: 0,
        merge_base_commit: { sha: main },
      },
    },
    { '/rules/branches/main': [] },
    { '/actions/runs/10': { ...ciRun, run_attempt: 4 } },
    {
      ['/actions/workflows/ci.yml/runs?head_sha=' + head]: {
        workflow_runs: [{ ...ciRun, head_sha: main }],
      },
    },
    {
      ['/actions/workflows/ci.yml/runs?head_sha=' + head]: {
        workflow_runs: [{ ...ciRun, id: 11, conclusion: 'failure' }, ciRun],
      },
    },
    {
      ['/actions/workflows/ci.yml/runs?head_sha=' + head]: {
        workflow_runs: [{ ...ciRun, head_branch: 'feature' }],
      },
    },
    {
      '/actions/runs/10/jobs?filter=latest&per_page=100': [
        {
          jobs: ci.map((name) => ({
            name,
            head_sha: head,
            conclusion: name === 'infra' ? 'skipped' : 'success',
          })),
        },
      ],
    },
    {
      ['/commits/' + head + '/status']: {
        sha: main,
        statuses: [{ context: 'license/cla', state: 'success' }],
      },
    },
  ]) {
    expect(() => check(changes)).toThrow();
  }
});
