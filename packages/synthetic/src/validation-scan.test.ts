import { expect, test, vi } from 'vitest';
import { generateOrg } from './generate.ts';
import { at } from './testing/helpers.ts';
import { VALIDATION_RULES, validateSyntheticOrg } from './validate.ts';

const OTHER = '01920000-0000-7000-8000-0000000000ff';

function ruleNamed(name: string) {
  const rule = VALIDATION_RULES.find((candidate) => candidate.name === name);
  if (!rule) throw new Error('missing validation rule');
  return rule;
}

test('aggregate and standalone diagnostics contain only IDs in rule and row order', () => {
  const org = generateOrg({ seed: 'validation-scan', shape: 'tiny' });
  const { rows } = org;
  const person = at(rows.orgPerson);
  const assignment = at(rows.sectionAssignment);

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
  const audition = at(rows.audition);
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

test('aggregate and standalone checks read non-enumerable rows', () => {
  const org = generateOrg({ seed: 'non-enumerable', shape: 'tiny' });
  Object.defineProperty(org, 'rows', { enumerable: false });

  expect(VALIDATION_RULES.flatMap((rule) => rule.check(org))).toEqual([]);
  expect(validateSyntheticOrg(org)).toEqual([]);
});

test('a defaulting proxy cannot hide a sensitive prefix violation', () => {
  const org = generateOrg({ seed: 'defaulting-proxy', shape: 'tiny' });
  const person = at(org.rows.orgPerson);
  person.custom = { note: 'unprefixed-test-note' };
  const plan = new Proxy(org, {
    get(target, key, receiver): unknown {
      return key in target ? Reflect.get(target, key, receiver) : [];
    },
  });

  const expected = [`sensitivePrefix: orgPerson ${person.id}`];
  expect(VALIDATION_RULES.flatMap((rule) => rule.check(plan))).toEqual(
    expected,
  );
  expect(validateSyntheticOrg(plan)).toEqual(expected);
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
  const uniqueIds = ruleNamed('uniqueIds');
  const marker = `uniqueIds: org ${org.orgId}`;
  const check = vi.spyOn(uniqueIds, 'check');
  try {
    check.mockImplementation((input, prior: string[] = []) => {
      expect(input).toBe(org);
      return prior.concat(marker);
    });
    Object.defineProperty(check, 'call', { value: () => [] });
    expect(uniqueIds.check(org)).toEqual([marker]);
    expect(validateSyntheticOrg(org)).toEqual([marker]);
    expect(check.mock.calls.map((args) => args.length)).toEqual([1, 1]);
    expect(check.mock.contexts[0]).toBe(uniqueIds);
    expect(check.mock.contexts[1]).toBe(uniqueIds);
  } finally {
    check.mockRestore();
  }
});

test.each(['uniqueIds', 'seasons'])(
  'later checks see a person replaced by the %s check, even with the same ID',
  (name) => {
    const plan = () => generateOrg({ seed: 'replace-person', shape: 'tiny' });
    const org = plan();
    const other = plan();
    const id = at(org.rows.orgPerson).id;
    const check = vi.spyOn(ruleNamed(name), 'check');
    try {
      check.mockImplementation(({ rows }) => {
        rows.orgPerson[0] = { ...at(rows.orgPerson), phone: 'invalid-phone' };
        return [];
      });
      const standalone = VALIDATION_RULES.flatMap((rule) => rule.check(other));
      expect(standalone).toEqual([`syntheticContact: orgPerson ${id}`]);
      expect(validateSyntheticOrg(org)).toEqual(standalone);
    } finally {
      check.mockRestore();
    }
  },
);

test('a built-in rule can observe a row replacement made by an earlier read', () => {
  const org = generateOrg({ seed: 'replaced', shape: 'tiny' });
  const person = at(org.rows.orgPerson);
  const replacement = { ...person, phone: 'invalid-phone' };
  const orgId = person.orgId;
  Object.defineProperty(person, 'orgId', {
    get() {
      org.rows.orgPerson[0] = replacement;
      return orgId;
    },
  });
  expect(validateSyntheticOrg(org)).toEqual([
    `syntheticContact: orgPerson ${person.id}`,
  ]);
});

test('a check getter can replace a row before returning the original function', () => {
  const org = generateOrg({ seed: 'getter', shape: 'tiny' });
  const rule: { check: (org: ReturnType<typeof generateOrg>) => string[] } =
    ruleNamed('uniqueIds');
  const original = Object.getOwnPropertyDescriptor(rule, 'check');
  if (!original) throw new Error('missing check');
  const person = at(org.rows.orgPerson);
  let reads = 0;
  try {
    Object.defineProperty(rule, 'check', {
      configurable: true,
      get() {
        reads++;
        org.rows.orgPerson[0] = { ...person, phone: 'invalid-phone' };
        Object.defineProperty(rule, 'check', original);
        return rule.check;
      },
    });
    expect(validateSyntheticOrg(org)).toEqual([
      `syntheticContact: orgPerson ${person.id}`,
    ]);
    expect(reads).toBe(1);
  } finally {
    Object.defineProperty(rule, 'check', original);
  }
});

test('row enumeration ignores holes and additions past the initial length', () => {
  const org = generateOrg({ seed: 'sparse', shape: 'tiny' });
  const rows = org.rows.orgPerson;
  const person = at(rows);
  rows.length++;
  Object.defineProperty(rows, 0, {
    get() {
      rows.push(person);
      return person;
    },
  });
  expect(ruleNamed('uniqueIds').check(org)).toEqual([]);
});

test('references refreshes rows after collecting IDs', () => {
  const org = generateOrg({ seed: 'references', shape: 'tiny' });
  const person = at(org.rows.orgPerson);
  const replacement = { ...person, personId: OTHER };
  Object.defineProperty(person, 'id', {
    get() {
      org.rows.orgPerson[0] = replacement;
      return replacement.id;
    },
  });
  expect(ruleNamed('references').check(org)).toEqual([
    `references: orgPerson ${replacement.id}`,
  ]);
});
