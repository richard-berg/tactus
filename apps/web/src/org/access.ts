import type { Capability } from '@tactus/domain';

// Event-level attendance access is a navigation hint. It cannot satisfy
// an org-wide requirement. Each report checks the selected event again.
export const attendanceReportAccess = { event: 'attendance:read' } as const;
export const pipelineAccess = {
  all: ['rosters:read', 'auditions:read'],
} as const;
export type Requirement =
  Capability | typeof attendanceReportAccess | { all: readonly Capability[] };

export function allows(
  requirement: Requirement,
  can: (capability: Capability) => boolean,
  productionAttendance = false,
) {
  if (typeof requirement === 'string') return can(requirement);
  if ('all' in requirement) return requirement.all.every(can);
  return productionAttendance || can(requirement.event);
}
