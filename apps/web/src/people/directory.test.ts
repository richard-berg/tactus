import { expect, test } from 'vitest';
import { orderedSections, sectionFilter, visiblePeople } from './directory.ts';
import type { Person, Section } from './queries.ts';

const parent: Section = {
  ensembleId: 'choir',
  sectionId: 's',
  name: 'Soprano',
  abbreviation: 'S',
  color: null,
  parentSectionId: null,
};
const child = { ...parent, sectionId: 's1', parentSectionId: 's' };
const leaf = { ...parent, sectionId: 's1a', parentSectionId: 's1' };
const person: Person = {
  id: '1',
  displayName: 'Jo',
  givenName: 'José',
  familyName: 'Müller',
  preferredName: 'Jo',
  pronouns: null,
  linked: true,
  sections: [leaf],
};

test('the section filter includes descendants even when no one sings in the parent', () => {
  const options = orderedSections([
    { ...leaf, matchingSectionIds: ['s1a'] },
    { ...parent, matchingSectionIds: ['s', 's1', 's1a'] },
    { ...child, matchingSectionIds: ['s1', 's1a'] },
  ]);
  expect(options.map((option) => option.sectionId)).toEqual(['s', 's1', 's1a']);
  expect(sectionFilter(options, 's')).toEqual(new Set(['s', 's1', 's1a']));
  expect(sectionFilter(options, '')).toBeNull();
  expect(
    sectionFilter([{ ...parent, matchingSectionIds: ['s', 's1', 's1a'] }], 's'),
  ).toEqual(new Set(['s', 's1', 's1a']));
  const unassigned = { ...person, id: '2', sections: [] };
  const people = [person, unassigned];
  expect(visiblePeople(people, 'en', '', false, null)).toEqual([person]);
  expect(visiblePeople(people, 'en', '', true, null)).toEqual(people);
  expect(
    visiblePeople(people, 'en', '', true, sectionFilter(options, 's')),
  ).toEqual([person]);
});

test('accent-insensitive name search supports the given name behind a preferred display name', () => {
  for (const query of ['jose', 'mUlL', 'jo', ' Mu\u0308ller '])
    expect(visiblePeople([person], 'en', query, false, null)).toEqual([person]);
  const first = { ...person, id: '2', givenName: 'Ann' };
  expect(visiblePeople([person, first], 'en', '', false, null)).toEqual([
    first,
    person,
  ]);
});

test('a combining accent with no composed letter works in either the name or the search', () => {
  const accented = { ...person, givenName: 'N\u0308ora' };
  const plain = { ...person, givenName: 'Nora' };
  expect(visiblePeople([accented], 'en', 'NOR', false, null)).toEqual([
    accented,
  ]);
  expect(visiblePeople([plain], 'en', 'N\u0308ora', false, null)).toEqual([
    plain,
  ]);
});
