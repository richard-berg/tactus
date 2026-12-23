import { FixedClock } from '@tactus/clock';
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
import type {
  SeededOrg,
  SyntheticHandles,
  SyntheticOrg,
  SyntheticRows,
} from '../types.ts';
import { seedOrgCommand } from './command.ts';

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
  };
}

/** Puts `rows` in the plan's order (rows the commands derived last), so it doesn't vary by run. */
function inPlanOrder(rows: SyntheticRows, order: readonly string[]) {
  const position = new Map(order.map((id, i) => [id, i]));
  const at = (id: string) => position.get(id) ?? order.length;
  for (const list of Object.values(rows)) {
    list.sort((a, b) => at(a.id) - at(b.id) || (a.id < b.id ? -1 : 1));
  }
}

async function seedOne(pool: Pool, plan: SyntheticOrg): Promise<SeededOrg> {
  const ctx: CommandContext = {
    clock: new FixedClock(plan.anchor),
    timeTravel: null,
    requestId: seededUuidv7(
      createRng(plan.seed).fork('request'),
      plan.anchor.epochMilliseconds,
    ),
    actor: systemActor('seed.synthetic'),
    source: 'system',
    orgId: null,
  };
  const result = await runCommand(pool, ctx, seedOrgCommand, plan);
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
  const handles = Object.fromEntries(
    Object.entries<string>({ ...plan.handles }).map(([name, id]) => [
      name,
      actual(id),
    ]),
  ) as unknown as SyntheticHandles;
  return { orgId, anchor: plan.anchor, rows, handles, planToActual };
}

/**
 * Seeds each plan into a migrated database, one command and so one transaction per org, on a
 * `tactus_app` pool, and returns each org as it was stored.
 */
export async function seedSyntheticOrgs(
  pool: Pool,
  orgs: Iterable<SyntheticOrg>,
): Promise<SeededOrg[]> {
  const seeded: SeededOrg[] = [];
  for (const plan of orgs) seeded.push(await seedOne(pool, plan));
  return seeded;
}
