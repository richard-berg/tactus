// What waits for a strong-model review while Pi drives (scripts/drive.sh). `due` is a copy of the signals
// that decide it (the review cadence and the needs-review label), rewritten every iteration so it can't go stale.
// `notes` are the oversight items a Pi driver recorded instead of doing: only here, so each stays until the review
// that handles it runs `done`.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { SystemClock } from '../packages/clock/src/index.ts';

export interface Queue {
  /** The review scripts/drive.sh found due, and when it first did. */
  due: { at: string; scope: string } | null;
  notes: { at: string; what: string }[];
}

/** Reads a queue file's text, dropping malformed parts rather than failing the driver loop. */
export function parseQueue(text: string): Queue {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  const { due, notes } = (
    typeof parsed === 'object' && parsed !== null ? parsed : {}
  ) as {
    due?: { at?: unknown; scope?: unknown } | null;
    notes?: unknown;
  };
  return {
    due:
      typeof due?.at === 'string' && typeof due.scope === 'string'
        ? { at: due.at, scope: due.scope }
        : null,
    notes: (Array.isArray(notes) ? (notes as unknown[]) : []).flatMap((n) => {
      const { at, what } = (n ?? {}) as { at?: unknown; what?: unknown };
      return typeof at === 'string' && typeof what === 'string'
        ? [{ at, what }]
        : [];
    }),
  };
}

/** Sets the due review; "" means none is. One that hasn't changed keeps its time. */
export function setDue(queue: Queue, scope: string, at: string): Queue {
  if (scope.trim() === '') return { ...queue, due: null };
  return queue.due?.scope === scope.trim()
    ? queue
    : { ...queue, due: { at, scope: scope.trim() } };
}

/** Adds a note, unless it's empty or already there. */
export function addNote(queue: Queue, what: string, at: string): Queue {
  const text = what.trim();
  if (text === '' || queue.notes.some((n) => n.what === text)) return queue;
  return { ...queue, notes: [...queue.notes, { at, what: text }] };
}

/** Removes the note with this exact text. */
export function doneNote(queue: Queue, what: string): Queue {
  return { ...queue, notes: queue.notes.filter((n) => n.what !== what.trim()) };
}

/** One line for each thing that waits. */
export function listQueue(queue: Queue): string[] {
  return [
    ...(queue.due === null ? [] : [`${queue.due.at}  due: ${queue.due.scope}`]),
    ...queue.notes.map((n) => `${n.at}  note: ${n.what}`),
  ];
}

function main([command, file, text]: readonly string[]): number {
  const usage =
    'usage: node scripts/drive-queue.ts <due <file> <scope> | note <file> <text> | done <file> <text> | list <file> | notes <file>>\n';
  if (file === undefined) {
    process.stderr.write(usage);
    return 2;
  }
  let queue: Queue;
  try {
    queue = parseQueue(readFileSync(file, 'utf8'));
  } catch {
    queue = parseQueue('');
  }
  const save = (next: Queue) => {
    // Whole or not at all: a session can end at any moment.
    writeFileSync(`${file}.tmp`, `${JSON.stringify(next, null, 2)}\n`);
    renameSync(`${file}.tmp`, file);
    return 0;
  };
  const now = new SystemClock().now().toString({ smallestUnit: 'second' });
  if (command === 'due' && text !== undefined)
    return save(setDue(queue, text, now));
  if (command === 'note' && text !== undefined)
    return save(addNote(queue, text, now));
  if (command === 'done' && text !== undefined) {
    if (doneNote(queue, text).notes.length < queue.notes.length)
      return save(doneNote(queue, text));
    process.stderr.write('no note has exactly that text\n');
    return 1;
  }
  if (command === 'list')
    for (const line of listQueue(queue)) process.stdout.write(`${line}\n`);
  else if (command === 'notes')
    process.stdout.write(`${String(queue.notes.length)}\n`);
  else {
    process.stderr.write(usage);
    return 2;
  }
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
