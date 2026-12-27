// Like the other pre-push checks these executable-stub tests run on Linux.
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, onTestFinished, test } from 'vitest';

const script = fileURLToPath(new URL('./infra-check.ts', import.meta.url));
const fakeTofu = `#!/bin/sh
set -eu
case "$*" in
  "fmt -check -recursive") [ ! -f unformatted.tf ] ;;
  "init -backend=false -lockfile=readonly -input=false") [ -f .terraform.lock.hcl ] ;;
  validate) [ ! -f invalid.tf ] ;;
  test)
    [ -f tests/check.tftest.hcl ]
    [ ! -f tests/failing.tftest.hcl ] || exit 1
    echo mock
    ;;
  *) exit 64 ;;
esac
`;

function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), 'infra-test-'));
  onTestFinished(() => {
    rmSync(cwd, { recursive: true, force: true });
  });
  const bin = join(cwd, 'bin');
  const infra = join(cwd, 'infra');
  mkdirSync(bin);
  for (const key of [
    'modules/gcp-bootstrap',
    'modules/cloudflare-zone',
    'roots/bootstrap-staging',
    'roots/bootstrap-production',
    'roots/cloudflare',
    'roots/staging',
    'roots/production',
  ]) {
    const dir = join(infra, key);
    mkdirSync(dir, { recursive: true });
    copyFileSync(
      join('infra', key, '.terraform.lock.hcl'),
      join(dir, '.terraform.lock.hcl'),
    );
    if (key.includes('bootstrap') || key.startsWith('modules/')) {
      mkdirSync(join(dir, 'tests'));
      writeFileSync(
        join(dir, 'tests/check.tftest.hcl'),
        'mock_provider "' +
          (key.includes('cloudflare') ? 'cloudflare' : 'google') +
          '" {}\nrun "check" {\n  command = plan\n}\n',
      );
    }
  }
  const install = () => {
    writeFileSync(join(bin, 'tofu'), fakeTofu, { mode: 0o755 });
  };
  const run = () =>
    spawnSync(process.execPath, [script], {
      cwd,
      encoding: 'utf8',
      env: { PATH: bin, TMPDIR: cwd },
    });
  return { install, infra, run };
}

test('missing tofu is a hard failure even with all inputs present', () => {
  const { run } = fixture();
  const result = run();
  expect(result.status).toBe(1);
  expect(result.stderr).toBe('OpenTofu (tofu) is required on PATH.\n');
});

test('initializes without a backend, validates and runs every mock suite', () => {
  const { run, install } = fixture();
  install();
  const result = run();
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim().split('\n')).toEqual([
    'mock',
    'mock',
    'mock',
    'mock',
  ]);
});

test.each([
  ['format', 'unformatted.tf', 'locals { enabled=true }'],
  ['validation', 'roots/production/invalid.tf', 'invalid'],
  [
    'assertion',
    'modules/cloudflare-zone/tests/failing.tftest.hcl',
    'mock_provider "cloudflare" {}\nrun "fails" {\n  command = plan\n  assert { condition = false }\n}\n',
  ],
])(
  'propagates a failed %s without rewriting the input',
  (_reason, file, contents) => {
    const { infra, install, run } = fixture();
    install();
    writeFileSync(join(infra, file), contents);
    expect(run().status).toBe(1);
    expect(readFileSync(join(infra, file), 'utf8')).toBe(contents);
  },
);

test('a single missing platform hash fails even if many remain', () => {
  const { infra, install, run } = fixture();
  install();
  const lock = join(infra, 'roots/production/.terraform.lock.hcl');
  const contents = readFileSync(lock, 'utf8');
  const incomplete = contents.replace(/"h1:[^"]+",/, '');
  expect(incomplete).not.toEqual(contents);
  writeFileSync(lock, incomplete);
  const result = run();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('reviewed multi-platform provider lock');
});

test('refuses a test that defaults to apply before invoking it', () => {
  const { infra, install, run } = fixture();
  install();
  writeFileSync(
    join(infra, 'modules/gcp-bootstrap/tests/check.tftest.hcl'),
    'mock_provider "google" {}\nrun "unsafe" {}\n',
  );
  const result = run();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('plan-only runs');
});

test.each([
  'extra.tftest.hcl',
  'extra.tofutest.hcl',
  'extra.tftest.json',
  'extra.tofutest.json',
])(
  'rejects a test discovered outside tests/ before running it (%s)',
  (name) => {
    const { infra, install, run } = fixture();
    install();
    writeFileSync(
      join(infra, 'roots/bootstrap-production', name),
      'mock_provider "google" {}\nrun "unsafe" {}\n',
    );
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stdout).not.toContain('mock');
    expect(result.stderr).toContain('tests under tests/');
  },
);

test.each([
  'mock_provider "cloudflare" {}',
  'mock_provider "google" { alias = "other" }',
  'mock_provider "google" {}\nprovider "google" {}',
  'mock_provider "google" {}\nrun"other" {}',
])(
  'rejects unmatched providers and overrides before testing (%s)',
  (declarations) => {
    const { infra, install, run } = fixture();
    install();
    writeFileSync(
      join(infra, 'roots/bootstrap-production/tests/check.tftest.hcl'),
      declarations + '\nrun "check" {\n  command = plan\n}\n',
    );
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stdout).not.toContain('mock');
    expect(result.stderr).toContain('plan-only runs');
  },
);
