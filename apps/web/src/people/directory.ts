import type { Person, SectionOption } from './queries.ts';

// Parent links determine display order only. The API supplies filter membership.
export function orderedSections(sections: SectionOption[]) {
  const children = Map.groupBy(sections, (s) => s.parentSectionId);
  const pending = (children.get(null) ?? []).toReversed();
  const options: SectionOption[] = [];
  while (pending.length) {
    const option = pending.pop();
    if (!option) break;
    options.push(option);
    pending.push(...(children.get(option.sectionId) ?? []).toReversed());
  }
  return options;
}

export function sectionFilter(options: SectionOption[], selected: string) {
  if (!selected) return null;
  const option = options.find((s) => s.sectionId === selected);
  return new Set(option?.matchingSectionIds);
}

export function visiblePeople(
  people: Person[],
  locale: string,
  search: string,
  everyone: boolean,
  sections: Set<string> | null,
) {
  const order = new Intl.Collator(locale);
  const match = new Intl.Collator(locale, {
    usage: 'search',
    sensitivity: 'base',
  });
  // Some accents have no precomposed letter. Match whole graphemes so
  // a combining mark cannot push the next letter outside the search window.
  const segmenter = new Intl.Segmenter(locale);
  const graphemes = (value: string) =>
    Array.from(segmenter.segment(value), (part) => part.segment);
  const query = search.trim();
  const width = graphemes(query).length;
  function includes(text: string | null) {
    if (!text) return false;
    const name = graphemes(text);
    for (let i = 0; i <= name.length - width; i++) {
      if (match.compare(name.slice(i, i + width).join(''), query) === 0)
        return true;
    }
    return false;
  }
  return people
    .filter((p) => {
      if (!everyone && !p.sections.length) return false;
      if (sections && !p.sections.some((s) => sections.has(s.sectionId)))
        return false;
      return (
        !query ||
        [p.displayName, p.givenName, p.familyName, p.preferredName].some(
          includes,
        )
      );
    })
    .sort(
      (a, b) =>
        order.compare(a.familyName ?? '', b.familyName ?? '') ||
        order.compare(a.givenName, b.givenName),
    );
}
