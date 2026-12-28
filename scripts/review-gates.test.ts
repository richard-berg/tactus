// Guards CODEOWNERS and the PR template (ADR-020, ADR-021) against drift.
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const OPERATOR = '@richard-berg';
const codeowners = readFileSync('.github/CODEOWNERS', 'utf8');
const template = readFileSync('.github/pull_request_template.md', 'utf8');
const design = readFileSync('docs/technical-design.md', 'utf8');

function stripLinks(markdown: string): string {
  return markdown.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
}

function owners(): Map<string, string[]> {
  const rules = new Map<string, string[]>();
  for (const line of codeowners.split(/\r?\n/)) {
    const [pattern, ...names] = line.replace(/#.*/, '').trim().split(/\s+/);
    if (pattern) rules.set(pattern, names);
  }
  return rules;
}

function templateChecklist(heading: string): string[] {
  const items: string[] = [];
  let inSection = false;
  for (const line of template.split(/\r?\n/)) {
    if (line.startsWith('## ')) inSection = line.startsWith(`## ${heading}`);
    const item = /^- \[ \] (.*)$/.exec(line)?.[1];
    if (inSection && item !== undefined) items.push(stripLinks(item));
  }
  return items;
}

test.each([
  '/.github/',
  '/infra/',
  '/scripts/',
  '/packages/db/migrations/',
  '/apps/api/src/auth/',
  '/apps/api/src/security-headers.ts',
  '/apps/api/src/csrf.ts',
  '/apps/web/security-headers.ts',
  '/packages/audience/',
  '/eslint.config.js',
  '/eslint.hard-rules.config.js',
  '/tooling/eslint-plugin-tactus/',
  '/pnpm-workspace.yaml',
  '/renovate.json',
  '/Dockerfile',
  '/.dockerignore',
  '/.grype.yaml',
  '/AGENTS.md',
  '/.agents/',
  '/.claude/',
  '/.pi/',
  '/.devcontainer/',
])('CODEOWNERS gives %s to the operator', (path) => {
  expect(owners().get(path)).toEqual([OPERATOR]);
});

test('the Pi guard protects every CODEOWNERS path (builds land without a person reading them)', () => {
  const guard = readFileSync('.pi/extensions/guard/rules.ts', 'utf8');
  for (const pattern of owners().keys()) {
    if (pattern === '/packages/db/migrations/') continue; // the guard refuses landed files outright
    expect(guard, pattern).toContain(`'${pattern.replace(/^\//, '')}'`);
  }
});

test('CODEOWNERS names no one but the operator', () => {
  for (const names of owners().values()) expect(names).toEqual([OPERATOR]);
});

test('the PR template lists the ADR-020 Definition of Done, in order', () => {
  const block =
    /^ {2}- \*\*Definition of Done:\*\*\r?\n((?: {4}- .*\r?\n)+)/m.exec(
      design,
    )?.[1];
  const adr = (block ?? '')
    .split(/\r?\n/)
    .map((line) => /^ {4}- (.*)$/.exec(line)?.[1])
    .filter((item) => item !== undefined)
    .map(stripLinks);
  expect(adr.length).toBeGreaterThan(0);
  // The template may append a note, e.g. "(Operator only.)".
  const items = templateChecklist('Definition of Done');
  expect(items.map((item, i) => item.slice(0, adr[i]?.length))).toEqual(adr);
});

test('the PR template offers the same data classes as the task form', () => {
  const form = readFileSync('.github/ISSUE_TEMPLATE/task.yml', 'utf8');
  const options = /id: data-classes[\s\S]*?options:\r?\n((?:\s+- .*\r?\n)+)/
    .exec(form)?.[1]
    ?.split(/\r?\n/)
    .map((line) => /^\s+- (\S+)/.exec(line)?.[1])
    .filter((item) => item !== undefined);
  expect(options).toEqual(['none', 'directory', 'personal', 'sensitive']);
  expect(templateChecklist('Data classes touched')).toEqual(options);
});

test('the PR template has the required sections', () => {
  expect(template).toMatch(/^Closes #/m);
  for (const heading of [
    'Definition of Done',
    'New dependencies and justification',
    'Data classes touched',
    'Screenshots',
  ]) {
    expect(template).toMatch(new RegExp(`^## ${heading}`, 'm'));
  }
});
