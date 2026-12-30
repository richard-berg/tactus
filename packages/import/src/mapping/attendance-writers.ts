import {
  CommandNotFound,
  CommandRejected,
  configureAttendancePolicy,
  createAttendanceValueDef,
  createRosterStateDef,
  importAttendanceCell,
  importRsvpCell,
  lockLeaveSettings,
  recordRosterHistory,
  setRosterEventOverride,
  tenantOf,
  updateAttendanceValueDef,
  updateOrgSettings,
  updateRosterStateDef,
  type CellWriteResult,
  type CommandTx,
} from '@tactus/commands';
import { getOrgSettings, schema } from '@tactus/db';
import {
  ATTENDANCE_POLICY_PRESETS,
  CreateAttendanceValueDefInput,
  CreateRosterStateDefInput,
  RecordAttendanceInput,
  RecordRsvpInput,
  SetRosterStateInput,
} from '@tactus/domain';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { defineWriter, type EntityWriter } from '../framework/index.ts';
import { configuredLeaveValue, matchLeaveValue } from '../leave-value.ts';
import { history, recorded, resolve, updated } from './writers.ts';

const { attendance, rosterEventOverride, rsvp } = schema;
const entryRefs = SetRosterStateInput.omit({ at: true })
  .extend({ rosterStateDefId: z.uuid() })
  .strict();
const personEvent = RecordRsvpInput.pick({
  orgPersonId: true,
  eventId: true,
}).strict();
const markRefs = RecordAttendanceInput.pick({
  orgPersonId: true,
  eventId: true,
  attendanceValueDefId: true,
}).strict();

function cell(
  table: typeof attendance | typeof rsvp | typeof rosterEventOverride,
  orgId: string,
  ids: z.infer<typeof personEvent>,
) {
  return and(
    eq(table.orgId, orgId),
    eq(table.orgPersonId, ids.orgPersonId),
    eq(table.eventId, ids.eventId),
  );
}

export const rosterWriters: readonly EntityWriter<unknown>[] = [
  defineWriter({
    op: 'roster_state_def.upsert',
    entityType: 'roster_state_def',
    input: CreateRosterStateDefInput.strict(),
    async write(tx, ctx, { input, existingId }) {
      if (existingId)
        return updated(
          existingId,
          await updateRosterStateDef(tx, ctx, {
            rosterStateDefId: existingId,
            ...input,
          }),
        );
      const { rosterStateDefId } = await createRosterStateDef(tx, ctx, input);
      return { id: rosterStateDefId, outcome: 'created' };
    },
  }),
  defineWriter({
    op: 'roster_entry.record',
    entityType: 'roster_entry',
    input: history,
    async write(tx, ctx, { input, refs, existingId }) {
      const result = await recordRosterHistory(tx, ctx, {
        ...resolve(entryRefs, refs),
        ...input,
        existingId,
      });
      return recorded(result.rosterEntryId, existingId, result.unchanged);
    },
  }),
  defineWriter({
    op: 'roster_override.upsert',
    entityType: 'roster_event_override',
    input: z.strictObject({ category: z.literal('off_roster') }),
    async write(tx, ctx, { input, refs, existingId }) {
      const ids = resolve(personEvent, refs);
      const { changed } = await setRosterEventOverride(tx, ctx, {
        ...ids,
        ...input,
      });
      const [row] = await tx
        .select({ id: rosterEventOverride.id })
        .from(rosterEventOverride)
        .where(cell(rosterEventOverride, tenantOf(ctx), ids));
      if (!row) throw new CommandNotFound();
      return recorded(row.id, existingId, changed ? undefined : true);
    },
  }),
];

const settingsRefs = z.strictObject({
  leaveAttendanceValueId: z.uuid().optional(),
});
const policyRefs = z.strictObject({ ensembleId: z.uuid() });

// A preset can adopt a local value before leave is configured. On retry the
// binding takes precedence, even if the value has since been renamed.
async function defaultLeaveCandidate(
  tx: CommandTx,
  orgId: string,
  name: string,
  existingId: string | undefined,
) {
  const { attendanceValueDef: value } = schema;
  const [candidate] = await tx
    .select()
    .from(value)
    .where(
      and(
        eq(value.orgId, orgId),
        existingId ? eq(value.id, existingId) : eq(value.name, name),
      ),
    )
    .for('share');
  if (!candidate && existingId) throw new CommandNotFound();
  return candidate;
}

// Count against the original read even if a concurrent write won the insert.
// Only applied writes guarantee the ID. An unlocked read can go stale.
async function result(
  tx: CommandTx,
  table: typeof rsvp | typeof attendance,
  where: ReturnType<typeof cell>,
  existingId: string | undefined,
  write: CellWriteResult,
) {
  if (write.outcome === 'applied') return recorded(write.id, existingId);
  const [row] = await tx.select({ id: table.id }).from(table).where(where);
  if (!row) throw new CommandNotFound();
  return recorded(row.id, existingId, true);
}

export const attendanceWriters: readonly EntityWriter<unknown>[] = [
  defineWriter({
    op: 'attendance_value_def.upsert',
    entityType: 'attendance_value_def',
    input: CreateAttendanceValueDefInput.extend({
      leaveDefault: z.literal(true).optional(),
    }).strict(),
    async write(tx, ctx, { input: { leaveDefault, ...input }, existingId }) {
      // Recheck even on replay, when the first batch has already bound the local value.
      const orgId = tenantOf(ctx);
      await lockLeaveSettings(tx, orgId);
      const leave = leaveDefault
        ? await defaultLeaveCandidate(tx, orgId, input.name, existingId)
        : await configuredLeaveValue(tx, orgId, 'share');
      if (leave) {
        const match = matchLeaveValue(leave, input, existingId);
        if (match === 'conflict')
          throw new CommandRejected('commit_conflict', { status: 409 });
        if (match === 'reuse') return { id: leave.id, outcome: 'unchanged' };
      }
      if (existingId)
        return updated(
          existingId,
          await updateAttendanceValueDef(tx, ctx, {
            attendanceValueDefId: existingId,
            ...input,
          }),
        );
      const { attendanceValueDefId } = await createAttendanceValueDef(
        tx,
        ctx,
        input,
      );
      return { id: attendanceValueDefId, outcome: 'created' };
    },
  }),
  defineWriter({
    op: 'org_settings.import',
    entityType: 'org_settings',
    input: z.strictObject({
      rsvpPartialEnabled: z.literal(true).optional(),
      absenceRounding: z.literal('floor').optional(),
      expectedLeaveValue: CreateAttendanceValueDefInput.strict().optional(),
    }),
    async write(tx, ctx, { input: { expectedLeaveValue, ...input }, refs }) {
      const id = tenantOf(ctx);
      const { leaveAttendanceValueId } = resolve(settingsRefs, refs);
      if (leaveAttendanceValueId) {
        // Hold the same lock as the admin command across the empty-value check.
        await lockLeaveSettings(tx, id);
        if (!(await getOrgSettings(tx)).leaveAttendanceValueId) {
          // The default may have been edited after a previous batch bound it.
          if (expectedLeaveValue) {
            const value = await defaultLeaveCandidate(
              tx,
              id,
              expectedLeaveValue.name,
              leaveAttendanceValueId,
            );
            if (
              !value ||
              matchLeaveValue(
                value,
                expectedLeaveValue,
                leaveAttendanceValueId,
              ) !== 'reuse'
            )
              throw new CommandRejected('commit_conflict', { status: 409 });
          }
          return updated(
            id,
            await updateOrgSettings(tx, ctx, {
              ...input,
              leaveAttendanceValueId,
            }),
          );
        }
      }
      return updated(id, await updateOrgSettings(tx, ctx, input));
    },
  }),
  defineWriter({
    op: 'attendance_policy.import',
    entityType: 'attendance_policy',
    input: z.strictObject({ preset: z.literal('cantori') }),
    async write(tx, ctx, { input, refs }) {
      const { ensembleId } = resolve(policyRefs, refs);
      const { ladderId, changed } = await configureAttendancePolicy(
        tx,
        ctx,
        { ensembleId, ...ATTENDANCE_POLICY_PRESETS[input.preset] },
        'create_if_missing',
      );
      return { id: ladderId, outcome: changed ? 'created' : 'unchanged' };
    },
  }),
  defineWriter({
    op: 'rsvp.import',
    entityType: 'rsvp',
    natural: true,
    preservesExternalRefs: true,
    input: RecordRsvpInput.pick({ value: true }).strict(),
    async write(tx, ctx, { input, refs }) {
      const ids = resolve(personEvent, refs);
      const where = cell(rsvp, tenantOf(ctx), ids);
      const [current] = await tx
        .select({ id: rsvp.id, source: rsvp.source, value: rsvp.value })
        .from(rsvp)
        .where(where);
      // Retrying a prior batch must not move the original import instant.
      if (current?.source === 'import' && current.value === input.value)
        return { id: current.id, outcome: 'unchanged' };
      const write = await importRsvpCell(tx, ctx, { ...ids, ...input });
      return result(tx, rsvp, where, current?.id, write);
    },
  }),
  defineWriter({
    op: 'attendance.import',
    entityType: 'attendance',
    natural: true,
    preservesExternalRefs: true,
    input: z.strictObject({}),
    async write(tx, ctx, { refs }) {
      const ids = resolve(markRefs, refs);
      const where = cell(attendance, tenantOf(ctx), ids);
      const [current] = await tx
        .select({
          id: attendance.id,
          source: attendance.source,
          valueId: attendance.attendanceValueDefId,
        })
        .from(attendance)
        .where(where);
      // A first write before the event ends was clamped to its command time.
      // A retry must preserve that instant, even after the event has ended.
      if (
        current?.source === 'import' &&
        current.valueId === ids.attendanceValueDefId
      )
        return { id: current.id, outcome: 'unchanged' };
      const write = await importAttendanceCell(tx, ctx, ids);
      return result(tx, attendance, where, current?.id, write);
    },
  }),
];
