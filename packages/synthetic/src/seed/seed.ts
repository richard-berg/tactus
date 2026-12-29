import { timeContext, FixedClock } from '@tactus/clock';
import {
  runCommand,
  withReadTransaction,
  type CommandContext,
} from '@tactus/commands';
import { systemActor } from '@tactus/commands/system';
import { schema } from '@tactus/db';
import { eq, inArray } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import { createRng, seededUuidv7 } from '../random.ts';
import type { SeededOrg, SyntheticOrg, SyntheticRows } from '../types.ts';
import type { CommandDefinition } from '@tactus/commands';

/** The org's rows of this package's tables, under its tenant. */
async function readRows(
  db: NodePgDatabase<typeof schema>,
  orgId: string,
): Promise<SyntheticRows> {
  const orgSettings = await db
    .select()
    .from(schema.orgSettings)
    .where(eq(schema.orgSettings.orgId, orgId));
  const orgPerson = await db
    .select()
    .from(schema.orgPerson)
    .where(eq(schema.orgPerson.orgId, orgId));
  const ensemble = await db
    .select()
    .from(schema.ensemble)
    .where(eq(schema.ensemble.orgId, orgId));
  const section = await db
    .select()
    .from(schema.section)
    .where(eq(schema.section.orgId, orgId));
  const sectionAssignment = await db
    .select()
    .from(schema.sectionAssignment)
    .where(eq(schema.sectionAssignment.orgId, orgId));
  const season = await db
    .select()
    .from(schema.season)
    .where(eq(schema.season.orgId, orgId));
  const eventType = await db
    .select()
    .from(schema.eventType)
    .where(eq(schema.eventType.orgId, orgId));
  const production = await db
    .select()
    .from(schema.production)
    .where(eq(schema.production.orgId, orgId));
  const event = await db
    .select()
    .from(schema.event)
    .where(eq(schema.event.orgId, orgId));
  const roleAssignment = await db
    .select()
    .from(schema.roleAssignment)
    .where(eq(schema.roleAssignment.orgId, orgId));
  const policyBinding = await db
    .select()
    .from(schema.policyBinding)
    .where(eq(schema.policyBinding.orgId, orgId));
  const rosterStateDef = await db
    .select()
    .from(schema.rosterStateDef)
    .where(eq(schema.rosterStateDef.orgId, orgId));
  const rosterEntry = await db
    .select()
    .from(schema.rosterEntry)
    .where(eq(schema.rosterEntry.orgId, orgId));
  const rosterEventOverride = await db
    .select()
    .from(schema.rosterEventOverride)
    .where(eq(schema.rosterEventOverride.orgId, orgId));
  const productionSectionOverride = await db
    .select()
    .from(schema.productionSectionOverride)
    .where(eq(schema.productionSectionOverride.orgId, orgId));
  const attendanceValueDef = await db
    .select()
    .from(schema.attendanceValueDef)
    .where(eq(schema.attendanceValueDef.orgId, orgId));
  const rsvp = await db
    .select()
    .from(schema.rsvp)
    .where(eq(schema.rsvp.orgId, orgId));
  const attendance = await db
    .select()
    .from(schema.attendance)
    .where(eq(schema.attendance.orgId, orgId));
  const leave = await db
    .select()
    .from(schema.leave)
    .where(eq(schema.leave.orgId, orgId));
  const personGroup = await db
    .select()
    .from(schema.personGroup)
    .where(eq(schema.personGroup.orgId, orgId));
  const groupMembership = await db
    .select()
    .from(schema.groupMembership)
    .where(eq(schema.groupMembership.orgId, orgId));
  const position = await db
    .select()
    .from(schema.position)
    .where(eq(schema.position.orgId, orgId));
  const positionHolder = await db
    .select()
    .from(schema.positionHolder)
    .where(eq(schema.positionHolder.orgId, orgId));
  const auditionStageDef = await db
    .select()
    .from(schema.auditionStageDef)
    .where(eq(schema.auditionStageDef.orgId, orgId));
  const audition = await db
    .select()
    .from(schema.audition)
    .where(eq(schema.audition.orgId, orgId));
  const personIds = orgPerson.flatMap((p) => p.personId ?? []);
  return {
    person: await db
      .select()
      .from(schema.person)
      .where(inArray(schema.person.id, personIds)),
    org: await db.select().from(schema.org).where(eq(schema.org.id, orgId)),
    orgSettings,
    orgPerson,
    ensemble,
    section,
    sectionAssignment,
    season,
    eventType,
    production,
    event,
    roleAssignment,
    policyBinding,
    rosterStateDef,
    rosterEntry,
    rosterEventOverride,
    productionSectionOverride,
    attendanceValueDef,
    rsvp,
    attendance,
    leave,
    personGroup,
    groupMembership,
    position,
    positionHolder,
    auditionStageDef,
    audition,
    mailAllowlistEntry: await db
      .select()
      .from(schema.mailAllowlistEntry)
      .where(eq(schema.mailAllowlistEntry.orgId, orgId)),
    messageTemplate: await db
      .select()
      .from(schema.messageTemplate)
      .where(eq(schema.messageTemplate.orgId, orgId)),
    capturedMail: await db
      .select()
      .from(schema.capturedMail)
      .where(eq(schema.capturedMail.orgId, orgId)),
  };
}

/** Puts `rows` in the plan's order (rows the commands derived last), so it doesn't vary by run. */
function inPlanOrder(rows: SyntheticRows, order: readonly string[]) {
  const position = new Map(order.map((id, i) => [id, i]));
  const at = (id: string) => position.get(id) ?? order.length;
  // Leave marks have no plan row: order them by their leave and event.
  const derived = (row: object) =>
    'leaveId' in row && typeof row.leaveId === 'string' && 'eventId' in row
      ? [at(row.leaveId), at(String(row.eventId))]
      : [0, 0];
  for (const list of Object.values(rows)) {
    list.sort((a, b) => {
      const [leaveA = 0, eventA = 0] = derived(a);
      const [leaveB = 0, eventB = 0] = derived(b);
      return (
        at(a.id) - at(b.id) ||
        leaveA - leaveB ||
        eventA - eventB ||
        (a.id < b.id ? -1 : 1)
      );
    });
  }
}

function translateHandles<K extends string>(
  handles: Record<K, string>,
  actual: (id: string) => string,
): Record<K, string> {
  const translated = { ...handles };
  for (const key in translated) {
    translated[key] = actual(handles[key]);
  }
  return translated;
}

export async function seedOne(
  pool: Pool,
  plan: SyntheticOrg,
  command: CommandDefinition<
    'synthetic.seed_org',
    SyntheticOrg,
    { planToActual: Record<string, string> }
  >,
): Promise<SeededOrg> {
  const ctx: CommandContext = {
    ...timeContext(new FixedClock(plan.anchor), null),
    requestId: seededUuidv7(
      createRng(plan.seed).fork('request'),
      plan.anchor.epochMilliseconds,
    ),
    actor: systemActor('seed.synthetic'),
    source: 'system',
    orgId: null,
  };

  const result = await runCommand(pool, ctx, command, plan);
  const planToActual = new Map(Object.entries(result.planToActual));
  const actual = (planId: string) => {
    const id = planToActual.get(planId);
    if (id === undefined) throw new Error('a handle names a row not seeded');
    return id;
  };

  const orgId = actual(plan.orgId);
  const rows = await withReadTransaction(pool, { ...ctx, orgId }, (db) =>
    readRows(db, orgId),
  );
  inPlanOrder(rows, [...planToActual.values()]);
  const handles = translateHandles(plan.handles, actual);
  return { orgId, anchor: plan.anchor, rows, handles, planToActual };
}
