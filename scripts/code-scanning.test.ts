// Guards the code-scanning workflow and its check-name contract (ADR-021, #19).
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { isMap, isSeq, parseDocument } from 'yaml';
import { readExceptions } from './check-sarif.ts';

const workflow = readFileSync('.github/workflows/code-scanning.yml', 'utf8');
const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
const lines = workflow.split(/\r?\n/);

function blockAfter(yaml: string, heading: string): string {
  const all = yaml.split(/\r?\n/);
  const start = all.findIndex((line) => line === heading);
  if (start < 0) return '';
  const block: string[] = [];
  for (let i = start + 1; i < all.length; i++) {
    const line = all[i] ?? '';
    if (/^\S/.test(line)) break;
    block.push(line);
  }
  return block.join('\n');
}

function jobBlocks(): Map<string, string> {
  const jobs = new Map<string, string>();
  const start = lines.findIndex((line) => line === 'jobs:');
  if (start < 0) return jobs;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (/^\S/.test(line)) break;
    const match = /^ {2}([a-z0-9-]+):\s*$/.exec(line);
    const id = match?.[1];
    if (id === undefined) continue;
    const body: string[] = [];
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j] ?? '';
      if (/^\S/.test(next) || /^ {2}[a-z0-9-]+:\s*$/.test(next)) break;
      body.push(next);
    }
    jobs.set(id, body.join('\n'));
  }
  return jobs;
}

function jobPermissions(body: string): [string, string][] {
  const bodyLines = body.split(/\r?\n/);
  const at = bodyLines.findIndex((line) => line === '    permissions:');
  if (at < 0) return [];
  const permissions: [string, string][] = [];
  for (let i = at + 1; i < bodyLines.length; i++) {
    const line = bodyLines[i] ?? '';
    const match = /^ {6}([a-z-]+):\s*(\S+)$/.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) {
      permissions.push([match[1], match[2]]);
    } else if (!line.startsWith('      ')) {
      break;
    }
  }
  return permissions;
}

test('code-scanning has only PR, merge group, main push, and weekly triggers', () => {
  const on = blockAfter(workflow, 'on:');
  const keys = on
    .split(/\r?\n/)
    .map((line) => /^ {2}([a-z_]+):/.exec(line)?.[1])
    .filter((key) => key !== undefined);
  expect(keys).toEqual(['pull_request', 'merge_group', 'push', 'schedule']);
  expect(on).toMatch(/push:\s*\n\s+branches:\s*\[main\]/);
  expect(on).toMatch(/schedule:\s*\n\s+- cron:\s*'0 10 \* \* 1'/);
  for (const yaml of [ci, workflow]) {
    expect(blockAfter(yaml, 'on:')).toMatch(
      /^ {2}merge_group:\n {4}types: \[checks_requested\]$/m,
    );
  }
  expect(ci).toContain(
    'MIGRATIONS_BASE: ${{ github.event.merge_group.base_sha || github.event.pull_request.base.sha || github.event.before }}',
  );
  expect(workflow).not.toContain('pull_request_target');
  expect(workflow).not.toContain('workflow_run');
  expect(workflow).toMatch(/^permissions: \{\}$/m);
  expect(blockAfter(workflow, 'concurrency:')).toBe(
    blockAfter(ci, 'concurrency:'),
  );
});

test('each job grants only its table permissions and every checkout drops credentials', () => {
  const jobs = jobBlocks();
  expect(jobPermissions(jobs.get('codeql') ?? '')).toEqual([
    ['contents', 'read'],
    ['security-events', 'write'],
  ]);
  expect(jobPermissions(jobs.get('semgrep') ?? '')).toEqual([
    ['contents', 'read'],
    ['security-events', 'write'],
  ]);
  expect(jobPermissions(jobs.get('dependency-review') ?? '')).toEqual([
    ['contents', 'read'],
  ]);
  const checkoutLines = lines.flatMap((line, i) =>
    line.includes('uses: actions/checkout@') ? [i] : [],
  );
  expect(checkoutLines).toHaveLength(3);
  for (const index of checkoutLines) {
    expect(lines.slice(index, index + 4).join('\n')).toContain(
      'persist-credentials: false',
    );
  }
});

test('the jobs and matrix produce the three check names to require, and Semgrep is weekly only', () => {
  const jobs = jobBlocks();
  const codeql = jobs.get('codeql') ?? '';
  expect(codeql).toMatch(
    /^ {8}language:\s*\[javascript-typescript, actions\]$/m,
  );
  expect(codeql).not.toMatch(/^ {4}name:/m);
  expect(jobs.get('semgrep')).toMatch(
    /^ {4}if: github\.event_name == 'schedule'$/m,
  );
  const dependency = jobs.get('dependency-review') ?? '';
  expect(dependency).not.toMatch(/^ {4}name:/m);
  expect(dependency).toMatch(
    /^ {4}if: github\.event_name == 'pull_request' \|\| github\.event_name == 'merge_group'$/m,
  );
  expect(dependency).toContain(
    'base-ref: ${{ github.event.merge_group.base_sha || github.event.pull_request.base.sha }}',
  );
  expect(dependency).toContain(
    'head-ref: ${{ github.event.merge_group.head_sha || github.event.pull_request.head.sha }}',
  );
});

test('no step references secrets, and the Semgrep scan keeps metrics off and no inline suppression', () => {
  expect(workflow).not.toMatch(/\bsecrets\./);
  const scan = lines.find((line) => line.includes('semgrep scan')) ?? '';
  expect(scan).toContain('--metrics=off');
  expect(scan).toContain('--disable-nosem');
  expect(scan).not.toContain('--error');
  expect(scan).toContain('--config p/typescript');
  expect(scan).toContain('--config p/security-audit');
  expect(scan).toContain('--config p/github-actions');
});

test('CodeQL scans the whole repo on PRs, and only other runs fail on a stale exception', () => {
  const codeql = jobBlocks().get('codeql') ?? '';
  expect(codeql).toContain("CODEQL_ACTION_DIFF_INFORMED_QUERIES: 'false'");
  expect(codeql).toContain(
    "node scripts/check-sarif.ts ${{ github.event_name != 'pull_request' && '--fail-on-stale' || '' }} .github/code-scanning-exceptions.json codeql-results/*.sarif",
  );
});

test('merge groups skip the image SARIF upload but keep the gate and artifact', () => {
  const yaml = parseDocument(ci);
  expect(yaml.errors).toEqual([]);
  expect(yaml.getIn(['jobs', 'image', 'if'])).toBe(
    "github.event_name != 'pull_request' || needs.select.outputs.mode == 'full'",
  );
  const steps = yaml.getIn(['jobs', 'image', 'steps']);
  if (!isSeq(steps)) throw new Error('Missing image steps');
  const step = (action: string) => {
    const found = steps.items.find((item) => {
      if (!isMap(item)) return false;
      const uses = item.get('uses');
      return typeof uses === 'string' && uses.split('@')[0] === action;
    });
    if (!isMap(found)) throw new Error('Missing image step');
    return found;
  };
  expect(step('./.github/actions/gate-image').has('if')).toBe(false);
  expect(step('actions/upload-artifact').has('if')).toBe(false);
  expect(step('github/codeql-action/upload-sarif').get('if')).toBe(
    "always() && github.event_name != 'merge_group'",
  );
});

test('the committed exceptions file is valid', () => {
  expect(() =>
    readExceptions(
      readFileSync('.github/code-scanning-exceptions.json', 'utf8'),
    ),
  ).not.toThrow();
});
