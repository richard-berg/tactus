import { expect, test, vi } from 'vitest';
import { generateOrg } from './generate.ts';
import { at } from './testing/helpers.ts';
import { VALIDATION_RULES, validateSyntheticOrg } from './validate.ts';

const OTHER = '01920000-0000-7000-8000-0000000000ff';

test('aggregate and standalone checks report only IDs in rule and row order', () => {
  const org = generateOrg({ seed: 'validation-scan', shape: 'tiny' });
  const { rows } = org;
  const person = at(rows.orgPerson);
  const assignment = at(rows.sectionAssignment);
  const audition = at(rows.audition);

  rows.orgPerson.push({
    ...person,
    orgId: OTHER,
    personId: OTHER,
    phone: 'invalid-phone',
    custom: { note: 'unprefixed-test-note' },
  });
  rows.sectionAssignment.push({
    ...assignment,
    orgId: OTHER,
    sectionId: OTHER,
  });
  audition.inquiredAt = org.anchor.add({ hours: 1 });
  rows.policyBinding.length = 0;

  const expected = [
    `orgId: orgPerson ${person.id}`,
    `orgId: sectionAssignment ${assignment.id}`,
    `uniqueIds: orgPerson ${person.id}`,
    `uniqueIds: sectionAssignment ${assignment.id}`,
    `references: orgPerson ${person.id}`,
    `references: sectionAssignment ${assignment.id}`,
    `noOverlap: sectionAssignment ${assignment.id}`,
    `notAfterAnchor: audition ${audition.id}`,
    `syntheticContact: orgPerson ${person.id}`,
    `sensitivePrefix: orgPerson ${person.id}`,
    `loginAccess: policyBinding ${org.orgId}`,
  ];
  expect(validateSyntheticOrg(org)).toEqual(expected);
  expect(VALIDATION_RULES.flatMap((rule) => rule.check(org))).toEqual(expected);
});

test('validation sees rows added to and removed from the same plan', () => {
  const org = generateOrg({ seed: 'mutation', shape: 'tiny' });
  const ensembles = org.rows.ensemble;
  const row = at(ensembles);
  expect(validateSyntheticOrg(org)).toEqual([]);

  ensembles.push({ ...row });
  expect(validateSyntheticOrg(org)).toEqual([`uniqueIds: ensemble ${row.id}`]);

  ensembles.pop();
  expect(validateSyntheticOrg(org)).toEqual([]);
});

test('standalone and aggregate calls use the replacement uniqueIds check with just the org', () => {
  const org = generateOrg({ seed: 'registry', shape: 'tiny' });
  const uniqueIds = VALIDATION_RULES.find((rule) => rule.name === 'uniqueIds');
  if (!uniqueIds) throw new Error('missing uniqueIds rule');
  const marker = `uniqueIds: org ${org.orgId}`;
  const check = vi.spyOn(uniqueIds, 'check');
  try {
    check.mockImplementation((input, prior: string[] = []) => {
      expect(input).toBe(org);
      return prior.concat(marker);
    });
    expect(uniqueIds.check(org)).toEqual([marker]);
    expect(validateSyntheticOrg(org)).toEqual([marker]);
    expect(check.mock.calls.map((args) => args.length)).toEqual([1, 1]);
    expect(check.mock.contexts[0]).toBe(uniqueIds);
    expect(check.mock.contexts[1]).toBe(uniqueIds);
  } finally {
    check.mockRestore();
  }
});
