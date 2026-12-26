import { spawnSync } from 'node:child_process';
import {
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
import { checkInfra, hasRequiredHashCounts } from './infra-check.ts';

const script = fileURLToPath(new URL('./infra-check.ts', import.meta.url));

// The only executable on the fixture PATH is this stub. Reject unexpected
// commands, even when the fixture has no configuration yet.
const fakeTofu = `#!/bin/sh
set -eu
case "$*" in
  "fmt -check -recursive")
    if [ -f modules/example/main.tf ]; then
      read -r line < modules/example/main.tf
      [ "$line" = 'locals { enabled = true }' ] || exit 3
    fi
    ;;
  "fmt -recursive")
    printf '%s\\n' 'locals { enabled = true }' > modules/example/main.tf
    ;;
  test)
    [ -f tests/example.tftest.hcl ] || exit 2
    echo 'Mock assertion failed' >&2
    exit 1
    ;;
  *) exit 64 ;;
esac
`;

function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), 'infra-check-'));
  onTestFinished(() => {
    rmSync(cwd, { recursive: true, force: true });
  });
  const infra = join(cwd, 'infra');
  const bin = join(cwd, 'bin');
  mkdirSync(infra);
  mkdirSync(bin);
  const env = { PATH: bin };
  const cli = () =>
    spawnSync(process.execPath, [script], { cwd, env, encoding: 'utf8' });
  const installStub = () => {
    writeFileSync(join(bin, 'tofu'), fakeTofu, { mode: 0o755 });
  };
  return { infra, env, cli, installStub };
}

test('missing tofu fails with a literal message even before the skeleton lands', () => {
  const { cli } = fixture();
  const result = cli();
  expect(result.status).toBe(1);
  expect(result.stderr).toBe('OpenTofu (tofu) is required on PATH.\n');
});

test('an empty skeleton reports exactly what ran', () => {
  const { cli, installStub } = fixture();
  installStub();
  const result = cli();
  expect(result.status).toBe(0);
  expect(result.stdout).toContain(
    'Formatting passed. No infrastructure roots or modules found.',
  );
  expect(result.stdout).toContain('mock tests remain pending');
});

test('recursive format errors fail the CLI without modifying the file', () => {
  const { infra, env, cli, installStub } = fixture();
  installStub();
  const directory = join(infra, 'modules', 'example');
  mkdirSync(directory, { recursive: true });
  const file = join(directory, 'main.tf');
  const unformatted = 'locals { enabled=true }\n';
  writeFileSync(file, unformatted);
  const result = cli();
  expect(result.status).toBe(1);
  expect(result.stderr).toBe(
    'OpenTofu formatting failed. Run tofu fmt -recursive infra.\n',
  );
  expect(readFileSync(file, 'utf8')).toBe(unformatted);

  const fix = spawnSync('tofu', ['fmt', '-recursive'], { cwd: infra, env });
  expect(fix.status).toBe(0);
  expect(readFileSync(file, 'utf8')).toBe('locals { enabled = true }\n');
  expect(cli().status).toBe(0);
});

test('a root without a lock fails without generating one', () => {
  const { infra, cli, installStub } = fixture();
  installStub();
  const root = join(infra, 'roots', 'example');
  mkdirSync(root, { recursive: true });
  const result = cli();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('missing a regular .terraform.lock.hcl file');
  expect(() => readFileSync(join(root, '.terraform.lock.hcl'))).toThrow();
});

test('an extra hash for one provider cannot cover another provider missing a hash', () => {
  // Exercise the threshold without inventing provider checksums.
  expect(hasRequiredHashCounts([4, 2])).toBe(false);
  expect(hasRequiredHashCounts([2, 4])).toBe(false);
  expect(hasRequiredHashCounts([3, 3])).toBe(true);
});

test.each([
  ['no provider entries', '# No providers yet'],
  ['missing hash list', 'provider "registry.opentofu.org/hashicorp/random" {}'],
  [
    'empty hash list',
    'provider "registry.opentofu.org/hashicorp/random" {\n  hashes = []\n}',
  ],
])('incomplete provider lock fails the CLI with %s', (_reason, contents) => {
  const { infra, cli, installStub } = fixture();
  installStub();
  const root = join(infra, 'roots', 'example');
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, '.terraform.lock.hcl'), contents);
  const result = cli();
  expect(result.status).toBe(1);
  expect(result.stderr).toBe(
    'Incomplete provider lock. Each provider needs at least three distinct h1 hashes.\n',
  );
});

test('a failed mock assertion fails the check in the module with tests', () => {
  const { infra, env, installStub } = fixture();
  installStub();
  const directory = join(infra, 'modules', 'example');
  mkdirSync(join(directory, 'tests'), { recursive: true });
  writeFileSync(
    join(directory, 'tests', 'example.tftest.hcl'),
    '# Fixture for the stub only\n',
  );
  mkdirSync(join(infra, 'modules', 'untested'));
  const calls: string[] = [];
  const result = checkInfra(infra, env.PATH, (cwd) => {
    calls.push(cwd);
    const mock = spawnSync('tofu', ['test'], { cwd, env, encoding: 'utf8' });
    expect(mock.stderr).toBe('Mock assertion failed\n');
    expect(mock.status).toBe(1);
    return mock.status;
  });
  expect(calls).toEqual([directory]);
  expect(result).toEqual({ ok: false, message: 'OpenTofu mock tests failed.' });
});
