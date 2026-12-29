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

export type Answer = { reviewItemId: string; value: Decision };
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

export function matchingClusters(
  people: ReviewCluster[],
  own: ReviewCluster['clusterKey'],
  search: string,
) {
  const id = importIdentityKey(own);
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
  return input.every(({ reviewItemId, value }) => {
    const item = unchanged(reviewItemId);
    if (
      !item ||
      item.kind !== value.kind ||
      (keepSeparate(item) && value.value === 'same')
    )
      return false;
    const link = linkTarget(value);
    if (link) {
      const own =
        item.proposal.kind === 'identity.unmatched' &&
        item.proposal.value.clusterKey;
      const target = importIdentityKey(link.clusterKey);
      if (
        !own ||
        target === importIdentityKey(own) ||
        !clusters.some(
          (person) =>
            person.clusterRevision === link.clusterRevision &&
            importIdentityKey(person.clusterKey) === target,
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
