// Keep the data classes on the PR and the task form in sync (ADR-017).
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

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
