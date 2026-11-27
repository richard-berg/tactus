// Target: packages/commands/src/people/go-live-structure.test.ts
// R8 (#58): only the synthetic org generator (#41, packages/synthetic) and tests may run goLive()
// with no gates. Anywhere else, `gates: []` would let a real org go live before #88 ships.
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const REPO = resolve(
  fileURLToPath(new URL('.', import.meta.url)),
  '../../../..',
);
const SKIP = /[\\/](node_modules|dist|coverage|\.turbo|\.git)([\\/]|$)/;
const ALLOWED = /^packages\/synthetic\/|\.test\.ts$/;

/** Repo-relative paths of non-test files outside packages/synthetic that call goLive with `gates: []`. */
export function ungatedCallers(
  files: { path: string; text: string }[],
): string[] {
  return files
    .map(({ path, text }) => ({
      path: relative(REPO, path).replaceAll('\\', '/'),
      text,
    }))
    .filter(({ path }) => !ALLOWED.test(path))
    .filter(
      ({ text }) =>
        /\bgoLive\s*\(/.test(text) && /\bgates\s*:\s*\[\s*\]/.test(text),
    )
    .map(({ path }) => path);
}

async function sourceFiles(): Promise<{ path: string; text: string }[]> {
  const roots = ['packages', 'apps'].map((dir) => join(REPO, dir));
  const files: { path: string; text: string }[] = [];
  for (const root of roots) {
    const entries = await readdir(root, {
      recursive: true,
      withFileTypes: true,
    });
    for (const e of entries) {
      const path = join(e.parentPath, e.name);
      if (e.isFile() && /\.(ts|tsx|mts|cts)$/.test(e.name) && !SKIP.test(path))
        files.push({ path, text: await readFile(path, 'utf8') });
    }
  }
  return files;
}

test('nothing outside packages/synthetic and tests calls goLive() with no gates', async () => {
  expect(ungatedCallers(await sourceFiles())).toEqual([]);
});

test('the check catches an ungated caller and allows the exceptions', () => {
  const call = 'await goLive(tx, ctx, input, { gates: [] });';
  expect(
    ungatedCallers([
      { path: join(REPO, 'apps/api/src/routes/orgs.ts'), text: call },
      { path: join(REPO, 'packages/synthetic/src/seed.ts'), text: call },
      {
        path: join(REPO, 'packages/commands/src/people/go-live.test.ts'),
        text: call,
      },
      {
        path: join(REPO, 'packages/commands/src/registry.ts'),
        text: 'makeGoLiveCommand({ gates: GO_LIVE_GATES })',
      },
    ]),
  ).toEqual(['apps/api/src/routes/orgs.ts']);
});
