import { timeContext, FixedClock } from '@tactus/clock';
import {
  createEventCommand,
  createGroupCommand,
  createProductionCommand,
  defineCustomFieldCommand,
  grantRoleCommand,
  runCommand,
  setEventStatusCommand,
  setRosterEventOverrideCommand,
  setRosterSectionOverrideCommand,
  updateOrgPersonCommand,
  updateOrgSettingsCommand,
  withReadTransaction,
  type CommandContext,
} from '@tactus/commands';
import { systemActor } from '@tactus/commands/system';
import { schema } from '@tactus/db';
import {
  CUSTOM_FIELD_TYPES,
  type AudienceExpression,
  type CustomFieldType,
  type Expr,
} from '@tactus/domain';
import type { SeededOrg } from '@tactus/synthetic';
import { and, eq, inArray } from 'drizzle-orm';
import type { Pool } from 'pg';
import { HOSTILE_STRINGS } from './arbitraries.ts';

function required<T>(value: T | null | undefined): T {
  if (value === undefined || value === null)
    throw new Error('Missing synthetic overlay fixture');
  return value;
}

export async function addOverlay(
  pool: Pool,
  org: SeededOrg,
  rounding: 'floor' | 'none',
  canaryValue: string,
) {
  const { orgId, anchor, rows, handles } = org;
  const ctx: CommandContext = {
    orgId,
    ...timeContext(new FixedClock(anchor), null),
    requestId: '01920000-0000-7000-8000-000000003901',
    actor: systemActor('seed.synthetic'),
    source: 'system',
  };

  const person = (id: string) =>
    required(rows.orgPerson.find((p) => p.orgId === orgId && p.id === id)).id;
  const member = person(handles.member);
  const admin = person(handles.admin);
  const cleared = person(handles.alum);
  const absent = person(handles.applicant);
  const manual = required(
    rows.personGroup.find(
      (g) =>
        g.orgId === orgId &&
        g.kind === 'manual' &&
        rows.groupMembership.some((m) => m.groupId === g.id),
    ),
  );
  const production = required(
    rows.production.find((p) => p.id === handles.currentProduction),
  );
  const rehearsal = required(
    rows.event.find((e) => e.id === handles.pastRehearsal),
  );
  const section = required(
    rows.section.find(
      (s) => s.ensembleId === production.ensembleId && s.retiredAt === null,
    ),
  );
  const timeZone = required(rows.org.find((o) => o.id === orgId)).timeZone;

  await runCommand(pool, ctx, updateOrgSettingsCommand, {
    absenceRounding: rounding,
  });

  const hostile = required(
    HOSTILE_STRINGS.find((s) => s.includes('drop table')),
  );
  const choice = required(HOSTILE_STRINGS.find((s) => s === 'true'));
  const options = [choice, 'alto', 'tenor'].map((value) => ({
    value,
    label: value,
  }));
  const fieldIds = new Map<CustomFieldType, string>();

  for (const type of CUSTOM_FIELD_TYPES) {
    const personal = type === 'date' || type === 'text';
    const { fieldId } = await runCommand(pool, ctx, defineCustomFieldCommand, {
      entity: 'org_person',
      key: `f_${type}`,
      label: type === 'date' ? 'Synthetic birthday' : `Synthetic ${type}`,
      type,
      dataClass: personal ? 'personal' : 'directory',
      visibility: personal ? 'admins' : 'members',
      memberEditable: false,
      ...(type === 'select' || type === 'multi_select' ? { options } : {}),
    });
    fieldIds.set(type, fieldId);
  }

  const patch = (orgPersonId: string, custom: Record<string, unknown>) =>
    runCommand(pool, ctx, updateOrgPersonCommand, { orgPersonId, custom });

  const values = {
    f_text: hostile,
    f_number: 7,
    f_date: '2000-02-29',
    f_select: choice,
    f_multi_select: [choice, 'alto'],
    f_boolean: false,
    f_person_ref: admin,
  };
  await patch(member, values);
  await patch(admin, { f_text: canaryValue, f_boolean: true });
  await patch(cleared, values);
  await patch(cleared, {
    ...Object.fromEntries(Object.keys(values).map((key) => [key, null])),
    f_multi_select: [],
  });
  // Leave the applicant untouched to distinguish absent from explicitly cleared.

  const { roleAssignmentId } = await runCommand(pool, ctx, grantRoleCommand, {
    orgPersonId: member,
    role: 'section_leader',
    scopeGroupId: manual.id,
  });
  const scopedRoleId = required(roleAssignmentId);

  async function group(name: string, root: Expr) {
    const expression: AudienceExpression = { version: 1, root };
    const { groupId } = await runCommand(pool, ctx, createGroupCommand, {
      name,
      kind: 'expression',
      expression,
    });
    return groupId;
  }

  const base = await group('Synthetic section', {
    kind: 'inSection',
    section: section.id,
  });
  const chain = await group('Synthetic section chain', {
    kind: 'inGroup',
    group: base,
  });
  const manualRef = await group('Synthetic manual reference', {
    kind: 'inGroup',
    group: manual.id,
  });

  const createProduction = (name: string) =>
    runCommand(pool, ctx, createProductionCommand, {
      ensembleId: production.ensembleId,
      seasonId: production.seasonId,
      name,
      state: 'confirmed',
      invitationModeOverride: 'rsvp',
    });
  const { productionId: emptyProductionId } = await createProduction(
    'Synthetic empty production',
  );
  const { productionId } = await createProduction('Synthetic history');

  async function event(title: string, hours: number, calendarOnly = false) {
    const startsAt = rehearsal.startsAt.subtract({ hours });
    const range = {
      startsAt: startsAt.toString(),
      endsAt: startsAt.add({ hours: 1 }).toString(),
      timeZone,
    };
    const input = {
      productionId,
      eventTypeId: rehearsal.eventTypeId,
      title,
      weightOverride: '0.50',
      ...(calendarOnly ? { invitationModeOverride: 'calendar_only' } : {}),
    };
    const timing = { allDay: false, ...range, callAt: null };
    const { eventId } = await runCommand(pool, ctx, createEventCommand, {
      ...input,
      timing,
    });
    return eventId;
  }

  const calendarEventId = await event('Synthetic calendar rehearsal', 48, true);
  const anchorEventId = await event('Synthetic anchor rehearsal', 24);
  const cancelledEventId = await event('Synthetic cancelled finale', 0);
  await runCommand(pool, ctx, setEventStatusCommand, {
    eventId: cancelledEventId,
    status: 'cancelled',
  });

  // The new production has no roster entries or marks. These overrides make
  // the synthetic non-singer expected at both past rehearsals.
  for (const eventId of [calendarEventId, anchorEventId]) {
    await runCommand(pool, ctx, setRosterEventOverrideCommand, {
      orgPersonId: admin,
      eventId,
      category: 'on_roster',
    });
  }
  await runCommand(pool, ctx, setRosterSectionOverrideCommand, {
    orgPersonId: admin,
    productionId,
    sectionId: section.id,
  });

  const asOf: AudienceExpression = {
    version: 1,
    root: {
      kind: 'inGroup',
      group: manualRef,
      at: {
        kind: 'asOf',
        date: rehearsal.startsAt
          .toZonedDateTimeISO(timeZone)
          .toPlainDate()
          .toString(),
      },
    },
  };
  const performed: AudienceExpression = {
    version: 1,
    root: {
      kind: 'performed',
      within: {
        kind: 'productionDates',
        production: { kind: 'id', id: productionId },
      },
      where: { kind: 'inGroup', group: chain, at: { kind: 'atFact' } },
      op: 'gte',
      n: 1,
    },
  };

  // Read back only overlay deltas, including normalized values and IDs
  // that the override commands do not return.
  const tables = await withReadTransaction(pool, ctx, async (db) => {
    const {
      orgPerson,
      customFieldDef,
      roleAssignment,
      production: productions,
      event: events,
      rosterEventOverride,
      productionSectionOverride,
    } = schema;
    return {
      orgPerson: await db
        .select()
        .from(orgPerson)
        .where(
          and(
            eq(orgPerson.orgId, orgId),
            inArray(orgPerson.id, [member, admin, cleared]),
          ),
        ),
      customFieldDef: await db
        .select()
        .from(customFieldDef)
        .where(
          and(
            eq(customFieldDef.orgId, orgId),
            inArray(customFieldDef.id, [...fieldIds.values()]),
          ),
        ),
      roleAssignment: await db
        .select()
        .from(roleAssignment)
        .where(
          and(
            eq(roleAssignment.orgId, orgId),
            eq(roleAssignment.id, scopedRoleId),
          ),
        ),
      production: await db
        .select()
        .from(productions)
        .where(
          and(
            eq(productions.orgId, orgId),
            inArray(productions.id, [emptyProductionId, productionId]),
          ),
        ),
      event: await db
        .select()
        .from(events)
        .where(
          and(eq(events.orgId, orgId), eq(events.productionId, productionId)),
        ),
      rosterEventOverride: await db
        .select()
        .from(rosterEventOverride)
        .where(
          and(
            eq(rosterEventOverride.orgId, orgId),
            eq(rosterEventOverride.productionId, productionId),
          ),
        ),
      productionSectionOverride: await db
        .select()
        .from(productionSectionOverride)
        .where(
          and(
            eq(productionSectionOverride.orgId, orgId),
            eq(productionSectionOverride.productionId, productionId),
          ),
        ),
    };
  });

  return {
    orgId,
    absenceRounding: rounding,
    fieldIds,
    people: { member, admin, cleared, absent },
    groups: { manual: manual.id, base, chain, manualRef },
    roleAssignmentId: scopedRoleId,
    sectionId: section.id,
    emptyProductionId,
    productionId,
    calendarEventId,
    anchorEventId,
    cancelledEventId,
    expressions: { asOf, performed },
    tables,
  };
}

export type Overlay = Awaited<ReturnType<typeof addOverlay>>;
