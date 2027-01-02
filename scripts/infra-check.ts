// Invoke with Node 26 from the repository root. No backend access, state or
// provider credentials. In a disconnected guest, supply a signed local mirror
// via INFRA_PROVIDER_MIRROR. The same committed package locks apply either way.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  cpSync,
  fstatSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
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
const ses = '249ad3361dffeca3968127ac497c279cbe959a9b2baa52993f431578615afd97';
const importIam = 'modules/import-iam';
const locks = new Map<string, string | null>([
  ['modules/alerts', google],
  ['modules/backups', google],
  ['modules/ses', ses],
  ['modules/gcp-bootstrap', google],
  ['modules/gcp-env', google],
  ['modules/gcp-runtime', google],
  [importIam, google],
  ['modules/preview', google],
  ['modules/cloudflare-zone', cloudflare],
  ['modules/r2', cloudflare],
  ['roots/bootstrap-production', google],
  ['roots/bootstrap-staging', google],
  ['roots/cloudflare', cloudflare],
  ['roots/production', deployment],
  ['roots/staging', deployment],
  ['roots/staging-ci', null],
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

// Formatting walks recursively. Reject links and special files, including
// ancestors of the individual inputs, before invoking even the formatter.
function checkTree(dir: string) {
  if (!lstatSync(dir).isDirectory())
    throw new Error('Expected an infrastructure directory.');
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) checkTree(join(dir, entry.name));
    else if (!entry.isFile())
      throw new Error('Expected a regular infrastructure file.');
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

// Mock resource defaults must be constants. Keep the fallback input, pool
// name and expected Apply principal in step with each recorded project
// number in a private test copy. Never rewrite the checked-in inventory,
// change live input precedence or pass arbitrary JSON strings into HCL.
function prepareMocks(home: string) {
  const inventory: unknown = JSON.parse(readRegular('infra/environments.json'));
  if (
    !inventory ||
    typeof inventory !== 'object' ||
    !('staging' in inventory) ||
    !('production' in inventory)
  ) {
    throw new Error('Expected both inventory projects.');
  }
  const root = join(home, 'infra');
  cpSync('infra', root, { recursive: true });
  const importProjects: Record<string, object> = {};
  for (const name of ['staging', 'production'] as const) {
    const project = inventory[name];
    if (!project || typeof project !== 'object')
      throw new Error('Expected a project inventory.');
    importProjects[name] = {
      ...project,
      projectNumber: name === 'staging' ? '111111111111' : '222222222222',
    };
    if (!('projectNumber' in project)) continue;
    const number = project.projectNumber;
    if (typeof number !== 'string' || !/^[1-9][0-9]*$/.test(number)) {
      throw new Error('Expected a positive decimal project number.');
    }
    const path = join(
      root,
      'roots',
      'bootstrap-' + name,
      'tests',
      'grants.tftest.hcl',
    );
    const suite = readRegular(path);
    writeFileSync(path, suite.replaceAll('123456789012', number));
  }
  // Import IAM requires a recorded number and a matching project lookup.
  // Only its isolated plan fixtures get synthetic numbers. Keep the original
  // inventory for all other checks, including the bootstrap comparison.
  const importRoot = join(home, 'imports');
  cpSync(join(root, importIam), join(importRoot, importIam), {
    recursive: true,
  });
  writeFileSync(
    join(importRoot, 'environments.json'),
    JSON.stringify(importProjects),
  );
  return { root, importRoot };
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
      if (realpathSync(mirror) !== mirror)
        throw new Error('Expected a canonical provider mirror path.');
      checkTree(mirror);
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

    checkTree('infra');
    const keys = components();
    const suites = new Set<string>();
    for (const key of keys) {
      const dir = join('infra', key);
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (
          entry.isSymbolicLink() ||
          /\.(?:tftest|tofutest)\./i.test(entry.name) ||
          /\.(?:tf\.json|tofu(?:\.json)?)$/i.test(entry.name)
        ) {
          throw new Error(
            'Only native configuration files and tests under tests/ are supported.',
          );
        }
      }
      // The checked roots and modules use default providers only. A provider
      // alias or module override would escape the single default mock.
      for (const file of readdirSync(dir).filter((name) =>
        /\.tf$/i.test(name),
      )) {
        const config = readRegular(join(dir, file));
        if (
          /\b(?:configuration_aliases|alias|providers)\b|\bprovider\s*=/.test(
            config,
          )
        )
          throw new Error('Only default provider bindings are supported.');
      }
      const lock = locks.get(key);
      if (lock === null) {
        if (readdirSync(dir).includes('.terraform.lock.hcl'))
          throw new Error('Staging CI uses built-in resources only.');
      } else if (
        createHash('sha256')
          .update(readRegular(join(dir, '.terraform.lock.hcl')))
          .digest('hex') !== lock
      ) {
        throw new Error('Expected a reviewed multi-platform provider lock.');
      }
      const tests = readdirSync(dir, { withFileTypes: true }).find(
        (file) => file.name === 'tests',
      );
      if (tests && !tests.isDirectory())
        throw new Error('Expected a test directory.');
      if (!tests && key !== 'roots/cloudflare') {
        throw new Error('Missing required mock tests.');
      }
      if (tests) {
        const files = readdirSync(join(dir, 'tests'));
        const plansOnly = files.filter(
          (file) => !(key === 'modules/ses' && file === 'names.golden.json'),
        );
        if (plansOnly.length === 0)
          throw new Error('Empty mock test directory.');
        for (const file of plansOnly) {
          if (!/^[a-z][a-z0-9_-]*\.tftest\.hcl$/.test(file))
            throw new Error('Unexpected mock test file.');
          const test = readRegular(join(dir, 'tests', file));
          const runs = test.match(/\brun\b(?!\.)/g) ?? [];
          const plan = /^run "[a-z0-9_]+" \{\s*command\s*=\s*plan\b/gm;
          const plans = test.match(plan) ?? [];
          // Require a plan before any block comment or heredoc could supply a
          // run-shaped line. Later runs can include literal HCL fixture text.
          const prefix = test.split(/\/\*|<</, 1)[0] ?? '';
          // Mock each locked provider exactly once. No aliases,
          // real provider blocks, alternate modules or per-run overrides.
          const prefixMocks =
            lock === null
              ? ''
              : lock === ses
                ? 'mock_provider "cloudflare" {}\nmock_provider "aws" {'
                : lock === deployment
                  ? 'mock_provider "google" {}\nmock_provider "random" {}\n'
                  : lock === cloudflare
                    ? 'mock_provider "cloudflare" {'
                    : 'mock_provider "google" {';
          if (
            !test.startsWith(prefixMocks) ||
            (test.match(/\bmock_provider\b/g) ?? []).length !==
              (lock === null
                ? 0
                : lock === deployment || lock === ses
                  ? 2
                  : 1) ||
            /\b(?:alias|providers?)\b|(?<!\.)\bmodule\b(?![\\.])/.test(test) ||
            /[\r\u2028\u2029]/.test(test) ||
            !plan.test(prefix) ||
            runs.length !== plans.length
          ) {
            throw new Error('Use explicit mock providers and plan-only runs.');
          }
        }
        suites.add(key);
      }
    }
    tofu('infra', 'fmt', '-check', '-recursive');
    const { root, importRoot } = prepareMocks(home);
    for (const key of keys) {
      const dir = join(key === importIam ? importRoot : root, key);
      env.TF_DATA_DIR = join(home, key);
      tofu(dir, 'init', '-backend=false', '-lockfile=readonly', '-input=false');
      tofu(dir, 'validate');
      if (suites.has(key)) tofu(dir, 'test');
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
