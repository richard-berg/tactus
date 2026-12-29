import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

const SKIP = /[\\/](node_modules|dist|coverage|\.turbo|\.git)([\\/]|$)/;

// Recursive readdir follows directory symlinks, but ignores dangling links and loops.
async function linksToDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch (error) {
    if (!(error instanceof Error && 'code' in error)) throw error;
    const { code } = error;
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP')
      return false;
    throw error;
  }
}

export async function tsFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  const dirs = [root];
  for (const dir of dirs) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      // Prune before descending: recursive readdir walks pnpm's entire linked dependency tree.
      if (SKIP.test(path)) continue;
      if (
        entry.isDirectory() ||
        (entry.isSymbolicLink() && (await linksToDirectory(path)))
      ) {
        dirs.push(path);
      } else if (entry.isFile() && /\.(ts|tsx|mts|cts)$/.test(entry.name)) {
        files.push(path);
      }
    }
  }
  return files;
}

export async function readSources(roots: string[]) {
  const files = (await Promise.all(roots.map(tsFiles))).flat();
  return Promise.all(
    files.map(async (path) => ({ path, text: await readFile(path, 'utf8') })),
  );
}
