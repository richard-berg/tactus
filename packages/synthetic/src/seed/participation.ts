// The participation seed steps (#121): rosters, RSVPs, attendance, leave, groups, positions, and
// auditions, played through the product commands' tx-level operations. Operations that stamp "now"
// for a past fact get `deriveContext()` at its notional instant (K8).
import type { Temporal } from '@tactus/clock';
import {
  approveLeave,
  createAttendanceValueDef,
  createAudition,
  createAuditionStageDef,
  createGroup,
  createPosition,
  createRosterStateDef,
  denyLeave,
  recordAttendance,
  recordGroupMembershipHistory,
  recordPositionHolderHistory,
  recordRosterHistory,
  recordRsvp,
  requestLeave,
  setAuditionStage,
  setRosterEventOverride,
  setRosterSectionOverride,
  updateOrgSettings,
  withdrawLeave,
  type CommandTx,
} from '@tactus/commands';
import { schema } from '@tactus/db';
import {
  CreateAttendanceValueDefInput,
  CreateAuditionInput,
  CreateAuditionStageDefInput,
  CreateGroupInput,
  CreatePositionInput,
  CreateRosterStateDefInput,
  dateRangeToInstants,
  RecordAttendanceInput,
  RecordRsvpInput,
  RequestLeaveInput,
  SetRosterEventOverrideInput,
  SetRosterSectionOverrideInput,
  type AuditionCategory,
} from '@tactus/domain';
import { eq } from 'drizzle-orm';
import { isAfter } from '../calendar.ts';
import { LEAVE_VALUE } from '../stages/definitions.ts';
import { required } from '../stages/context.ts';
import { deriveContext } from './derive.ts';
import type { IdMap } from './ids.ts';
import type { SeedStep } from './steps.ts';

type KeyedTable =
  | typeof schema.rosterEventOverride
  | typeof schema.productionSectionOverride
  | typeof schema.rsvp
  | typeof schema.attendance;

/**
 * Records the IDs of `planned` rows whose operation returns none, by their natural key: the person
 * and the plan's `target` (an event or a production).
 */
async function mapByKey<R extends { id: string; orgPersonId: string }>(
  tx: CommandTx,
  ids: IdMap,
  orgId: string,
  table: KeyedTable,
  planned: readonly R[],
  target: (row: R) => string,
): Promise<void> {
  const column = 'eventId' in table ? table.eventId : table.productionId;
  const written = await tx
    .select({
      id: table.id,
      orgPersonId: table.orgPersonId,
      target: column,
    })
    .from(table)
    .where(eq(table.orgId, orgId));
  const found = new Map(
    written.map((r) => [`${r.orgPersonId} ${r.target}`, r.id]),
  );
  for (const row of planned) {
    const key = `${ids.get(row.orgPersonId)} ${ids.get(target(row))}`;
    ids.set(row.id, required(found.get(key)));
  }
}

export const PARTICIPATION_STEPS: readonly SeedStep[] = [
  {
    name: 'definitions',
    order: 45,
    async run(tx, ctx, plan, ids) {
      for (const row of plan.rows.rosterStateDef) {
        const input = CreateRosterStateDefInput.parse({
          name: row.name,
          color: row.color,
          sortOrder: row.sortOrder,
          category: row.category,
        });
        const created = await createRosterStateDef(tx, ctx, input);
        ids.set(row.id, created.rosterStateDefId);
      }
      for (const row of plan.rows.attendanceValueDef) {
        const input = CreateAttendanceValueDefInput.parse({
          name: row.name,
          color: row.color,
          sortOrder: row.sortOrder,
          category: row.category,
          credit: row.credit,
          flagInDebrief: row.flagInDebrief,
        });
        const created = await createAttendanceValueDef(tx, ctx, input);
        ids.set(row.id, created.attendanceValueDefId);
        if (row.name === LEAVE_VALUE) {
          await updateOrgSettings(tx, ctx, {
            leaveAttendanceValueId: created.attendanceValueDefId,
          });
        }
      }
      for (const row of plan.rows.auditionStageDef) {
        const input = CreateAuditionStageDefInput.parse({
          name: row.name,
          sortOrder: row.sortOrder,
          category: row.category,
        });
        const created = await createAuditionStageDef(tx, ctx, input);
        ids.set(row.id, created.auditionStageDefId);
      }
    },
  },
  {
    name: 'groupsPositions',
    order: 85,
    async run(tx, ctx, plan, ids) {
      for (const row of plan.rows.personGroup) {
        const input = CreateGroupInput.parse({ name: row.name });
        ids.set(row.id, (await createGroup(tx, ctx, input)).groupId);
      }
      for (const row of plan.rows.groupMembership) {
        const created = await recordGroupMembershipHistory(tx, ctx, {
          groupId: ids.get(row.groupId),
          orgPersonId: ids.get(row.orgPersonId),
          validDuring: row.validDuring,
        });
        ids.set(row.id, created.groupMembershipId);
      }
      for (const row of plan.rows.position) {
        const input = CreatePositionInput.parse({
          name: row.name,
          ...(row.category === null ? {} : { category: row.category }),
          ...(row.maxHolders === null ? {} : { maxHolders: row.maxHolders }),
        });
        ids.set(row.id, (await createPosition(tx, ctx, input)).positionId);
      }
      for (const row of plan.rows.positionHolder) {
        const created = await recordPositionHolderHistory(tx, ctx, {
          positionId: ids.get(row.positionId),
          orgPersonId: ids.get(row.orgPersonId),
          validDuring: row.validDuring,
        });
        ids.set(row.id, created.positionHolderId);
      }
    },
  },
  {
    name: 'rosters',
    order: 105,
    async run(tx, ctx, plan, ids) {
      const orgId = ids.get(plan.orgId);
      for (const row of plan.rows.rosterEntry) {
        const created = await recordRosterHistory(tx, ctx, {
          orgPersonId: ids.get(row.orgPersonId),
          productionId: ids.get(row.productionId),
          rosterStateDefId: ids.get(row.rosterStateDefId),
          validDuring: row.validDuring,
        });
        ids.set(row.id, created.rosterEntryId);
      }
      for (const row of plan.rows.rosterEventOverride) {
        const input = SetRosterEventOverrideInput.parse({
          orgPersonId: ids.get(row.orgPersonId),
          eventId: ids.get(row.eventId),
          category: row.category,
        });
        await setRosterEventOverride(tx, ctx, input);
      }
      await mapByKey(
        tx,
        ids,
        orgId,
        schema.rosterEventOverride,
        plan.rows.rosterEventOverride,
        (row) => row.eventId,
      );
      for (const row of plan.rows.productionSectionOverride) {
        const input = SetRosterSectionOverrideInput.parse({
          orgPersonId: ids.get(row.orgPersonId),
          productionId: ids.get(row.productionId),
          sectionId: ids.get(row.sectionId),
        });
        await setRosterSectionOverride(tx, ctx, input);
      }
      await mapByKey(
        tx,
        ids,
        orgId,
        schema.productionSectionOverride,
        plan.rows.productionSectionOverride,
        (row) => row.productionId,
      );
    },
  },
  {
    // Before `cancellations`, so a cancelled event keeps its RSVPs.
    name: 'rsvps',
    order: 110,
    async run(tx, ctx, plan, ids) {
      for (const row of plan.rows.rsvp) {
        const input = RecordRsvpInput.parse({
          orgPersonId: ids.get(row.orgPersonId),
          eventId: ids.get(row.eventId),
          value: row.value,
          note: row.note,
          source: row.source,
          recordedAt: row.recordedAt.toString(),
        });
        await recordRsvp(tx, ctx, input);
      }
      await mapByKey(
        tx,
        ids,
        ids.get(plan.orgId),
        schema.rsvp,
        plan.rows.rsvp,
        (row) => row.eventId,
      );
    },
  },
  {
    name: 'leaves',
    order: 140,
    async run(tx, ctx, plan, ids) {
      const timeZone = required(plan.rows.org[0]).timeZone;
      for (const row of plan.rows.leave) {
        // The plan keeps only `approvedAt`; other steps happen shortly before the leave.
        const { from } = dateRangeToInstants(row, timeZone);
        const by = isAfter(from, ctx.now) ? ctx.now : from;
        const approvedAt = row.approvedAt;
        const requestedAt = (approvedAt ?? by).subtract({ hours: 48 });
        const input = RequestLeaveInput.parse({
          orgPersonId: ids.get(row.orgPersonId),
          startsOn: row.startsOn.toString(),
          endsOn: row.endsOn.toString(),
          ...(row.leaveReason === null ? {} : { leaveReason: row.leaveReason }),
        });
        const { leaveId } = await requestLeave(
          tx,
          deriveContext(ctx, requestedAt),
          input,
        );
        ids.set(row.id, leaveId);
        const decided = deriveContext(
          ctx,
          approvedAt ?? by.subtract({ hours: 24 }),
        );
        if (row.status === 'approved') {
          await approveLeave(tx, decided, { leaveId });
        } else if (row.status === 'denied') {
          await denyLeave(tx, decided, { leaveId });
        } else if (row.status === 'withdrawn') {
          await withdrawLeave(tx, decided, { leaveId });
        }
      }
    },
  },
  {
    name: 'attendance',
    order: 150,
    async run(tx, ctx, plan, ids) {
      for (const row of plan.rows.attendance) {
        const input = RecordAttendanceInput.parse({
          orgPersonId: ids.get(row.orgPersonId),
          eventId: ids.get(row.eventId),
          attendanceValueDefId: ids.get(row.attendanceValueDefId),
          source: row.source,
          attendanceNote: row.attendanceNote,
          recordedAt: row.recordedAt.toString(),
        });
        await recordAttendance(tx, ctx, input);
      }
      // The leave marks' keys match no planned row.
      await mapByKey(
        tx,
        ids,
        ids.get(plan.orgId),
        schema.attendance,
        plan.rows.attendance,
        (row) => row.eventId,
      );
    },
  },
  {
    name: 'auditions',
    order: 180,
    async run(tx, ctx, plan, ids) {
      const stage = (category: AuditionCategory) =>
        ids.get(
          required(
            plan.rows.auditionStageDef.find((d) => d.category === category),
          ).id,
        );
      const categories = new Map(
        plan.rows.auditionStageDef.map((d) => [
          d.id,
          d.category as AuditionCategory,
        ]),
      );
      for (const row of plan.rows.audition) {
        const inquiredAt = row.inquiredAt ?? ctx.now;
        const scheduledAt = row.scheduledAt ?? inquiredAt;
        const input = CreateAuditionInput.parse({
          orgPersonId: ids.get(row.orgPersonId),
          ensembleId: ids.get(row.ensembleId),
          seasonId: ids.get(row.seasonId),
          auditionStageDefId: stage('inquiry'),
          ...(row.sectionId === null
            ? {}
            : { sectionId: ids.get(row.sectionId) }),
          inquiredAt: inquiredAt.toString(),
          scheduledAt: scheduledAt.toString(),
          ...(row.auditionNotes === null
            ? {}
            : { auditionNotes: row.auditionNotes }),
        });
        const { auditionId } = await createAudition(
          tx,
          deriveContext(ctx, inquiredAt),
          input,
        );
        ids.set(row.id, auditionId);
        const final = required(categories.get(row.auditionStageDefId));
        // Booked when they inquired; heard, and decided, at the audition.
        const heard: [AuditionCategory, Temporal.Instant][] =
          final === 'withdrawn' ? [] : [['auditioned', scheduledAt]];
        const moves: [AuditionCategory, Temporal.Instant][] = [
          ['scheduled', inquiredAt],
          ...heard,
          [final, scheduledAt],
        ];
        for (const [category, at] of moves) {
          await setAuditionStage(tx, deriveContext(ctx, at), {
            auditionId,
            auditionStageDefId: stage(category),
          });
        }
      }
    },
  },
];
