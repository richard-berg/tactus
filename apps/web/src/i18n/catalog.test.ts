import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from '@formatjs/icu-messageformat-parser';
import { expect, test } from 'vitest';
import { extractCatalog } from '../../i18n-extract.ts';
import catalog from './messages/en.json' with { type: 'json' };

const COMMITTED = fileURLToPath(new URL('./messages/en.json', import.meta.url));

test('en.json equals the output of i18n:extract (drift)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tactus-i18n-'));
  try {
    const out = join(dir, 'en.json');
    extractCatalog(out);
    expect(await readFile(COMMITTED, 'utf8')).toBe(await readFile(out, 'utf8'));
  } finally {
    await rm(dir, { recursive: true });
  }
}, 30_000);

test('every message parses as ICU, has a description, and has a dotted lowercase ID', () => {
  const entries = Object.entries(catalog);
  expect(entries.length).toBeGreaterThan(0);
  for (const [id, { defaultMessage, description }] of entries) {
    expect(id).toMatch(/^[a-z0-9]+(\.[a-z0-9-]+)+$/);
    expect(() => parse(defaultMessage)).not.toThrow();
    expect(description).not.toBe('');
  }
});
