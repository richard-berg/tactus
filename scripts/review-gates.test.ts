// Keep the data classes on the PR and the task form in sync (ADR-017).
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

import { CROSS_TENANT_EXEMPT } from '../apps/api/src/cross-tenant/exemptions.ts';

test('the cross-tenant exemptions stay within the reviewed global operations', () => {
  expect(Object.keys(CROSS_TENANT_EXEMPT).sort()).toEqual([
    'deletePasskey',
    'finishPasskeyRegistration',
    'finishPasskeySignIn',
    'getHealth',
    'getSession',
    'listMyOrgs',
    'listPasskeys',
    'requestEmailCode',
    'signOut',
    'startPasskeyRegistration',
    'startPasskeySignIn',
    'verifyEmailCode',
  ]);
});

const template = readFileSync('.github/pull_request_template.md', 'utf8');

function templateChecklist(heading: string): string[] {
  const items: string[] = [];
  let inSection = false;
  for (const line of template.split(/\r?\n/)) {
    if (line.startsWith('## ')) inSection = line.startsWith(`## ${heading}`);
    const item = /^- \[ \] (.*)$/.exec(line)?.[1];
    if (inSection && item !== undefined) items.push(item);
  }
  return items;
}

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

test('review guidance links contributors to the independent review requirement', () => {
  const readme = readFileSync('README.md', 'utf8');
  const agents = readFileSync('AGENTS.md', 'utf8');
  const design = readFileSync('docs/technical-design.md', 'utf8');
  expect(readme).toContain('(AGENTS.md)');
  expect(agents).toContain('(docs/technical-design.md)');
  expect(agents).toContain('independent review of the exact revision');
  expect(design).toMatch(
    /## ADR-020 [^\n]+[\s\S]*?\*\*Definition of Done:\*\*[\s\S]*?independent review and merges on the verified revision/,
  );
});

test('development guides document the full pre-push verification command', () => {
  for (const file of ['README.md', 'AGENTS.md', '.devcontainer/README.md']) {
    expect(readFileSync(file, 'utf8'), file).toContain('`pnpm verify --all`');
  }
});
