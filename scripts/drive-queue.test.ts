import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
  addNote,
  doneNote,
  listQueue,
  parseQueue,
  setDue,
} from './drive-queue.ts';

const empty = { due: null, notes: [] };

test("the due review is replaced, never added to, so nothing stale is left once it's done", () => {
  const first = setDue(empty, 'the builds since abc', 't1');
  expect(setDue(first, 'the builds since abc', 't2')).toEqual(first);
  const grown = setDue(
    first,
    'the builds since abc, and the failed builds of #41',
    't2',
  );
  expect(listQueue(grown)).toEqual([
    't2  due: the builds since abc, and the failed builds of #41',
  ]);
  expect(listQueue(setDue(grown, '', 't3'))).toEqual([]);
});

test("a note stays, whatever is due, until it's done by its exact text", () => {
  const noted = addNote(
    addNote(empty, 'red-team #41 ', 't1'),
    'red-team #41',
    't2',
  );
  expect(noted.notes).toEqual([{ at: 't1', what: 'red-team #41' }]);
  expect(addNote(noted, '  ', 't2')).toEqual(noted);
  expect(setDue(setDue(noted, 'x', 't2'), '', 't3').notes).toEqual(noted.notes);
  expect(doneNote(noted, 'red-team').notes).toEqual(noted.notes);
  expect(doneNote(noted, 'red-team #41')).toEqual(empty);
});

test('malformed parts of the file are dropped, and the rest is kept', () => {
  for (const text of ['not json', '[]', 'null', '{}', '{"due":3,"notes":"x"}'])
    expect(parseQueue(text)).toEqual(empty);
  expect(
    parseQueue(
      '{"due":{"at":"t","scope":"s"},"notes":[null,{"at":1,"what":"x"},{"at":"t","what":"y"}]}',
    ),
  ).toEqual({
    due: { at: 't', scope: 's' },
    notes: [{ at: 't', what: 'y' }],
  });
});

test('the command line keeps the file between calls', () => {
  const dir = mkdtempSync(join(tmpdir(), 'queue-'));
  const file = join(dir, 'review-queue.json');
  const run = (...args: string[]) =>
    execFileSync('node', ['scripts/drive-queue.ts', ...args], {
      encoding: 'utf8',
    });
  try {
    expect(run('notes', file)).toBe('0\n');
    run('due', file, 'the builds since abc');
    run('note', file, "check #9's migration");
    expect(run('list', file)).toMatch(
      /due: the builds since abc\n.*note: check #9's migration\n$/,
    );
    run('done', file, "check #9's migration");
    run('due', file, '');
    expect(parseQueue(readFileSync(file, 'utf8'))).toEqual(empty);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
