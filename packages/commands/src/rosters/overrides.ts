// `roster.set_event_override` and `roster.set_section_override` (#33). Overrides are single-state, not
// time-ranged (decision 4); their history is the audit log. The composite foreign keys are the
// backstop for what the commands check first: an event override's event belongs to its production
// (decision 5), and a section override's section is in the production's ensemble (invariant 11).
import { schema, uuidv7 } from '@tactus/db';
import {
  SetRosterEventOverrideInput,
  SetRosterSectionOverrideInput,
  type OverrideCategory,
} from '@tactus/domain';
import { and, eq, sql } from 'drizzle-orm';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandRejected } from '../errors.ts';
import {
  manageEventOverride,
  manageSectionOverride,
} from '../permissions/schedule.ts';
import { tenantOf } from '../people/profile.ts';
import {
  findEvent,
  findProduction,
  lockEventProduction,
} from '../schedule/shared.ts';
import { findSection, requireOrgPerson } from '../structure/shared.ts';

const { productionSectionOverride, rosterEventOverride } = schema;

// Lock before reading, even for a missing override. A row lock would also assign a
// transaction ID on a no-op (invariant 41). As for audition stages, bound the locks
// held by a single-transaction seed to 256 per org and kind.
async function lockOverride(
  tx: CommandTx,
  orgId: string,
  kind: 'event' | 'section',
  orgPersonId: string,
  targetId: string,
): Promise<void> {
  const scope = `tactus.roster.${kind}_override:${orgId}`.toLowerCase();
  const key = `${orgPersonId}:${targetId}`.toLowerCase();
  await tx.execute(sql`
    select pg_advisory_xact_lock(hashtext(${scope}::text), hashtext(${key}::text) & 255)
  `);
}

/**
 * Sets, changes, or (with `category: null`) removes the person's override for one event of a
 * production, and emits `roster_event_override.changed`. A standalone event is
 * `event_not_in_production` (409). The same value as now changes nothing and emits nothing.
 */
export async function setRosterEventOverride(
  tx: CommandTx,
  ctx: HandlerContext,
  input: SetRosterEventOverrideInput,
): Promise<{ changed: boolean }> {
  const orgId = tenantOf(ctx);
  await lockEventProduction(tx, orgId, input.eventId, 'shared');
  await lockOverride(tx, orgId, 'event', input.orgPersonId, input.eventId);
  const target = await findEvent(tx, orgId, input.eventId);
  await requireOrgPerson(tx, orgId, input.orgPersonId);
  const productionId = target.productionId;
  if (productionId === null) {
    throw new CommandRejected('event_not_in_production', { status: 409 });
  }
  const where = and(
    eq(rosterEventOverride.orgId, orgId),
    eq(rosterEventOverride.orgPersonId, input.orgPersonId),
    eq(rosterEventOverride.eventId, input.eventId),
  );
  const [current] = await tx
    .select({
      id: rosterEventOverride.id,
      category: rosterEventOverride.category,
    })
    .from(rosterEventOverride)
    .where(where);
  const from = (current?.category ?? null) as OverrideCategory | null;
  if (from === input.category) return { changed: false };
  if (input.category === null) {
    await tx.delete(rosterEventOverride).where(where);
  } else if (current) {
    await tx
      .update(rosterEventOverride)
      .set({ category: input.category })
      .where(where);
  } else {
    await tx.insert(rosterEventOverride).values({
      orgId,
      id: uuidv7(ctx.clock),
      orgPersonId: input.orgPersonId,
      eventId: input.eventId,
      productionId,
      category: input.category,
    });
  }
  await tx.emit({
    type: 'roster_event_override.changed',
    orgPersonId: input.orgPersonId,
    eventId: input.eventId,
    productionId,
    from,
    to: input.category,
  });
  return { changed: true };
}

export const setRosterEventOverrideCommand = defineCommand({
  type: 'roster.set_event_override',
  scope: 'org',
  input: SetRosterEventOverrideInput,
  system: ['seed.synthetic'],
  authorize: manageEventOverride,
  handler: setRosterEventOverride,
});

/**
 * Sets, changes, or (with `sectionId: null`) removes the person's section override in a production,
 * and emits `production_section_override.changed`. A section outside the production's ensemble is
 * `section_not_in_ensemble` (409; the foreign key is the backstop, invariant 11). The same value as
 * now changes nothing and emits nothing.
 */
export async function setRosterSectionOverride(
  tx: CommandTx,
  ctx: HandlerContext,
  input: SetRosterSectionOverrideInput,
): Promise<{ changed: boolean }> {
  const orgId = tenantOf(ctx);
  await lockOverride(
    tx,
    orgId,
    'section',
    input.orgPersonId,
    input.productionId,
  );
  const target = await findProduction(tx, orgId, input.productionId, 'shared');
  await requireOrgPerson(tx, orgId, input.orgPersonId);
  if (input.sectionId !== null) {
    const section = await findSection(tx, orgId, input.sectionId);
    if (section.ensembleId !== target.ensembleId) {
      throw new CommandRejected('section_not_in_ensemble', { status: 409 });
    }
  }
  const where = and(
    eq(productionSectionOverride.orgId, orgId),
    eq(productionSectionOverride.orgPersonId, input.orgPersonId),
    eq(productionSectionOverride.productionId, input.productionId),
  );
  const [current] = await tx
    .select({ sectionId: productionSectionOverride.sectionId })
    .from(productionSectionOverride)
    .where(where);
  const fromSectionId = current?.sectionId ?? null;
  if (fromSectionId === (input.sectionId?.toLowerCase() ?? null)) {
    return { changed: false };
  }
  if (input.sectionId === null) {
    await tx.delete(productionSectionOverride).where(where);
  } else if (current) {
    await tx
      .update(productionSectionOverride)
      .set({ sectionId: input.sectionId })
      .where(where);
  } else {
    await tx.insert(productionSectionOverride).values({
      orgId,
      id: uuidv7(ctx.clock),
      orgPersonId: input.orgPersonId,
      productionId: input.productionId,
      ensembleId: target.ensembleId,
      sectionId: input.sectionId,
    });
  }
  await tx.emit({
    type: 'production_section_override.changed',
    orgPersonId: input.orgPersonId,
    productionId: input.productionId,
    fromSectionId,
    toSectionId: input.sectionId,
  });
  return { changed: true };
}

export const setRosterSectionOverrideCommand = defineCommand({
  type: 'roster.set_section_override',
  scope: 'org',
  input: SetRosterSectionOverrideInput,
  system: ['seed.synthetic'],
  authorize: manageSectionOverride,
  handler: setRosterSectionOverride,
});
