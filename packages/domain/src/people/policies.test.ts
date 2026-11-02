import { expect, test } from 'vitest';
import { parseAudienceExpression } from '../audience/index.ts';
import {
  DEFAULT_POLICY_BINDINGS,
  POLICY_KINDS,
  REQUIRED_POLICIES,
} from './policies.ts';

test('every Phase 0 policy has one valid default, and required policies are known', () => {
  expect(Object.keys(DEFAULT_POLICY_BINDINGS)).toEqual([...POLICY_KINDS]);
  expect(REQUIRED_POLICIES).toEqual(['login_access']);
  for (const audience of Object.values(DEFAULT_POLICY_BINDINGS)) {
    expect(parseAudienceExpression(audience)).toEqual({
      ok: true,
      value: audience,
    });
  }
});
