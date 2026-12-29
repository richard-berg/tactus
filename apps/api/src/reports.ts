import {
  CommandForbidden,
  createPermissions,
  defaultResolver,
  reportPermissions,
} from '@tactus/commands';
import {
  canViewAttendanceReport,
  createReportKindRegistry,
  preRehearsalReportKind,
  pipelineReportKind,
  rehearsalDebriefReportKind,
} from '@tactus/notify';

import type { requireOrg } from './org.ts';

// Resolve the event and check its current permission in the same read
// transaction. A second connection risks both stale access and pool deadlock.
export function authorizeAttendanceReport(
  db: Parameters<typeof createPermissions>[0],
  ctx: ReturnType<typeof requireOrg>,
) {
  return async (id: string) => {
    const permissions = createPermissions(db, {
      orgPersonId: ctx.orgPersonId,
      at: ctx.wallClock.now(),
      resolver: defaultResolver,
      logger: ctx.log,
    });
    if (!(await canViewAttendanceReport(permissions, { type: 'event', id })))
      throw new CommandForbidden();
  };
}

// Both entrypoints register the same code-owned kinds.
export function productReports() {
  return createReportKindRegistry(
    [preRehearsalReportKind, pipelineReportKind, rehearsalDebriefReportKind],
    reportPermissions,
  );
}
