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

import { activeAt, schema, type DbExecutor } from '@tactus/db';
import { and, eq, isNotNull } from 'drizzle-orm';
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

const { roleAssignment } = schema;
// Org reads include group-scoped readers. A production-only grant never
// promotes a manager to an org reader. Check the candidate assignments
// through the normal checker at the wall clock, within this read snapshot.
export async function attendanceScope(
  db: DbExecutor,
  ctx: ReturnType<typeof requireOrg>,
) {
  const at = ctx.wallClock.now();
  const permissions = createPermissions(db, {
    orgPersonId: ctx.orgPersonId,
    at,
    resolver: defaultResolver,
    logger: ctx.log,
  });
  const capabilities = await permissions.orgCapabilities();
  if (capabilities.has('attendance:read'))
    return { capabilities, productionIds: null };
  const candidates = await db
    .select({ productionId: roleAssignment.productionId })
    .from(roleAssignment)
    .where(
      and(
        eq(roleAssignment.orgId, ctx.org.id),
        eq(roleAssignment.orgPersonId, ctx.orgPersonId),
        activeAt(roleAssignment.validDuring, at),
        isNotNull(roleAssignment.productionId),
      ),
    )
    .groupBy(roleAssignment.productionId);
  const ids: string[] = [];
  for (const { productionId } of candidates) {
    if (
      productionId &&
      (await permissions.can('attendance:read', {
        kind: 'production',
        productionId,
      }))
    )
      ids.push(productionId);
  }
  return { capabilities, productionIds: ids };
}

// Both entrypoints register the same code-owned kinds.
export function productReports() {
  return createReportKindRegistry(
    [preRehearsalReportKind, pipelineReportKind, rehearsalDebriefReportKind],
    reportPermissions,
  );
}
