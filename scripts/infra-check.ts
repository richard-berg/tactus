// Invoke with Node 26 from the repository root. No backend access, state or
// provider credentials. In a disconnected guest, supply a signed local mirror
// via INFRA_PROVIDER_MIRROR. The same committed package locks apply either way.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

// h1 hashes have no platform labels. Counting them would allow a required
// platform to disappear unnoticed. Compare the entire signed-provider lock
// generated for linux_amd64, darwin_arm64 and windows_amd64 (infra/README.md).
const google =
  'f8b1c001549446dc22823b1de4ad31aa2eff479b01c4091360ea13d01fdc28f5';
const cloudflare =
  '3dc1ca03b466f50eff15ae4f55e23135a0ea19ea46fe333a4fb51a9aeb6c6f0d';
const deployment =
  '4f217ae91d48c265b3aff24a6287be40cc85ae05d3aee6b3a4f17b6e78a9a607';
const locks = new Map([
  ['modules/gcp-bootstrap', google],
  ['modules/cloudflare-zone', cloudflare],
  ['roots/bootstrap-production', google],
  ['roots/bootstrap-staging', google],
  ['roots/cloudflare', cloudflare],
  ['roots/production', deployment],
  ['roots/staging', deployment],
]);

function readRegular(path: string): string {
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    if (!fstatSync(fd).isFile())
      throw new Error('Expected a regular OpenTofu input.');
    return readFileSync(fd, 'utf8').replaceAll('\r\n', '\n');
  } finally {
    closeSync(fd);
  }
}

function components() {
  const found: string[] = [];
  for (const kind of ['roots', 'modules']) {
    for (const entry of readdirSync(join('infra', kind), {
      withFileTypes: true,
    })) {
      if (entry.isSymbolicLink())
        throw new Error('Unexpected OpenTofu component link.');
      if (entry.isDirectory()) found.push(kind + '/' + entry.name);
    }
  }
  if (found.length !== locks.size || !found.every((key) => locks.has(key))) {
    throw new Error('Review the expected roots, modules and provider locks.');
  }
  return found;
}

function check() {
  const home = mkdtempSync(join(tmpdir(), 'infra-check-'));
  try {
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH ?? '',
      HOME: home,
      TMPDIR: home,
      CHECKPOINT_DISABLE: '1',
      TF_IN_AUTOMATION: '1',
      TF_INPUT: '0',
    };
    const mirror = process.env.INFRA_PROVIDER_MIRROR;
    if (mirror) {
      if (!isAbsolute(mirror) || /["$%\\\r\n]/.test(mirror))
        throw new Error('Expected an absolute provider mirror path.');
      env.TF_CLI_CONFIG_FILE = join(home, 'tofu.rc');
      writeFileSync(
        env.TF_CLI_CONFIG_FILE,
        'provider_installation {\n filesystem_mirror {\n path = ' +
          JSON.stringify(mirror) +
          '\n }\n}\n',
      );
    }
    function tofu(cwd: string, ...args: string[]) {
      const result = spawnSync('tofu', args, { cwd, env, stdio: 'inherit' });
      if (
        result.error &&
        'code' in result.error &&
        result.error.code === 'ENOENT'
      ) {
        throw new Error('OpenTofu (tofu) is required on PATH.');
      }
      if (result.error || result.status !== 0)
        throw new Error('OpenTofu check failed.');
    }

    tofu('infra', 'fmt', '-check', '-recursive');
    for (const key of components()) {
      const dir = join('infra', key);
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (
          entry.isSymbolicLink() ||
          /\.(?:tftest|tofutest)\.|\.(?:tf\.json|tofu(?:\.json)?)$/i.test(
            entry.name,
          )
        ) {
          throw new Error(
            'Only native configuration files and tests under tests/ are supported.',
          );
        }
      }
      const lock = readRegular(join(dir, '.terraform.lock.hcl'));
      if (createHash('sha256').update(lock).digest('hex') !== locks.get(key)) {
        throw new Error('Expected a reviewed multi-platform provider lock.');
      }
      env.TF_DATA_DIR = join(home, key);
      tofu(dir, 'init', '-backend=false', '-lockfile=readonly', '-input=false');
      tofu(dir, 'validate');
      const tests = readdirSync(dir, { withFileTypes: true }).find(
        (file) => file.name === 'tests',
      );
      if (tests && !tests.isDirectory())
        throw new Error('Expected a test directory.');
      if (
        !tests &&
        (key.startsWith('modules/') || key.startsWith('roots/bootstrap-'))
      ) {
        throw new Error('Missing required mock tests.');
      }
      if (tests) {
        const files = readdirSync(join(dir, 'tests'));
        if (files.length === 0) throw new Error('Empty mock test directory.');
        for (const file of files) {
          if (!/^[a-z][a-z0-9_-]*\.tftest\.hcl$/.test(file))
            throw new Error('Unexpected mock test file.');
          const test = readRegular(join(dir, 'tests', file));
          const runs = test.match(/\brun\b(?!\.)/g) ?? [];
          const plans =
            test.match(/^run "[a-z0-9_]+" \{\s*command\s*=\s*plan\b/gm) ?? [];
          // These suites use a single default mock, never provider aliases,
          // real provider blocks, alternate modules or per-run overrides.
          const provider =
            locks.get(key) === cloudflare ? 'cloudflare' : 'google';
          if (
            locks.get(key) === deployment ||
            !test.startsWith('mock_provider "' + provider + '" {') ||
            (test.match(/\bmock_provider\b/g) ?? []).length !== 1 ||
            /\b(?:alias|providers?)\b|(?<!\.)\bmodule\b(?![\\.])/.test(test) ||
            !runs.length ||
            runs.length !== plans.length
          ) {
            throw new Error('Use explicit mock providers and plan-only runs.');
          }
        }
        tofu(dir, 'test');
      }
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

try {
  check();
} catch (error) {
  console.error(
    error instanceof Error ? error.message : 'Infrastructure check failed.',
  );
  process.exitCode = 1;
}
