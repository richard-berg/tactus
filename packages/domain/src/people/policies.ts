import type { AudienceExpression } from '../audience/index.ts';

export const POLICY_KINDS = [
  'login_access',
  'directory_listing',
  'attendance_tracked',
] as const;
export type PolicyKind = (typeof POLICY_KINDS)[number];
export const REQUIRED_POLICIES = [
  'login_access',
] as const satisfies readonly PolicyKind[];

export const DEFAULT_POLICY_BINDINGS: Readonly<
  Record<PolicyKind, AudienceExpression>
> = {
  login_access: {
    version: 1,
    root: {
      kind: 'or',
      of: [
        { kind: 'hasRole', role: 'org_admin' },
        { kind: 'hasRole', role: 'member' },
      ],
    },
  },
  directory_listing: {
    version: 1,
    root: {
      kind: 'or',
      of: [
        { kind: 'hasRole', role: 'org_admin' },
        { kind: 'hasRole', role: 'member' },
      ],
    },
  },
  attendance_tracked: { version: 1, root: { kind: 'hasRole', role: 'member' } },
};
