import { expect, test } from 'vitest';
import { landedEdits } from './check-migrations.js';

test('allows new migrations, new snapshots, and journal appends', () => {
  const diff = [
    'A\tpackages/db/migrations/0059_thing.sql',
    'A\tpackages/db/migrations/meta/0059_snapshot.json',
    'M\tpackages/db/migrations/meta/_journal.json',
  ].join('\n');
  expect(landedEdits(diff)).toEqual([]);
});

test('flags edited, deleted, and renamed migrations and snapshots', () => {
  const diff = [
    'M\tpackages/db/migrations/0056_policy_binding.sql',
    'D\tpackages/db/migrations/meta/0056_snapshot.json',
    'R100\tpackages/db/migrations/0057_old.sql\tpackages/db/migrations/0057_new.sql',
  ].join('\n');
  expect(landedEdits(diff)).toEqual([
    'packages/db/migrations/0056_policy_binding.sql',
    'packages/db/migrations/meta/0056_snapshot.json',
    'packages/db/migrations/0057_old.sql',
  ]);
});

test('ignores files outside the migrations directory', () => {
  expect(landedEdits('M\tpackages/db/src/schema/people.ts')).toEqual([]);
});
