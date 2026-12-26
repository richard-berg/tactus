import { expect, test } from 'vitest';
import { generateOrg } from './generate.ts';
import { at } from './testing/helpers.ts';
import { VALIDATION_RULES, validateSyntheticOrg } from './validate.ts';

const OTHER = '01920000-0000-7000-8000-0000000000ff';

function brokenPlan() {
  const org = generateOrg({ seed: 'validation-scan', shape: 'tiny' });
  const { rows } = org;
  const assignment = at(rows.sectionAssignment);
  rows.sectionAssignment.push({
    ...assignment,
    orgId: OTHER,
    sectionId: OTHER,
  });
  const audition = at(rows.audition);
  audition.inquiredAt = org.anchor.add({ minutes: 1 });

  const person = at(rows.person);
  const orgPerson = at(rows.orgPerson);
  orgPerson.phone = 'invalid-phone';
  orgPerson.custom = { note: orgPerson.phone };
  person.email = 'invalid-email';
  rows.policyBinding.length = 0;
  return { org, assignment, audition, person, orgPerson };
}

test('problems follow rule and table order and identify rows only by ID', () => {
  const { org, assignment, audition, person, orgPerson } = brokenPlan();
  expect(validateSyntheticOrg(org)).toEqual([
    `orgId: sectionAssignment ${assignment.id}`,
    `uniqueIds: sectionAssignment ${assignment.id}`,
    `references: sectionAssignment ${assignment.id}`,
    `noOverlap: sectionAssignment ${assignment.id}`,
    `notAfterAnchor: audition ${audition.id}`,
    `syntheticContact: person ${person.id}`,
    `syntheticContact: orgPerson ${orgPerson.id}`,
    `sensitivePrefix: orgPerson ${orgPerson.id}`,
    `loginAccess: policyBinding ${org.orgId}`,
  ]);
});

test('standalone checks give the same ordered problems as aggregate validation', () => {
  const { org } = brokenPlan();
  expect(VALIDATION_RULES.flatMap((rule) => rule.check(org))).toEqual(
    validateSyntheticOrg(org),
  );
});

test('validation sees rows added to and removed from the same plan', () => {
  const org = generateOrg({ seed: 'validation-mutation', shape: 'tiny' });
  const person = at(org.rows.person);
  expect(validateSyntheticOrg(org)).toEqual([]);

  org.rows.person.push({ ...person });
  expect(validateSyntheticOrg(org)).toEqual([`uniqueIds: person ${person.id}`]);

  org.rows.person.pop();
  expect(validateSyntheticOrg(org)).toEqual([]);
});
