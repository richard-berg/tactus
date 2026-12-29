// `production.create`, `production.update`, and `production.transition` (#32). A production's state
// changes only through `production.transition`, which enforces the state machine (invariant 7) and
// records each move's direction. Its dates are derived from its events (`productionSpans()` and
// friends in @tactus/db), so nothing here stores them.
import { schema, uuidv7 } from '@tactus/db';
import {
  CreateProductionInput,
  PRODUCTION_CREATE_STATES,
  PRODUCTION_FIELDS,
  productionTransition,
  TransitionProductionInput,
  UpdateProductionInput,
  type CustomValues,
  type ProductionField,
  type ProductionState,
  type TransitionDirection,
} from '@tactus/domain';
import { and, eq } from 'drizzle-orm';
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core';
import type { HandlerContext } from '../context.ts';
import {
  customPatch,
  validateCustomValues,
} from '../custom-fields/validate.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandNotFound, CommandRejected } from '../errors.ts';
import {
  addProduction,
  editProduction,
  changeProductionState,
} from '../permissions/schedule.ts';
import { tenantOf } from '../people/profile.ts';
import { findEnsemble } from '../structure/shared.ts';
import {
  findProduction,
  lockReminderSchedule,
  requireSeason,
} from './shared.ts';

const { production, productionSectionOverride } = schema;

const isCreateState = (
  state: ProductionState,
): state is (typeof PRODUCTION_CREATE_STATES)[number] =>
  (PRODUCTION_CREATE_STATES as readonly string[]).includes(state);

/**
 * Inserts a production and emits `production.created`. `state` must be `proposed`, `polling`, or
 * `confirmed` (`invalid_initial_state`, 422); a historical import creates in `confirmed` and
 * transitions to `completed` in the same transaction. Another org's ensemble or season is
 * `CommandNotFound`; invalid custom values are `invalid_custom_field` (422).
 */
export async function createProduction(
  tx: CommandTx,
  ctx: HandlerContext,
  input: CreateProductionInput,
): Promise<{ productionId: string }> {
  const orgId = tenantOf(ctx);
  if (!isCreateState(input.state)) {
    throw new CommandRejected('invalid_initial_state', { status: 422 });
  }
  await findEnsemble(tx, orgId, input.ensembleId);
  await requireSeason(tx, orgId, input.seasonId);
  const custom =
    input.custom === undefined
      ? {}
      : await validateCustomValues(tx, 'production', input.custom);
  const productionId = uuidv7(ctx.clock);
  await tx.insert(production).values({
    orgId,
    id: productionId,
    ensembleId: input.ensembleId,
    seasonId: input.seasonId,
    name: input.name,
    state: input.state,
    invitationModeOverride: input.invitationModeOverride ?? null,
    custom: custom as CustomValues,
  });
  await tx.emit({
    type: 'production.created',
    productionId,
    ensembleId: input.ensembleId,
    seasonId: input.seasonId,
    name: input.name,
    state: input.state,
  });
  return { productionId };
}

export const createProductionCommand = defineCommand({
  type: 'production.create',
  scope: 'org',
  input: CreateProductionInput,
  system: ['seed.synthetic'],
  authorize: addProduction,
  handler: createProduction,
});

/**
 * Changes a production's ensemble, season, name, invitation-mode override, or custom values, only
 * where they differ, and emits `production.changed` with their column names (`custom` without its
 * keys). The state isn't changed here. If nothing differs it writes and emits nothing. Another org's
 * production, ensemble, or season is `CommandNotFound`. Changing the ensemble of a production with
 * section overrides is `production_has_section_overrides` (409, #33).
 */
export async function updateProduction(
  tx: CommandTx,
  ctx: HandlerContext,
  input: UpdateProductionInput,
): Promise<{ changed: ProductionField[] }> {
  const orgId = tenantOf(ctx);
  const current = await findProduction(
    tx,
    orgId,
    input.productionId,
    input.ensembleId === undefined ? undefined : 'exclusive',
  );
  const set: PgUpdateSetSource<typeof production> = {};
  const names = new Set<ProductionField>();
  // PostgreSQL returns UUIDs in lowercase, even when the caller used mixed case.
  const ensembleId = input.ensembleId?.toLowerCase();
  const seasonId = input.seasonId?.toLowerCase();
  if (ensembleId !== undefined && ensembleId !== current.ensembleId) {
    await findEnsemble(tx, orgId, ensembleId);
    // Decision 6 of #33: the overrides' sections are in the old ensemble. The foreign key's cascade
    // would fail with 23503 anyway; this names the reason.
    const [override] = await tx
      .select({ id: productionSectionOverride.id })
      .from(productionSectionOverride)
      .where(
        and(
          eq(productionSectionOverride.orgId, orgId),
          eq(productionSectionOverride.productionId, current.id),
        ),
      )
      .limit(1);
    if (override) {
      throw new CommandRejected('production_has_section_overrides', {
        status: 409,
      });
    }
    set.ensembleId = ensembleId;
    names.add('ensemble_id');
  }
  if (seasonId !== undefined && seasonId !== current.seasonId) {
    await requireSeason(tx, orgId, seasonId);
    set.seasonId = seasonId;
    names.add('season_id');
  }
  if (input.name !== undefined && input.name !== current.name) {
    set.name = input.name;
    names.add('name');
  }
  if (
    input.invitationModeOverride !== undefined &&
    input.invitationModeOverride !== current.invitationModeOverride
  ) {
    set.invitationModeOverride = input.invitationModeOverride;
    names.add('invitation_mode_override');
  }
  if (input.custom !== undefined) {
    const merged = await validateCustomValues(
      tx,
      'production',
      input.custom,
      current.custom,
    );
    const custom = customPatch(
      production.custom,
      current.custom,
      merged,
      Object.keys(input.custom),
    );
    if (custom) {
      set.custom = custom;
      names.add('custom');
    }
  }
  const changed = PRODUCTION_FIELDS.filter((name) => names.has(name));
  if (changed.length === 0) return { changed };
  if (names.has('ensemble_id'))
    await lockReminderSchedule(tx, orgId, current.id, 'shared');
  await tx
    .update(production)
    .set(set)
    .where(and(eq(production.orgId, orgId), eq(production.id, current.id)));
  await tx.emit({
    type: 'production.changed',
    productionId: current.id,
    changedFields: changed,
  });
  return { changed };
}

export const updateProductionCommand = defineCommand({
  type: 'production.update',
  scope: 'org',
  input: UpdateProductionInput,
  authorize: editProduction,
  handler: updateProduction,
});

/**
 * Moves a production to `to` and emits `production.state_changed` with the direction (invariant 7).
 * A move `productionTransition()` refuses is `invalid_transition`; a backward one without
 * `backward: true` is `backward_not_confirmed`, so an "advance" button can't move a production
 * backward. Both are 409 and write nothing. The row is locked first, so concurrent transitions see
 * each other's result.
 */
export async function transitionProduction(
  tx: CommandTx,
  ctx: HandlerContext,
  input: TransitionProductionInput,
): Promise<{
  from: ProductionState;
  to: ProductionState;
  direction: TransitionDirection;
}> {
  const orgId = tenantOf(ctx);
  const where = and(
    eq(production.orgId, orgId),
    eq(production.id, input.productionId),
  );
  await lockReminderSchedule(tx, orgId, input.productionId, 'shared');
  const [current] = await tx
    .select({ id: production.id, state: production.state })
    .from(production)
    .where(where)
    .for('no key update');
  if (!current) throw new CommandNotFound();
  const from = current.state as ProductionState;
  const result = productionTransition(from, input.to);
  if (!result.ok) {
    throw new CommandRejected('invalid_transition', { status: 409 });
  }
  if (result.direction === 'backward' && input.backward !== true) {
    throw new CommandRejected('backward_not_confirmed', { status: 409 });
  }
  await tx
    .update(production)
    .set({
      state: input.to,
      cancelledAt: input.to === 'cancelled' ? ctx.now : null,
    })
    .where(where);
  await tx.emit({
    type: 'production.state_changed',
    productionId: current.id,
    from,
    to: input.to,
    direction: result.direction,
  });
  return { from, to: input.to, direction: result.direction };
}

export const transitionProductionCommand = defineCommand({
  type: 'production.transition',
  scope: 'org',
  input: TransitionProductionInput,
  system: ['seed.synthetic'],
  authorize: changeProductionState,
  handler: transitionProduction,
});
