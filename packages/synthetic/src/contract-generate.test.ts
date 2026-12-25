import { ORG_A } from '@tactus/test-db/fixtures';
import { expect, test } from 'vitest';
import { ZodError } from 'zod';
import { generateOrg } from './generate.ts';
import { at } from './testing/helpers.ts';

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
