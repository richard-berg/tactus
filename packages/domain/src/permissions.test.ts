import { expect, test } from 'vitest';
import {
  ACCESS,
  AREAS,
  ORG_ROLES,
  ROLE_CAPABILITIES,
  SENSITIVE_COLUMN_AREAS,
} from './index.ts';

test('the six built-in roles grant only distinct capabilities in the published catalog', () => {
  expect(AREAS).toEqual([
    'people',
    'schedule',
    'attendance',
    'rosters',
    'auditions',
    'music',
    'mail',
    'comms',
    'production_ops',
    'admin',
  ]);
  expect(ACCESS).toEqual(['read', 'write', 'read_sensitive']);
  expect(ORG_ROLES).toHaveLength(6);
  expect(Object.keys(ROLE_CAPABILITIES)).toHaveLength(6);
  expect(new Set(Object.keys(ROLE_CAPABILITIES))).toEqual(new Set(ORG_ROLES));
  const catalog = AREAS.flatMap((area) =>
    ACCESS.map((access) => `${area}:${access}`),
  );
  expect(ROLE_CAPABILITIES.org_admin).toHaveLength(30);
  expect(new Set(ROLE_CAPABILITIES.org_admin)).toEqual(new Set(catalog));
  for (const grants of Object.values(ROLE_CAPABILITIES)) {
    expect(new Set(grants).size).toBe(grants.length);
    for (const grant of grants) expect(catalog).toContain(grant);
  }
});

test('sensitive access is per area and all three custom columns require people access', () => {
  expect(SENSITIVE_COLUMN_AREAS).toEqual({
    'attendance.attendance_note': 'attendance',
    'leave.leave_reason': 'attendance',
    'audition.audition_notes': 'auditions',
    'org_person.custom': 'people',
    'production.custom': 'people',
    'event.custom': 'people',
    'audit_log.old_row': 'admin',
    'audit_log.new_row': 'admin',
    'global_audit_log.old_row': 'admin',
    'global_audit_log.new_row': 'admin',
    'auth_session.token': 'admin',
    'auth_verification.value': 'admin',
  });
  const holders = (access: 'admin:read' | 'people:read_sensitive') =>
    ORG_ROLES.filter((role) => ROLE_CAPABILITIES[role].includes(access));
  expect(holders('admin:read')).toEqual(['org_admin']);
  expect(holders('people:read_sensitive')).toEqual(['org_admin']);
});
