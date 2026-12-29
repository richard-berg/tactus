import { importIdentityKey } from '@tactus/domain/import-wizard';
import type { Decision, ReviewItem, Run } from '../queries.ts';

export const screens = ['people', 'structure', 'schedule', 'values'] as const;
export type Screen = (typeof screens)[number];

export function screenOf(kind: string): Screen {
  if (
    kind.startsWith('identity.') ||
    kind === 'people.emails' ||
    kind === 'attendance.unresolved_row' ||
    kind === 'structure.section_disagreement'
  )
    return 'people';
  if (kind.startsWith('structure.') || kind.startsWith('taxonomy.'))
    return 'structure';
  if (kind.startsWith('schedule.')) return 'schedule';
  return 'values';
}

export function writable(value: ReviewItem['defaultValue']): value is Decision {
  return (
    value.kind !== 'people.emails' &&
    value.kind !== 'schedule.unplaced_events' &&
    value.kind !== 'attendance.skipped'
  );
}

export type Answer = { reviewItemId: string; value: Decision };

// A run poll can miss the entire mapping phase of another admin's save.
// Compare per-kind counts so a reset and an answer need not change the total.
export function countsMatch(
  counts: Run['counts']['reviews'],
  items: ReviewItem[],
) {
  const remaining = new Map(
    Object.entries(counts).map(([kind, values]) => [kind, { ...values }]),
  );
  for (const { kind, status } of items) {
    const count = remaining.get(kind);
    if (!count || --count[status] < 0) return false;
  }
  return [...remaining.values()].every(
    ({ pending, decided, defaulted }) => pending + decided + defaulted === 0,
  );
}

export function suggestions(items: ReviewItem[]): Answer[] {
  return items.flatMap(({ id, status, defaultValue, kind }) =>
    status === 'pending' && kind === defaultValue.kind && writable(defaultValue)
      ? [{ reviewItemId: id, value: defaultValue }]
      : [],
  );
}

// Accept only what the administrator saw. Each remap can replace subjects,
// reopen decisions and introduce entirely new questions.
export function stillPending(
  answers: Answer[],
  before: ReviewItem[],
  after: ReviewItem[],
) {
  const previous = new Map(before.map((item) => [item.id, item]));
  const fresh = new Map(after.map((item) => [item.id, item]));
  return answers.every(({ reviewItemId, value }) => {
    const item = fresh.get(reviewItemId);
    // A subject can retain its ID while its context (for example which
    // records must stay together in a partition) changes between passes.
    return (
      item?.status === 'pending' &&
      JSON.stringify(item.defaultValue) === JSON.stringify(value) &&
      JSON.stringify(item) === JSON.stringify(previous.get(reviewItemId))
    );
  });
}

type Partition = Extract<Decision, { kind: 'identity.partition' }>['value'];
export function orderedMembers(parts: Partition) {
  return parts
    .flat()
    .map((key) => ({ id: importIdentityKey(key), key }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export const separator = ' · ';
