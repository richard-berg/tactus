import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';
import { expect, test } from 'vitest';
import { checkSchema } from './conventions.ts';
import { MIGRATIONS_FOLDER } from './migrate.ts';
import * as schema from './schema/index.ts';

interface Journal {
  entries: { idx: number; tag: string }[];
}

const readJson = (...path: string[]): unknown =>
  JSON.parse(readFileSync(join(MIGRATIONS_FOLDER, ...path), 'utf8'));

test('every exported table follows the table conventions', () => {
  expect(checkSchema(schema)).toEqual([]);
});

test('the committed migrations are up to date with the schema (run db:generate)', async () => {
  const { entries } = readJson('meta', '_journal.json') as Journal;
  const last = entries.at(-1);
  expect(last).toBeDefined();
  const snapshotFile = `${String(last?.idx).padStart(4, '0')}_snapshot.json`;
  expect(
    await generateMigration(
      // drizzle-kit's bundled typings don't name its snapshot type, so pass the parsed JSON as is.
      readJson('meta', snapshotFile) as never,
      generateDrizzleJson(schema),
    ),
  ).toEqual([]);
});
