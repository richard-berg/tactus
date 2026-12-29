import { readFile } from 'node:fs/promises';
import { expect, test } from 'vitest';
import {
  SENSITIVE_KEYS_PATH,
  sensitiveKeysJson,
} from './generate-sensitive-keys.ts';

test('the browser sensitive keys match the current schema (drift)', async () => {
  const committed = await readFile(SENSITIVE_KEYS_PATH, 'utf8');
  const generated = await sensitiveKeysJson();
  // Never echo unexpected file contents into CI diagnostics.
  expect(
    committed === generated,
    'Regenerate apps/web/src/generated/sensitive-keys.json with `pnpm generate:sensitive-keys`.',
  ).toBe(true);
});

test('only distinct property and SQL name pairs survive, in stable order', async () => {
  const column = {
    table: 'synthetic_a',
    key: 'privateNote',
    name: 'private_note',
    value: 'omitted',
  };
  const json = await sensitiveKeysJson([
    column,
    { ...column, table: 'synthetic_b' },
    { ...column, name: 'other_note' },
    { ...column, key: 'internalNote' },
  ]);
  expect(JSON.parse(json)).toEqual([
    { key: 'internalNote', name: 'private_note' },
    { key: 'privateNote', name: 'other_note' },
    { key: 'privateNote', name: 'private_note' },
  ]);
});
