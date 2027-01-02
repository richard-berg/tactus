// Like the other pre-push checks these executable-stub tests run on Linux.
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, onTestFinished, test } from 'vitest';

const script = fileURLToPath(new URL('./infra-check.ts', import.meta.url));
const fakeTofu = `#!/bin/sh
set -eu
echo invoked >&2
case "$*" in
  "fmt -check -recursive") [ ! -f unformatted.tf ] ;;
  "init -backend=false -lockfile=readonly -input=false") case "$PWD" in */staging-ci) ;; *) [ -f .terraform.lock.hcl ] ;; esac ;;
  validate) [ ! -f invalid.tf ] ;;
  test)
    [ -f tests/check.tftest.hcl ]
    [ ! -f tests/failing.tftest.hcl ] || exit 1
    if [ -f tests/grants.tftest.hcl ]; then /bin/cat tests/grants.tftest.hcl; fi
    if [ -f inspect.tf ]; then /bin/cat inspect.tf ../../environments.json; echo; fi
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
  mkdirSync(infra);
  writeFileSync(
    join(infra, 'environments.json'),
    JSON.stringify({ staging: {}, production: {} }),
  );
  for (const key of [
    'modules/alerts',
    'modules/backups',
    'modules/ses',
    'modules/gcp-bootstrap',
    'modules/gcp-env',
    'modules/gcp-runtime',
    'modules/import-iam',
    'modules/preview',
    'modules/cloudflare-zone',
    'modules/r2',
    'roots/bootstrap-staging',
    'roots/bootstrap-production',
    'roots/cloudflare',
    'roots/staging',
    'roots/staging-ci',
    'roots/production',
  ]) {
    const dir = join(infra, key);
    mkdirSync(dir, { recursive: true });
    if (key !== 'roots/staging-ci')
      copyFileSync(
        join('infra', key, '.terraform.lock.hcl'),
        join(dir, '.terraform.lock.hcl'),
      );
    if (key !== 'roots/cloudflare') {
      mkdirSync(join(dir, 'tests'));
      writeFileSync(
        join(dir, 'tests/check.tftest.hcl'),
        key === 'roots/staging-ci'
          ? 'run "check" {\n  command = plan\n}\n'
          : 'mock_provider "' +
              (key.includes('cloudflare') ||
              key === 'modules/ses' ||
              key === 'modules/r2'
                ? 'cloudflare'
                : 'google') +
              '" {}\n' +
              (key === 'modules/ses' ? 'mock_provider "aws" {}\n' : '') +
              (key === 'roots/staging' || key === 'roots/production'
                ? 'mock_provider "random" {}\n'
                : '') +
              'run "check" {\n  command = plan\n}\n',
      );
    }
  }
  const install = () => {
    writeFileSync(join(bin, 'tofu'), fakeTofu, { mode: 0o755 });
  };
  const run = (mirror?: string) =>
    spawnSync(process.execPath, [script], {
      cwd,
      encoding: 'utf8',
      env: { PATH: bin, TMPDIR: cwd, INFRA_PROVIDER_MIRROR: mirror },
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
    'mock',
    'mock',
    'mock',
    'mock',
    'mock',
    'mock',
    'mock',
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

test.each([
  '',
  'modules',
  'roots',
  'modules/gcp-bootstrap/tests',
  'roots/staging/.terraform.lock.hcl',
  'roots/bootstrap-staging/tests/check.tftest.hcl',
])(
  'rejects linked infrastructure paths before any CLI invocation (%s)',
  (path) => {
    const { infra, install, run } = fixture();
    install();
    const original = join(infra, path);
    renameSync(original, original + '-real');
    symlinkSync(original + '-real', original);
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Expected');
    expect(result.stderr).not.toContain('invoked');
  },
);

test.each([
  '#\u2028run "fake" { command = plan }',
  '/*\nrun "fake" {\n  command = plan\n}\n*/',
  'variables {\n  x = <<-HCL\nrun "fake" {\n  command = plan\n}\nHCL\n}',
])(
  'requires a real plan before comments or embedded examples (%s)',
  (example) => {
    const { infra, install, run } = fixture();
    install();
    writeFileSync(
      join(infra, 'modules/gcp-bootstrap/tests/check.tftest.hcl'),
      'mock_provider "google" {}\n' + example + '\n',
    );
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('plan-only runs');
    expect(result.stderr).not.toContain('invoked');
  },
);

test.each([
  'alias = "secondary"',
  'provider = google.secondary',
  'providers = {}',
  'configuration_aliases = [google.secondary]',
])('rejects non-default bindings before initialization (%s)', (binding) => {
  const { infra, install, run } = fixture();
  install();
  writeFileSync(join(infra, 'modules/gcp-bootstrap/extra.tf'), binding);
  const result = run();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('default provider bindings');
  expect(result.stderr).not.toContain('invoked');
});

test.each(['ancestor', 'directory', 'file'])(
  'checks linked mirror paths before formatting (%s)',
  (part) => {
    const { infra, install, run } = fixture();
    install();
    const root = join(infra, '..', 'providers');
    const mirror = join(root, 'mirror');
    mkdirSync(mirror, { recursive: true });
    const file = join(mirror, 'plugin');
    writeFileSync(file, 'fixture');
    const path =
      part === 'ancestor' ? root : part === 'directory' ? mirror : file;
    renameSync(path, path + '-real');
    symlinkSync(path + '-real', path);
    const result = run(mirror);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Expected');
    expect(result.stderr).not.toContain('invoked');
  },
);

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
  'extra.TFTEST.hcl.backup',
  'extra.tf.json',
  'extra.tofu',
  'extra.TOFU.JSON',
])(
  'rejects misplaced tests and unsupported configuration before running them (%s)',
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

test('each bootstrap mock follows its recorded number without rewriting the checkout', () => {
  const { infra, install, run } = fixture();
  install();
  const inventory = join(infra, 'environments.json');
  const roots = ['staging', 'production'].map((name) => {
    const relative = join(
      'roots',
      'bootstrap-' + name,
      'tests',
      'grants.tftest.hcl',
    );
    const source = readFileSync(join('infra', relative), 'utf8');
    const path = join(infra, relative);
    writeFileSync(path, source);
    return { path, source };
  });
  for (const production of [undefined, '222222222222']) {
    const contents = JSON.stringify({
      staging: { projectNumber: '111111111111' },
      production: { projectNumber: production },
    });
    writeFileSync(inventory, contents);
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    for (const [index, { path, source }] of roots.entries()) {
      const expected =
        index === 0 ? '111111111111' : (production ?? '123456789012');
      expect(result.stdout).toContain(
        source.replaceAll('123456789012', expected),
      );
      expect(readFileSync(path, 'utf8')).toBe(source);
    }
    expect(readFileSync(inventory, 'utf8')).toBe(contents);
  }
});

test('invalid project numbers cannot inject HCL into a mock', () => {
  const { infra, install, run } = fixture();
  install();
  writeFileSync(
    join(infra, 'environments.json'),
    JSON.stringify({
      staging: { projectNumber: '123"\n#' },
      production: {},
    }),
  );
  const result = run();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(
    'Expected a positive decimal project number.',
  );
  expect(result.stdout).not.toContain('mock');
});

test.each([
  '',
  'mock_provider "cloudflare" {}',
  'mock_provider "random" { alias = "other" }',
  'mock_provider "random" {}\nprovider "random" {}',
])('deployment plans require both default mocks (%s)', (extra) => {
  const { infra, install, run } = fixture();
  install();
  writeFileSync(
    join(infra, 'roots/staging/tests/check.tftest.hcl'),
    'mock_provider "google" {}\n' +
      extra +
      '\nrun "check" {\n  command = plan\n}\n',
  );
  const result = run();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('plan-only runs');
  expect(result.stderr).not.toContain('invoked');
});

test.each([
  '',
  'mock_provider "google" {}',
  'mock_provider "aws" { alias = "other" }',
  'mock_provider "aws" {}\nprovider "aws" {}',
])('SES plans require both default mocks (%s)', (extra) => {
  const { infra, install, run } = fixture();
  install();
  writeFileSync(
    join(infra, 'modules/ses/tests/check.tftest.hcl'),
    'mock_provider "cloudflare" {}\n' +
      extra +
      '\nrun "check" {\n  command = plan\n}\n',
  );
  const result = run();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('plan-only runs');
  expect(result.stderr).not.toContain('invoked');
});

test('the SES names fixture cannot replace its mock suite', () => {
  const { infra, install, run } = fixture();
  install();
  const suite = join(infra, 'modules/ses/tests');
  renameSync(join(suite, 'check.tftest.hcl'), join(suite, 'names.golden.json'));
  const result = run();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('Empty mock test directory');
  expect(result.stderr).not.toContain('invoked');
});

test('R2 plans require the Cloudflare mock even before rollout', () => {
  const { infra, install, run } = fixture();
  install();
  writeFileSync(
    join(infra, 'modules/r2/tests/check.tftest.hcl'),
    'mock_provider "google" {}\nrun "check" {\n  command = plan\n}\n',
  );
  const result = run();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('plan-only runs');
  expect(result.stderr).not.toContain('invoked');
});

test('only import IAM receives the fixture project numbers', () => {
  const { infra, install, run } = fixture();
  install();
  const path = join(infra, 'environments.json');
  const projects = {
    staging: { projectId: 'example-staging' },
    production: { projectId: 'example' },
  };
  const contents = JSON.stringify(projects);
  writeFileSync(path, contents);
  for (const key of [
    'modules/import-iam',
    'modules/gcp-env',
    'modules/preview',
  ]) {
    writeFileSync(join(infra, key, 'inspect.tf'), '# ' + key + ' ');
  }
  const result = run();
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain('# modules/gcp-env ' + contents);
  expect(result.stdout).toContain('# modules/preview ' + contents);
  expect(result.stdout).toContain(
    '# modules/import-iam ' +
      JSON.stringify({
        staging: { ...projects.staging, projectNumber: '111111111111' },
        production: { ...projects.production, projectNumber: '222222222222' },
      }),
  );
  expect(readFileSync(path, 'utf8')).toBe(contents);
});
