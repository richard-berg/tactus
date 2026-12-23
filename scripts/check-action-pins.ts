// Fails if a workflow or local action uses an action not pinned to a full commit SHA, or a local one
// outside .github/actions, or names a container image without a sha256 digest (ADR-021).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const DIRS = ['.github/workflows', '.github/actions'];
const PINNED = /^[^@\s]+@[0-9a-f]{40}$/;
const DIGEST = /^[^@\s]+@sha256:[0-9a-f]{64}$/;
/** A key that names an action or an image, plain or quoted, in block or flow style, and its value. */
const REF =
  /(?:^|[\s{,])(['"]?)(uses|container|image|\w+_IMAGE)\1\s*:(?=\s|$)\s*(['"]?)([^\s'",}\]]*)\3/g;
const ANY_KEY = /^\s*(?:-\s+)?(['"]?)[\w-]+\1\s*:(?:\s|$)/;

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
  }
  return line;
}

function isPinned(key: string, ref: string): boolean {
  if (key !== 'uses') return DIGEST.test(ref);
  // A local action is read by this check only if it's in one of DIRS.
  if (ref.startsWith('./')) {
    return (
      DIRS.some((dir) => ref.startsWith(`./${dir}/`)) &&
      !ref.split('/').includes('..')
    );
  }
  return (ref.startsWith('docker://') ? DIGEST : PINNED).test(ref);
}

/** Reads lines, not YAML, so it needs no install. A value it can't read counts as unpinned. */
export function findUnpinned(yaml: string): Unpinned[] {
  const lines = yaml.split(/\r?\n/).map(stripComment);
  return lines.flatMap((text, i) =>
    [...text.matchAll(REF)].flatMap((match) => {
      const key = match[2] ?? '';
      let ref = match[4] ?? '';
      if (ref === '') {
        const next = lines.slice(i + 1).find((l) => l.trim() !== '') ?? '';
        // A job's long-form container, or a job named `image:` (its mapping keys are checked on their own lines).
        if ((key === 'container' || key === 'image') && ANY_KEY.test(next)) {
          return [];
        }
        ref = next.trim().replace(/^(['"])(.*)\1$/, '$2');
      }
      if (key === 'container' && ref.startsWith('{')) return [];
      return isPinned(key, ref) ? [] : [{ line: i + 1, ref }];
    }),
  );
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
