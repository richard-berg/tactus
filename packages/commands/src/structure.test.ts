import { readdir, readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, test } from 'vitest';
import { isCommandDefinition } from './define.ts';
import { commands } from './registry.ts';

const SRC = fileURLToPath(new URL('.', import.meta.url));
const REPO = resolve(SRC, '../../..');
const INTERNAL = resolve(SRC, 'internal.ts');

const SKIP = /[\\/](node_modules|dist|coverage|\.turbo|\.git)([\\/]|$)/;

async function tsFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && /\.(ts|tsx|mts|cts)$/.test(e.name))
    .map((e) => join(e.parentPath, e.name))
    .filter((path) => !SKIP.test(path));
}

/** Files outside packages/commands/src/ that import its internal.ts. */
export function internalImporters(
  files: { path: string; text: string }[],
): string[] {
  return files
    .filter(({ path }) => !resolve(path).startsWith(SRC))
    .filter(({ path, text }) =>
      [...text.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].some(
        ([, spec]) =>
          spec !== undefined &&
          (/@tactus\/commands\/.*internal/.test(spec) ||
            (spec.startsWith('.') && resolve(path, '..', spec) === INTERNAL)),
      ),
    )
    .map(({ path }) => relative(REPO, path).replaceAll('\\', '/'));
}

describe('src/internal.ts stays internal', () => {
  test('nothing outside packages/commands/src/ imports it', async () => {
    const roots = ['apps', 'packages', 'scripts', 'tooling'].map((d) =>
      join(REPO, d),
    );
    const files = (await Promise.all(roots.map(tsFiles))).flat();
    const texts = await Promise.all(
      files.map(async (path) => ({ path, text: await readFile(path, 'utf8') })),
    );
    expect(internalImporters(texts)).toEqual([]);
  });

  test('the check catches an outside importer', () => {
    const outside = join(REPO, 'apps', 'api', 'src', 'sneaky.ts');
    expect(
      internalImporters([
        {
          path: outside,
          text: "import { extensions } from '../../../packages/commands/src/internal.ts';",
        },
        {
          path: join(SRC, 'run.ts'),
          text: "import { x } from './internal.ts';",
        },
      ]),
    ).toEqual(['apps/api/src/sneaky.ts']);
  });
});

describe('the command registry', () => {
  test('every exported command definition in src/ is in commands', async () => {
    const files = (await tsFiles(SRC)).filter(
      (path) =>
        !path.endsWith('.test.ts') && !path.includes(join(SRC, 'testing')),
    );
    const missing: string[] = [];
    for (const path of files) {
      const module = (await import(pathToFileURL(path).href)) as Record<
        string,
        unknown
      >;
      for (const [name, value] of Object.entries(module)) {
        if (isCommandDefinition(value) && !commands.includes(value)) {
          missing.push(`${relative(SRC, path)}: ${name}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  test('command types are unique', () => {
    const types = commands.map((c) => c.type);
    expect(new Set(types).size).toBe(types.length);
  });
});
