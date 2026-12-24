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

test('accepts a digest-pinned docker:// image and flags one without a full digest', () => {
  const digest = `sha256:${'a'.repeat(64)}`;
  const yaml = [
    `  - uses: docker://semgrep/semgrep:1@${digest}`,
    '  - uses: docker://alpine:3',
    `  - uses: docker://semgrep/semgrep:1@${digest.slice(0, 20)}`,
  ].join('\n');
  expect(findUnpinned(yaml)).toEqual([
    { line: 2, ref: 'docker://alpine:3' },
    { line: 3, ref: `docker://semgrep/semgrep:1@${digest.slice(0, 20)}` },
  ]);
});

test('flags container, image, and *_IMAGE values without a full digest', () => {
  const digest = `sha256:${'a'.repeat(64)}`;
  const yaml = [
    'jobs:',
    '  short:',
    '    container: node:26',
    '  flow:',
    '    container: { image: node:26 }',
    '  long:',
    '    container:',
    '      image: node:26',
    '    services: { pg: { image: postgres:17 } }',
    '    env: { FOO_IMAGE: x/y:1 }',
    '  pinned:',
    `    container: node:26@${digest}`,
    `    container: { image: node:26@${digest} }`,
    `    services: { pg: { image: postgres:17@${digest} } }`,
    `    env: { FOO_IMAGE: x/y:1@${digest} }`,
    '# container: commented:out',
    '# env: { OLD_IMAGE: x/y:1 }',
  ].join('\n');
  expect(findUnpinned(yaml)).toEqual([
    { line: 3, ref: 'node:26' },
    { line: 5, ref: 'node:26' },
    { line: 8, ref: 'node:26' },
    { line: 9, ref: 'postgres:17' },
    { line: 10, ref: 'x/y:1' },
  ]);
});

test.each([
  ['a flow-style step', '- { uses: some/action@main }', 'some/action@main'],
  ['a quoted uses key', '- "uses": some/action@main', 'some/action@main'],
  ['a quoted container key', '"container": node:26', 'node:26'],
  ['a space before the colon', 'image : node:26', 'node:26'],
  ['a value on the next line', 'image:\n  node:26', 'node:26'],
  ['a container on the next line', 'container:\n  node:26', 'node:26'],
  ['a block scalar', 'image: >-\n  node:26', '>-'],
])('flags an unpinned ref in %s', (_name, yaml, ref) => {
  expect(findUnpinned(yaml)).toEqual([{ line: 1, ref }]);
});

test('accepts pinned refs in the same forms', () => {
  const digest = `sha256:${'a'.repeat(64)}`;
  const yaml = [
    `- { uses: some/action@${'b'.repeat(40)} }`,
    `"container": node:26@${digest}`,
    'image:',
    `  'node:26@${digest}'`,
    'container: {',
    `  image: node:26@${digest} }`,
  ].join('\n');
  expect(findUnpinned(yaml)).toEqual([]);
});

test('does not mistake a job named image for an unpinned container image', () => {
  const yaml = [
    'jobs:',
    '  image:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    `      - uses: actions/checkout@${SHA}`,
  ].join('\n');
  expect(findUnpinned(yaml)).toEqual([]);
});
