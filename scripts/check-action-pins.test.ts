import { expect, test } from 'vitest';
import { findUnpinned } from './check-action-pins.js';

const SHA = '3d3c42e5aac5ba805825da76410c181273ba90b1';

test('accepts actions pinned to a full SHA, with or without quotes and comments', () => {
  const yaml = [
    'steps:',
    `  - uses: actions/checkout@${SHA} # v7.0.1`,
    `  - uses: "pnpm/action-setup@${SHA}"`,
    `    uses: 'owner/repo/path@${SHA}'`,
    `    uses: owner/repo/.github/workflows/x.yml@${SHA}`,
  ].join('\n');
  expect(findUnpinned(yaml)).toEqual([]);
});

test('exempts local actions', () => {
  expect(findUnpinned('  - uses: ./.github/actions/setup')).toEqual([]);
});

test('flags tags, branches, short SHAs, and missing refs with their line numbers', () => {
  const yaml = [
    'steps:',
    '  - uses: actions/checkout@v4',
    '  - uses: actions/setup-node@main # v7',
    `  - uses: pnpm/action-setup@${SHA.slice(0, 7)}`,
    '  - uses: owner/repo',
    `  - uses: owner/repo@${SHA.toUpperCase()}`,
    '  - uses: docker://alpine:3',
  ].join('\r\n');
  expect(findUnpinned(yaml)).toEqual([
    { line: 2, ref: 'actions/checkout@v4' },
    { line: 3, ref: 'actions/setup-node@main' },
    { line: 4, ref: `pnpm/action-setup@${SHA.slice(0, 7)}` },
    { line: 5, ref: 'owner/repo' },
    { line: 6, ref: `owner/repo@${SHA.toUpperCase()}` },
    { line: 7, ref: 'docker://alpine:3' },
  ]);
});
