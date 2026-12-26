// `attendance_value_def.create` and `attendance_value_def.update` (#34): org-defined attendance values
// with a category, a credit, and `flag_in_debrief` (ADR-024). Credits are exact strings (`'0.500'`).
import { schema, uuidv7 } from '@tactus/db';
import {
  ATTENDANCE_VALUE_DEF_FIELDS,
  CreateAttendanceValueDefInput,
  UpdateAttendanceValueDefInput,
  type AttendanceCategory,
  type AttendanceValueDefField,
} from '@tactus/domain';
import { and, eq, sql } from 'drizzle-orm';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandNotFound, CommandRejected } from '../errors.ts';
import { operatorOnly } from '../people/policies.ts';
import { tenantOf } from '../people/profile.ts';
import { rejectTakenName } from '../structure/shared.ts';

const { attendance, attendanceValueDef, orgSettings } = schema;

/**
 * The tenant's attendance value, or `CommandNotFound`. A category change takes `FOR UPDATE`
 * to conflict with both a mark's foreign key lock (`FOR KEY SHARE`) and leave configuration's
 * `FOR SHARE`.
 */
export async function findAttendanceValueDef(
  tx: CommandTx,
  orgId: string,
  attendanceValueDefId: string,
  lock?: 'share' | 'update',
): Promise<typeof attendanceValueDef.$inferSelect> {
  const query = tx
    .select()
    .from(attendanceValueDef)
    .where(
      and(
        eq(attendanceValueDef.orgId, orgId),
        eq(attendanceValueDef.id, attendanceValueDefId),
      ),
    );
  const [row] = await (lock === undefined ? query : query.for(lock));
  if (!row) throw new CommandNotFound();
  return row;
}

/**
 * Inserts an attendance value and emits `attendance_value_def.defined`. `sortOrder` defaults to one
 * past the last. A taken name is `name_taken`.
 */
export async function createAttendanceValueDef(
  tx: CommandTx,
  ctx: HandlerContext,
  input: CreateAttendanceValueDefInput,
): Promise<{ attendanceValueDefId: string }> {
  const orgId = tenantOf(ctx);
  let sortOrder = input.sortOrder;
  if (sortOrder === undefined) {
    const [last] = await tx
      .select({
        max: sql<number | null>`max(${attendanceValueDef.sortOrder})`,
      })
      .from(attendanceValueDef)
      .where(eq(attendanceValueDef.orgId, orgId));
    sortOrder = (last?.max ?? 0) + 1;
  }
  const attendanceValueDefId = uuidv7(ctx.clock);
  await rejectTakenName('attendance_value_def_name_idx', () =>
    tx.insert(attendanceValueDef).values({
      orgId,
      id: attendanceValueDefId,
      name: input.name,
      color: input.color,
      sortOrder,
      category: input.category,
      credit: input.credit,
      flagInDebrief: input.flagInDebrief ?? false,
    }),
  );
  await tx.emit({
    type: 'attendance_value_def.defined',
    attendanceValueDefId,
    name: input.name,
    category: input.category,
  });
  return { attendanceValueDefId };
}

export const createAttendanceValueDefCommand = defineCommand({
  type: 'attendance_value_def.create',
  scope: 'org',
  input: CreateAttendanceValueDefInput,
  system: ['seed.synthetic'],
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: createAttendanceValueDef,
});

const COLUMNS = {
  name: 'name',
  color: 'color',
  sortOrder: 'sort_order',
  category: 'category',
  credit: 'credit',
  flagInDebrief: 'flag_in_debrief',
} as const satisfies Record<
  Exclude<keyof UpdateAttendanceValueDefInput, 'attendanceValueDefId'>,
  AttendanceValueDefField
>;

/**
 * Changes an attendance value, only in the given fields that differ, and emits
 * `attendance_value_def.changed`. Changing the category of a value any mark uses, or of the org's leave
 * value (#117), is `attendance_value_in_use`; changing its credit is allowed and re-scores history (the audit log keeps
 * the old credit). A taken name is `name_taken`. If nothing differs it writes and emits nothing.
 */
export async function updateAttendanceValueDef(
  tx: CommandTx,
  ctx: HandlerContext,
  input: UpdateAttendanceValueDefInput,
): Promise<{ changed: AttendanceValueDefField[] }> {
  const orgId = tenantOf(ctx);
  const current = await findAttendanceValueDef(
    tx,
    orgId,
    input.attendanceValueDefId,
  );
  const set: Partial<typeof attendanceValueDef.$inferInsert> = {};
  const names = new Set<AttendanceValueDefField>();
  for (const key of Object.keys(COLUMNS) as (keyof typeof COLUMNS)[]) {
    const value = input[key];
    if (value !== undefined && value !== current[key]) {
      Object.assign(set, { [key]: value });
      names.add(COLUMNS[key]);
    }
  }
  const changed = ATTENDANCE_VALUE_DEF_FIELDS.filter((name) => names.has(name));
  if (changed.length === 0) return { changed };
  if (names.has('category')) {
    // Check usage in fresh statements so we see any mark or leave setting committed
    // while we waited for the value lock.
    await findAttendanceValueDef(tx, orgId, current.id, 'update');
    const [used] = await tx
      .select({ id: attendance.id })
      .from(attendance)
      .where(
        and(
          eq(attendance.orgId, orgId),
          eq(attendance.attendanceValueDefId, current.id),
        ),
      )
      .limit(1);
    // The org's leave value (#117) must stay `excused`.
    const [leaveValue] = await tx
      .select({ id: orgSettings.id })
      .from(orgSettings)
      .where(
        and(
          eq(orgSettings.orgId, orgId),
          eq(orgSettings.leaveAttendanceValueId, current.id),
        ),
      );
    if (used || leaveValue) {
      throw new CommandRejected('attendance_value_in_use', { status: 409 });
    }
  }
  await rejectTakenName('attendance_value_def_name_idx', () =>
    tx
      .update(attendanceValueDef)
      .set(set)
      .where(
        and(
          eq(attendanceValueDef.orgId, orgId),
          eq(attendanceValueDef.id, current.id),
        ),
      ),
  );
  await tx.emit({
    type: 'attendance_value_def.changed',
    attendanceValueDefId: current.id,
    changedFields: changed,
  });
  return { changed };
}

export const updateAttendanceValueDefCommand = defineCommand({
  type: 'attendance_value_def.update',
  scope: 'org',
  input: UpdateAttendanceValueDefInput,
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: updateAttendanceValueDef,
});

/** A stored category, as the domain type. */
export const asCategory = (value: string): AttendanceCategory =>
  value as AttendanceCategory;
