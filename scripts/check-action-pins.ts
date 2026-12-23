// Fails if any workflow or local action uses a third-party action not pinned to a full commit SHA, or names a
// container image in an `*_IMAGE` env without a digest (ADR-021).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const DIRS = ['.github/workflows', '.github/actions'];
const PINNED = /^[^@\s]+@[0-9a-f]{40}$/;
// Block or flow style (`env: { X_IMAGE: … }`); a commented-out line isn't matched.
const IMAGE_ENV = /^[^#]*?\b\w+_IMAGE:\s*['"]?([^\s'",}#]+)/;
const DIGEST = /^[^@\s]+@sha256:[0-9a-f]{64}$/;

export interface Unpinned {
  line: number;
  ref: string;
}

function stripComment(line: string): string {
  let quote: string | undefined;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quote !== undefined) {
      if (char === quote) quote = undefined;
    } else if (char === "'" || char === '"') {
      quote = char;
    } else if (char === '#') {
      const previous = line[i - 1];
      if (i === 0 || previous === ' ' || previous === '\t') {
        return line.slice(0, i);
      }
    }
    const image = IMAGE_ENV.exec(text)?.[1];
    if (image !== undefined && !DIGEST.test(image)) {
      found.push({ line: i + 1, ref: image });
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
        `${file}:${String(line)}: ${ref} is not pinned (an action needs a 40-character commit SHA, an image a sha256 digest)`,
      );
      failed = true;
    }
  }
  if (failed) process.exitCode = 1;
}
