import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

// Scan the worktree too, so new files get the same check before the first commit.
const forbidden = new Set([
  'd4c0482b01424957ae224461a1c659ff034d5e6ae2548d5351a13e9c6aefffbb',
  'd618fb157a4b382e92fcd4a830c5fa8adef45a809543c524f7904e38f867dac8',
  '2a5988d63699a93036742fe758b96d958194aece61be9ee17874f49b3791ef7d',
  '5e7d3aad646020fa615c449def6c1bc52e60e0696a79ba52ebbac055d9bdb789',
  '742c6fc72b334178cc658baaef34ea61779c4279bcc6d1103fe7cac9059ac998',
]);
function identifiesSource(text: string, denied = forbidden) {
  const matches = (word: string) =>
    denied.has(createHash('sha256').update(word).digest('hex'));
  // Names and abbreviations can appear inside URLs and longer identifiers.
  for (const word of text.toLowerCase().match(/[a-z]+/g) ?? []) {
    for (const n of [2, 6, 7, 11]) {
      for (let i = 0; i + n <= word.length; i++)
        if (matches(word.slice(i, i + n))) return true;
    }
  }
  return false;
}

test('an embedded two-letter abbreviation is matched case-insensitively', () => {
  const denied = new Set([createHash('sha256').update('zz').digest('hex')]);
  expect(identifiesSource('estimateZzForecast', denied)).toBe(true);
  expect(identifiesSource('estimateZForecast', denied)).toBe(false);
});
test('committed package files keep the calibration source anonymous', () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const paths = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    { cwd: root, encoding: 'utf8' },
  )
    .split('\0')
    .filter(Boolean);
  expect(paths).toContain('calibration/example.json');
  for (const path of paths) {
    const file = resolve(root, path);
    expect(lstatSync(file).isFile()).toBe(true);
    expect(realpathSync(file)).toEqual(file);
    expect(
      identifiesSource(path + '\n' + readFileSync(file, 'utf8')),
      'A file identifies a calibration source',
    ).toBe(false);
  }
});
