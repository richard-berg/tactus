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

test('flags a local action outside the folders this check reads', () => {
  const refs = [
    './tools/setup',
    './.github/actions/../../tools/setup',
    './.github/actions-other/setup',
  ];
  expect(
    findUnpinned(refs.map((ref) => `  - uses: ${ref}`).join('\n')),
  ).toEqual(refs.map((ref, i) => ({ line: i + 1, ref })));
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

test('flags an *_IMAGE env value without a full digest, with its line number', () => {
  const digest = `sha256:${'a'.repeat(64)}`;
  const yaml = [
    'env:',
    `  SYFT_IMAGE: anchore/syft:v1.0.0@${digest}`,
    `  QUOTED_IMAGE: 'x/y:1@${digest}' # comment`,
    '  TAG_IMAGE: x/y:1',
    `  SHORT_IMAGE: x/y:1@${digest.slice(0, 20)}`,
    '  env: { FOO_IMAGE: x/y:1 }',
    '# OLD_IMAGE: x/y:1',
    'run: docker run "$SYFT_IMAGE" sbom:/w/sbom.json',
  ].join('\n');
  expect(findUnpinned(yaml).map((u) => u.line)).toEqual([4, 5, 6]);
});
