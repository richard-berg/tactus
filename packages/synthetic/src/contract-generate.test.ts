import { ORG_A } from '@tactus/test-db/fixtures';
import { seasonRange } from '@tactus/domain';
import { expect, test } from 'vitest';
import { ZodError } from 'zod';
import { generateOrg } from './generate.ts';
import { PRESETS } from './shape.ts';
import { at } from './testing/helpers.ts';
import { validateSyntheticOrg } from './validate.ts';

const seed = 'org-options';

test.each([
  ['a UUIDv4', { orgId: '01920000-0000-4000-8000-00000000000a' }],
  ['a malformed org ID', { orgId: 'not-a-uuid' }],
  ['a blank name', { name: '  \t ' }],
  ['a name longer than 120 characters', { name: 'C'.repeat(121) }],
])('generateOrg rejects %s synchronously', (_description, options) => {
  expect(() => generateOrg({ seed, ...options })).toThrow(ZodError);
});

test('generateOrg uses the lowercase UUIDv7 for the org and its rows', () => {
  const plan = generateOrg({ seed, orgId: ORG_A.toUpperCase() });
  expect(plan.orgId).toBe(ORG_A);
  expect(at(plan.rows.org).id).toBe(ORG_A);
  expect(at(plan.rows.orgPerson).orgId).toBe(ORG_A);
});

test('generateOrg trims the planned name as org.create does', () => {
  const plan = generateOrg({ seed, name: '  Choir  ' });
  expect(at(plan.rows.org).name).toBe('Choir');
});

test('generateOrg accepts 120 characters after trimming', () => {
  const name = 'C'.repeat(120);
  const plan = generateOrg({ seed, name: ` ${name} ` });
  expect(at(plan.rows.org).name).toBe(name);
});

test('the historical alum is neither a director nor a Board member when all singers return', () => {
  // Three Board seats cover the singer and both current staff members.
  const { rows, handles } = generateOrg({
    seed,
    shape: { ...PRESETS.tiny, activeMembers: 1, returnRate: 1 },
  });
  const board = at(rows.personGroup.filter((g) => g.name === 'Board'));
  const seats = rows.groupMembership.filter((m) => m.groupId === board.id);
  expect(seats).toHaveLength(3);
  expect(seats.map((m) => m.orgPersonId)).not.toContain(handles.alum);
  const directors = rows.position.filter((p) => p.category === 'Staff');
  const holders = rows.positionHolder.filter((h) =>
    directors.some((p) => p.id === h.positionId),
  );
  expect(holders).toHaveLength(2);
  expect(holders.map((h) => h.orgPersonId)).not.toContain(handles.alum);
});

test.each([
  { activeMembers: 1, returnRate: 1 },
  { activeMembers: 12, returnRate: 1 },
  { activeMembers: 12, returnRate: 0.99 },
  { activeMembers: 12, returnRate: 0.75 },
  { activeMembers: 12, returnRate: 0 },
])(
  'retains the rounded share of $activeMembers singers at rate $returnRate and keeps an alum',
  ({ activeMembers, returnRate }) => {
    const shape = {
      ...PRESETS.tiny,
      pastSeasons: 3,
      activeMembers,
      returnRate,
    };
    const org = generateOrg({ seed, shape });
    expect(validateSyntheticOrg(org)).toEqual([]);
    let previous: Set<string> | undefined;
    for (const season of org.rows.season.slice(0, -1)) {
      const { from } = seasonRange(season, shape.timeZone);
      const singers = org.rows.sectionAssignment
        .filter((a) => a.validDuring.from.equals(from))
        .map((a) => a.orgPersonId);
      expect(singers).toHaveLength(activeMembers);
      const prior = previous;
      if (prior) {
        expect(singers.filter((id) => prior.has(id))).toHaveLength(
          Math.round(activeMembers * returnRate),
        );
      }
      previous = new Set(singers);
    }
  },
);
