// Run from the repository root with Node 26 and a verified OpenTofu on PATH.
// Only the formatter runs against the checkout. Provider checks need a separate,
// operator-reviewed runner with verified packages and mock-only test isolation.
import { spawnSync } from 'node:child_process';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const platforms = ['linux_amd64', 'darwin_arm64', 'windows_amd64'];
const missingBinary = 'OpenTofu (tofu) is required on PATH.';

function components(parent: string): string[] {
  const directory = lstatSync(parent, { throwIfNoEntry: false });
  if (!directory) return [];
  if (!directory.isDirectory())
    throw new Error('Expected an infrastructure directory.');

  return readdirSync(parent, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(parent, entry.name));
}

// Check the shape of a generated lock, separately for each provider. h1 entries
// are unlabelled. Three distinct package hashes are necessary evidence only.
// A verified multi-platform lock regeneration must establish actual coverage.
export function hasRequiredHashCounts(counts: readonly number[]): boolean {
  return (
    counts.length > 0 && counts.every((count) => count >= platforms.length)
  );
}

function providerHashCounts(lock: string): number[] {
  const blocks = lock
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*(?:#|\/\/).*$/gm, '')
    .split(/^[ \t]*provider\s+/m);
  const header = blocks.shift();
  if (header?.trim()) return [];

  return blocks.map((block) => {
    const body = /^"[^"\n]+"\s*\{([^{}]*)\}\s*$/.exec(block)?.[1];
    const list = body && /^\s*hashes\s*=\s*\[([^\]]*)\]\s*$/m.exec(body)?.[1];
    if (!list) return 0;

    const hashes = new Set(
      list
        .split(',')
        .map((item) => item.trim())
        .filter((item) => /^"h1:[A-Za-z0-9+/]{43}="$/.test(item)),
    );
    return hashes.size;
  });
}

type Result = { ok: boolean; message: string };
type MockRunner = (directory: string) => number | null;

export function checkInfra(
  infra: string,
  path: string,
  runMockTests?: MockRunner,
): Result {
  try {
    if (!path) return { ok: false, message: missingBinary };
    if (!lstatSync(infra, { throwIfNoEntry: false })?.isDirectory()) {
      return {
        ok: false,
        message: 'The infra directory is missing or invalid.',
      };
    }

    // Keep ambient credentials and TF_CLI_ARGS overrides out of the formatter.
    const fmt = spawnSync('tofu', ['fmt', '-check', '-recursive'], {
      cwd: infra,
      env: { PATH: path, CHECKPOINT_DISABLE: '1' },
      stdio: 'ignore',
    });
    if (fmt.error && 'code' in fmt.error && fmt.error.code === 'ENOENT') {
      return { ok: false, message: missingBinary };
    }
    if (fmt.error || fmt.status === null) {
      return { ok: false, message: 'Could not run the OpenTofu formatter.' };
    }
    if (fmt.status !== 0) {
      return {
        ok: false,
        message: 'OpenTofu formatting failed. Run tofu fmt -recursive infra.',
      };
    }

    const roots = components(join(infra, 'roots'));
    const modules = components(join(infra, 'modules'));
    if (roots.length + modules.length === 0) {
      return {
        ok: true,
        message: 'Formatting passed. No infrastructure roots or modules found.',
      };
    }
    for (const root of roots) {
      const lock = join(root, '.terraform.lock.hcl');
      if (!lstatSync(lock, { throwIfNoEntry: false })?.isFile()) {
        return {
          ok: false,
          message:
            'An infrastructure root is missing a regular .terraform.lock.hcl file.',
        };
      }
      const counts = providerHashCounts(readFileSync(lock, 'utf8'));
      if (!hasRequiredHashCounts(counts)) {
        return {
          ok: false,
          message:
            'Incomplete provider lock. Each provider needs at least three distinct h1 hashes.',
        };
      }
    }

    if (runMockTests) {
      for (const directory of [...roots, ...modules]) {
        if (
          lstatSync(join(directory, 'tests'), {
            throwIfNoEntry: false,
          })?.isDirectory() &&
          runMockTests(directory) !== 0
        ) {
          return { ok: false, message: 'OpenTofu mock tests failed.' };
        }
      }
    }
    return {
      ok: true,
      message: 'OpenTofu formatting and static lock checks passed.',
    };
  } catch {
    return {
      ok: false,
      message: 'Could not inspect the infrastructure files.',
    };
  }
}

if (import.meta.main) {
  const result = checkInfra('infra', process.env.PATH ?? '');
  if (result.ok) {
    console.log(result.message);
    console.log(
      'Provider validation, platform verification and mock tests remain pending.',
    );
  } else {
    console.error(result.message);
    process.exitCode = 1;
  }
}
