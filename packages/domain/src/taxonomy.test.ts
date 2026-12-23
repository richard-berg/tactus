import { describe, expect, test } from 'vitest';
import {
  CreateGroupInput,
  GrantRoleInput,
  isValidRoleScope,
  ORG_ROLES,
  UpdatePositionInput,
} from './index.ts';

const G = '01920000-0000-7000-8000-0000000000c1';
const P = '01920000-0000-7000-8000-0000000000c2';

describe('isValidRoleScope() (decision 8)', () => {
  const scopes = {
    'org-wide': { scopeGroupId: null, productionId: null },
    group: { scopeGroupId: G, productionId: null },
    production: { scopeGroupId: null, productionId: P },
    both: { scopeGroupId: G, productionId: P },
  } as const;
  // The scopes each role accepts.
  const expected: Record<string, (keyof typeof scopes)[]> = {
    org_admin: ['org-wide'],
    member: ['org-wide'],
    section_leader: ['org-wide', 'group'],
    production_manager: ['production'],
    librarian: ['org-wide', 'group'],
    membership_coordinator: ['org-wide', 'group'],
  };

  test.each(ORG_ROLES)('%s', (role) => {
    const accepted = (Object.keys(scopes) as (keyof typeof scopes)[]).filter(
      (scope) => isValidRoleScope(role, scopes[scope]),
    );
    expect(accepted).toEqual(expected[role]);
  });
});

test('inputs reject an unknown role and an empty position patch, quoting nothing', () => {
  const canary = 'Synthetic-canary-4417';
  const role = GrantRoleInput.safeParse({ orgPersonId: G, role: canary });
  expect(role.success).toBe(false);
  expect(JSON.stringify(role.error?.issues)).not.toContain(canary);
  expect(UpdatePositionInput.safeParse({ positionId: G }).success).toBe(false);
  expect(
    UpdatePositionInput.safeParse({ positionId: G, maxHolders: null }).success,
  ).toBe(true);
});

test('group.create takes an expression exactly for an expression group', () => {
  const expression = { version: 1 };
  const valid = (input: object) =>
    CreateGroupInput.safeParse({ name: 'Synthetic', ...input }).success;
  expect(valid({})).toBe(true);
  expect(valid({ kind: 'manual' })).toBe(true);
  expect(valid({ kind: 'expression', expression })).toBe(true);
  expect(valid({ kind: 'expression' })).toBe(false);
  expect(valid({ expression })).toBe(false);
  expect(valid({ kind: 'manual', expression })).toBe(false);
});
