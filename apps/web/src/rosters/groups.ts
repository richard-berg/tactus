import type { components } from '@tactus/api-client';
export type Roster = components['schemas']['RosterView'];
export type Grid = components['schemas']['AttendanceGrid'];
type Section = Roster['sections'][number];
type Person = Pick<
  Roster['entries'][number],
  'sectionId' | 'givenName' | 'familyName'
>;

// Walk siblings in the order supplied by the API. Keep an empty parent
// heading when a child has singers, and unassigned people after all parts.
export function sectionGroups<T extends Person>(
  sections: Section[],
  rows: T[],
  locale: string,
) {
  const order = new Intl.Collator(locale);
  const people = Map.groupBy(
    rows.toSorted(
      (a, b) =>
        order.compare(a.familyName ?? '', b.familyName ?? '') ||
        order.compare(a.givenName, b.givenName),
    ),
    (p) => p.sectionId,
  );
  const children = Map.groupBy(sections, (s) => s.parentSectionId);
  type Group = { section: Section | null; rows: T[]; children: Group[] };
  function branch(section: Section): Group[] {
    const rows = people.get(section.id) ?? [];
    const nested = (children.get(section.id) ?? []).flatMap(branch);
    return rows.length || nested.length
      ? [{ section, rows, children: nested }]
      : [];
  }
  const groups = (children.get(null) ?? []).flatMap(branch);
  const unassigned = people.get(null);
  if (unassigned)
    groups.push({ section: null, rows: unassigned, children: [] });
  return groups;
}
