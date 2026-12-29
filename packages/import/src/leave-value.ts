import { schema, type DbExecutor } from '@tactus/db';
import type { CreateAttendanceValueDefInput } from '@tactus/domain';
import { and, eq } from 'drizzle-orm';

const { attendanceValueDef: value, externalRef, orgSettings } = schema;

export type LeaveValue = Readonly<
  Pick<typeof value.$inferSelect, 'id' | 'name' | 'category' | 'credit'>
>;

/** Match updateOrgSettings' lock order. A batch may write several definitions,
 * so lock all bound values before the first one takes the settings lock. */
export async function lockLeaveSettings(db: DbExecutor, orgId: string) {
  await db
    .select({ id: value.id })
    .from(value)
    .innerJoin(
      externalRef,
      and(
        eq(externalRef.orgId, value.orgId),
        eq(externalRef.entityType, 'attendance_value_def'),
        eq(externalRef.entityId, value.id),
      ),
    )
    .where(eq(value.orgId, orgId))
    .orderBy(value.id)
    .for('no key update', { of: value });
  // An inner join to the configured value would miss an unset settings row.
  await db
    .select({ id: orgSettings.id })
    .from(orgSettings)
    .where(eq(orgSettings.orgId, orgId))
    .for('no key update');
}

/** Preview the configured leave value, then check it again under lock at commit. */
export async function configuredLeaveValue(
  db: DbExecutor,
  orgId: string,
  mode: 'preview' | 'commit' = 'preview',
): Promise<LeaveValue | null> {
  if (mode === 'commit') await lockLeaveSettings(db, orgId);
  // A fresh statement sees any selection committed while acquiring the locks.
  const query = db
    .select({
      id: value.id,
      name: value.name,
      category: value.category,
      credit: value.credit,
    })
    .from(orgSettings)
    .innerJoin(
      value,
      and(
        eq(value.orgId, orgSettings.orgId),
        eq(value.id, orgSettings.leaveAttendanceValueId),
      ),
    )
    .where(eq(orgSettings.orgId, orgId));
  const [row] = await (mode === 'commit'
    ? query.for('share', { of: value })
    : query);
  return row ? Object.freeze(row) : null;
}

/** Leave settings remain local, including the color, order and debrief flag. */
export function matchLeaveValue(
  leave: LeaveValue,
  input: CreateAttendanceValueDefInput,
  existingId: string | undefined,
) {
  if (leave.name !== input.name && leave.id !== existingId) return;
  if (
    (existingId && leave.id !== existingId) ||
    leave.name !== input.name ||
    leave.category !== input.category ||
    leave.credit !== input.credit
  )
    return 'conflict';
  return 'reuse';
}
