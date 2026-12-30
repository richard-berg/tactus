import { importIdentityKey } from '@tactus/domain/import-wizard';
import type { Decision, ReviewCluster, ReviewItem, Run } from '../queries.ts';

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

export type Answer = {
  reviewItemId: string;
  value: Decision;
  // Grid decisions carry just the key on the wire. Keep the directory
  // revision seen by the reviewer for the last check before saving.
  gridRevision?: string;
};
export type SaveMode = 'decision' | 'suggestions';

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
  return items.flatMap((item) =>
    item.status === 'pending' &&
    item.kind === item.defaultValue.kind &&
    writable(item.defaultValue) &&
    !(keepSeparate(item) && item.defaultValue.value === 'same')
      ? [{ reviewItemId: item.id, value: item.defaultValue }]
      : [],
  );
}

export function keepSeparate(item: ReviewItem) {
  return (
    item.proposal.kind === 'identity.link' &&
    item.proposal.value.reason === 'existing_entities'
  );
}

export function linkTarget(choice: ReviewItem['defaultValue']) {
  return choice.kind === 'identity.unmatched' &&
    typeof choice.value === 'object'
    ? choice.value
    : undefined;
}

export function canSearchGrid(
  row: Extract<
    ReviewItem['proposal'],
    { kind: 'attendance.unresolved_row' }
  >['value'],
) {
  // A previous assignment can reopen an unlinked row as blocking, too.
  return row.resolution === 'no_account' || row.resolution === 'ambiguous';
}

export function directoryTarget({ value, gridRevision }: Answer) {
  if (
    value.kind === 'attendance.unresolved_row' &&
    value.value.action === 'assign' &&
    gridRevision !== undefined
  )
    return {
      clusterKey: value.value.clusterKey,
      clusterRevision: gridRevision,
    };
  return linkTarget(value);
}

export function matchingClusters(
  people: ReviewCluster[],
  own: ReviewCluster['clusterKey'] | undefined,
  search: string,
) {
  const id = own && importIdentityKey(own);
  const query = search.trim().toLowerCase();
  const match = (text: string) => text.toLowerCase().includes(query);
  return people.filter(
    (person) =>
      (match(person.displayName) || person.emails.some(match)) &&
      importIdentityKey(person.clusterKey) !== id,
  );
}

// A review ID can outlive a changed grid match, partition constraint or
// stored answer. Compare the entire displayed item for each intended write.
export function stillCurrent(
  input: Answer[] | string,
  before: ReviewItem[],
  after: ReviewItem[],
  mode: SaveMode,
  clusters: ReviewCluster[] = [],
) {
  const previous = new Map(before.map((item) => [item.id, item]));
  const fresh = new Map(after.map((item) => [item.id, item]));
  function unchanged(id: string) {
    const item = fresh.get(id);
    return item && JSON.stringify(item) === JSON.stringify(previous.get(id))
      ? item
      : undefined;
  }
  if (typeof input === 'string') return unchanged(input)?.status === 'decided';
  return input.every((answer) => {
    const { reviewItemId, value } = answer;
    const item = unchanged(reviewItemId);
    if (
      !item ||
      item.kind !== value.kind ||
      (keepSeparate(item) && value.value === 'same')
    )
      return false;
    const target = directoryTarget(answer);
    if (
      value.kind === 'attendance.unresolved_row' &&
      value.value.action === 'assign'
    ) {
      if (item.proposal.kind !== value.kind) return false;
      const row = item.proposal.value;
      const key = importIdentityKey(value.value.clusterKey);
      if (
        target
          ? !canSearchGrid(row)
          : !row.matches.some(
              (match) => importIdentityKey(match.clusterKey) === key,
            )
      )
        return false;
    }
    if (target) {
      const key = importIdentityKey(target.clusterKey);
      if (value.kind === 'identity.unmatched') {
        const own =
          item.proposal.kind === 'identity.unmatched' &&
          item.proposal.value.clusterKey;
        if (!own || key === importIdentityKey(own)) return false;
      }
      if (
        !clusters.some(
          (person) =>
            person.clusterRevision === target.clusterRevision &&
            importIdentityKey(person.clusterKey) === key,
        )
      )
        return false;
    }
    return (
      mode === 'decision' ||
      (item.status === 'pending' &&
        JSON.stringify(item.defaultValue) === JSON.stringify(value))
    );
  });
}

type Partition = Extract<Decision, { kind: 'identity.partition' }>['value'];
export function orderedMembers(
  parts: Partition,
  memberKeys?: Partition[number],
) {
  // Older proposals rely on the mapper's encoded-key order.
  if (memberKeys)
    return memberKeys.map((key) => ({ id: importIdentityKey(key), key }));
  return parts
    .flat()
    .map((key) => ({ id: importIdentityKey(key), key }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export const separator = ' · ';
