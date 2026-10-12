// Fails if any workflow or local action uses a third-party action not pinned to a full commit SHA (ADR-021).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const DIRS = ['.github/workflows', '.github/actions'];
const USES = /^\s*(?:-\s+)?uses:\s*['"]?([^\s'"#]+)/;
const PINNED = /^[^@\s]+@[0-9a-f]{40}$/;

export interface Unpinned {
  line: number;
  ref: string;
}

export function findUnpinned(yaml: string): Unpinned[] {
  const found: Unpinned[] = [];
  yaml.split(/\r?\n/).forEach((text, i) => {
    const ref = USES.exec(text)?.[1];
    if (ref !== undefined && !ref.startsWith('./') && !PINNED.test(ref)) {
      found.push({ line: i + 1, ref });
    }
  });
  return found;
}

function yamlFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((name) => /\.ya?ml$/.test(name))
    .map((name) => join(dir, name));
}

if (import.meta.main) {
  let failed = false;
  for (const file of DIRS.flatMap(yamlFiles)) {
    for (const { line, ref } of findUnpinned(readFileSync(file, 'utf8'))) {
      console.error(
        `${file}:${String(line)}: ${ref} is not pinned to a 40-character commit SHA`,
      );
      failed = true;
    }
  }
  if (failed) process.exitCode = 1;
}
