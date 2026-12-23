import { Temporal } from '@tactus/clock';
import { canary } from '@tactus/observability/testing';
import { expect, test } from 'vitest';
import { generateOrg } from './generate.ts';
import { at, byId } from './testing/helpers.ts';
import type { SyntheticOrg } from './types.ts';
import { validateSyntheticOrg } from './validate.ts';

const OTHER = '01920000-0000-7000-8000-0000000000ff';
const AFTER = Temporal.Instant.from('2030-01-01T00:00:00Z');

/** Breaks a fresh tiny plan and returns the problems and the ID of the broken row. */
function broken(breakIt: (org: SyntheticOrg, secret: string) => string) {
  const org = generateOrg({ seed: 'broken' });
  const secret = canary('value');
  const id = breakIt(org, secret);
  const problems = validateSyntheticOrg(org);
  expect(problems.join('\n')).not.toContain(secret);
  return { problems, id };
}

const cases: [string, string, (org: SyntheticOrg, secret: string) => string][] =
  [
    [
      'orgId',
      'ensemble',
      (org, secret) => {
        const row = at(org.rows.ensemble);
        Object.assign(row, { orgId: OTHER, name: secret });
        return row.id;
      },
    ],
    [
      'uniqueIds',
      'orgPerson',
      (org, secret) => {
        const row = at(org.rows.orgPerson);
        org.rows.orgPerson.push({ ...row, givenName: secret });
        return row.id;
      },
    ],
    [
      'references',
      'sectionAssignment',
      (org) => {
        const row = at(org.rows.sectionAssignment);
        row.sectionId = OTHER;
        return row.id;
      },
    ],
    [
      'noOverlap',
      'sectionAssignment',
      (org) => {
        const row = at(org.rows.sectionAssignment);
        org.rows.sectionAssignment.push({ ...row, id: OTHER });
        return OTHER;
      },
    ],
    [
      'noOverlap',
      'roleAssignment',
      (org) => {
        const row = at(org.rows.roleAssignment);
        org.rows.roleAssignment.push({ ...row, id: OTHER });
        return OTHER;
      },
    ],
    [
      'productionState',
      'production',
      (org, secret) => {
        const row = byId(org.rows.production, org.handles.currentProduction);
        Object.assign(row, { state: 'completed', name: secret });
        return row.id;
      },
    ],
    [
      'seasons',
      'season',
      (org, secret) => {
        const row = byId(org.rows.season, org.handles.nextSeason);
        Object.assign(row, {
          startsOn: row.startsOn.add({ days: 1 }),
          name: secret,
        });
        return row.id;
      },
    ],
    [
      'notAfterAnchor',
      'roleAssignment',
      (org) => {
        const row = at(org.rows.roleAssignment);
        row.validDuring = { from: AFTER, to: null };
        return row.id;
      },
    ],
    [
      'syntheticContact',
      'person',
      (org, secret) => {
        const row = at(org.rows.person);
        row.email = `${secret}@real.org`;
        return row.id;
      },
    ],
    [
      'syntheticContact',
      'orgPerson',
      (org, secret) => {
        const row = at(org.rows.orgPerson);
        row.phone = secret;
        return row.id;
      },
    ],
    [
      'sensitivePrefix',
      'orgPerson',
      (org, secret) => {
        const row = at(org.rows.orgPerson);
        row.custom = { note: secret };
        return row.id;
      },
    ],
    [
      'loginAccess',
      'policyBinding',
      (org) => {
        org.rows.policyBinding.length = 0;
        return org.orgId;
      },
    ],
    [
      'handles',
      'orgPerson',
      (org) => {
        org.handles.unlinked = org.handles.admin;
        return org.handles.admin;
      },
    ],
    [
      'handles',
      'event',
      (org) => {
        org.handles.retreat = org.handles.nextRehearsal;
        return org.handles.nextRehearsal;
      },
    ],
  ];

test.each(cases)(
  'the %s rule reports a broken %s row by id, never by value',
  (rule, table, breakIt) => {
    const { problems, id } = broken(breakIt);
    expect(problems).toContain(`${rule}: ${table} ${id}`);
  },
);

test('a prefixed sensitive value and an empty custom object pass', () => {
  const org = generateOrg({ seed: 'broken' });
  at(org.rows.orgPerson).custom = { note: 'SYNTHETIC-SENSITIVE: ok' };
  expect(validateSyntheticOrg(org)).toEqual([]);
});

test('a missing handle is reported', () => {
  const org = generateOrg({ seed: 'broken' });
  org.handles.alum = OTHER;
  expect(validateSyntheticOrg(org)).toContain(`handles: orgPerson ${OTHER}`);
});
