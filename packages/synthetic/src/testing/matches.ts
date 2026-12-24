// What a seeded org must match in its plan.
import { expect } from 'vitest';
import { type SeededOrg, type SyntheticOrg } from '../index.ts';
import { SYNTHETIC_TABLE_KEYS } from '../types.ts';
import { canonical } from './helpers.ts';
import { expectedCells, onLeave, tracked } from './participation.ts';

/** The plan row with every plan ID replaced by the seeded one. */
function translate(row: unknown, ids: ReadonlyMap<string, string>): string {
  return canonical(row).replaceAll(UUID, (id) => ids.get(id) ?? id);
}
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/** The `<person> <event>` pairs, in plan IDs, that an approved leave of the plan covers. */
function planCovered(plan: SyntheticOrg): string[] {
  return expectedCells(plan)
    .filter((c) => tracked(plan, c.event) && onLeave(plan, c))
    .map((c) => `${c.orgPersonId} ${c.event.id}`);
}

/** The one kind of row the plan doesn't have: leave marks, on exactly the covered events. */
function expectLeaveMarks(plan: SyntheticOrg, seeded: SeededOrg) {
  const actual = (id: string) => seeded.planToActual.get(id) ?? id;
  const marks = seeded.rows.attendance.filter((a) => a.source === 'leave');
  expect(marks.map((a) => `${a.orgPersonId} ${a.eventId}`).sort()).toEqual(
    planCovered(plan)
      .map((pair) => pair.split(' ').map(actual).join(' '))
      .sort(),
  );
  expect(seeded.rows.attendance).toHaveLength(
    plan.rows.attendance.length + marks.length,
  );
  const value = plan.rows.attendanceValueDef.find((d) => d.name === 'Leave');
  const leaves = byIdMap(seeded.rows.leave);
  for (const mark of marks) {
    const leave = leaves.get(mark.leaveId ?? '');
    expect([
      mark.attendanceValueDefId,
      mark.attendanceNote,
      leave?.orgPersonId,
      leave?.status,
      String(mark.recordedAt),
    ]).toEqual([
      actual(value?.id ?? ''),
      null,
      mark.orgPersonId,
      'approved',
      String(leave?.approvedAt),
    ]);
  }
}
const byIdMap = <T extends { id: string }>(rows: readonly T[]) =>
  new Map(rows.map((r) => [r.id, r]));

export function expectMatches(plan: SyntheticOrg, seeded: SeededOrg) {
  for (const key of SYNTHETIC_TABLE_KEYS) {
    const actual = new Map(
      seeded.rows[key].map((row) => [row.id, canonical(row)]),
    );
    for (const row of plan.rows[key]) {
      const id = seeded.planToActual.get(row.id);
      expect(id, key).toBeDefined();
      expect(actual.get(id ?? ''), key).toBe(
        translate(row, seeded.planToActual),
      );
    }
    if (!['orgSettings', 'policyBinding', 'attendance'].includes(key))
      expect(seeded.rows[key], key).toHaveLength(plan.rows[key].length);
  }
  expect(seeded.rows.orgSettings).toEqual([
    expect.objectContaining({
      orgId: seeded.orgId,
      rsvpPartialEnabled: true,
      absenceRounding: 'floor',
      leaveAttendanceValueId: seeded.rows.attendanceValueDef.find(
        (d) => d.name === 'Leave',
      )?.id,
    }),
  ]);
  expectLeaveMarks(plan, seeded);
  expect(seeded.rows.policyBinding.map((b) => b.policy).sort()).toEqual([
    'attendance_tracked',
    'directory_listing',
    'login_access',
  ]);
  for (const [name, planId] of Object.entries<string>({ ...plan.handles }))
    expect(seeded.handles[name as keyof SeededOrg['handles']]).toBe(
      seeded.planToActual.get(planId),
    );
}
