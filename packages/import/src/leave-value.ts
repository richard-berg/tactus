import { schema, type DbExecutor } from '@tactus/db';
import type { CreateAttendanceValueDefInput } from '@tactus/domain';
import { and, eq } from 'drizzle-orm';

const { attendanceValueDef: value, orgSettings } = schema;

export type LeaveValue = Readonly<
  Pick<typeof value.$inferSelect, 'id' | 'name' | 'category' | 'credit'>
>;

/** At commit, read the value in a fresh statement after lockLeaveSettings. */
export async function configuredLeaveValue(
  db: DbExecutor,
  orgId: string,
  lock?: 'share',
): Promise<LeaveValue | null> {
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
  const [row] = await (lock ? query.for(lock, { of: value }) : query);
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
