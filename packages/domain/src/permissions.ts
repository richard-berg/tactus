import type { OrgRole } from './taxonomy.ts';

export const AREAS = [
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
] as const;
export type Area = (typeof AREAS)[number];

export const ACCESS = ['read', 'write', 'read_sensitive'] as const;
export type Access = (typeof ACCESS)[number];
export type Capability = `${Area}:${Access}`;

/** Domain model §5. Grants are independent, including write without read for comms. */
export const ROLE_CAPABILITIES: Readonly<
  Record<OrgRole, readonly Capability[]>
> = {
  org_admin: AREAS.flatMap((area) =>
    ACCESS.map((access): Capability => `${area}:${access}`),
  ),
  member: ['people:read', 'schedule:read', 'music:read'],
  section_leader: [
    'people:read',
    'schedule:read',
    'attendance:read',
    'attendance:write',
    'attendance:read_sensitive',
    'rosters:read',
  ],
  production_manager: [
    'people:read',
    'schedule:read',
    'schedule:write',
    'attendance:read',
    'rosters:read',
    'rosters:write',
    'music:read',
    'comms:write',
    'production_ops:read',
    'production_ops:write',
  ],
  librarian: ['people:read', 'schedule:read', 'music:read', 'music:write'],
  membership_coordinator: [
    'people:read',
    'people:write',
    'schedule:read',
    'attendance:read',
    'rosters:read',
    'auditions:read',
    'auditions:write',
    'auditions:read_sensitive',
  ],
};

/** SQL names. Future native sensitive profile fields belong to people too.
 * Classifying global audit rows grants no SQL privileges. */
export const SENSITIVE_COLUMN_AREAS = {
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
  // Classification only. Global credentials stay private to the auth adapter.
  'auth_session.token': 'admin',
  'auth_verification.value': 'admin',
} as const satisfies Record<`${string}.${string}`, Area>;
