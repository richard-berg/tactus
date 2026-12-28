import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { isMap, parseDocument } from 'yaml';

const ci = parseDocument(readFileSync('.github/workflows/ci.yml', 'utf8'));
function mapping(...path: string[]): unknown {
  const node = ci.getIn(path);
  if (!isMap(node)) throw new Error('Missing CI mapping');
  return node.toJSON();
}
function matches(pattern: RegExp): unknown {
  return expect.stringMatching(pattern);
}

const infra = mapping('jobs', 'infra');

test('infra runs for every PR, merge group, and push to main without cloud credentials', () => {
  expect(ci.errors).toEqual([]);
  expect(mapping('on')).toEqual({
    pull_request: null,
    merge_group: { types: ['checks_requested'] },
    push: { branches: ['main'] },
  });
  expect(mapping('permissions')).toEqual({ contents: 'read' });
  expect(JSON.stringify([ci.get('env'), infra])).not.toMatch(
    /secrets\s*[.[]|id-token/i,
  );
});

test('infra installs the pinned CLI and propagates checker failures', () => {
  // Match the complete job so conditions and continue-on-error cannot silently bypass the check.
  expect(infra).toEqual({
    'runs-on': 'ubuntu-latest',
    'timeout-minutes': 15,
    steps: [
      {
        uses: matches(/^actions\/checkout@[0-9a-f]{40}$/),
        with: { 'persist-credentials': false },
      },
      {
        uses: matches(/^actions\/setup-node@[0-9a-f]{40}$/),
        with: { 'node-version-file': '.nvmrc', 'package-manager-cache': false },
      },
      {
        uses: matches(/^opentofu\/setup-opentofu@[0-9a-f]{40}$/),
        with: {
          tofu_version_file: 'infra/.opentofu-version',
          tofu_wrapper: false,
          checksums: matches(/^[0-9a-f]{64}$/),
        },
      },
      { run: 'node scripts/infra-check.ts' },
    ],
  });
});
