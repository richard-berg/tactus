// `roster_state_def.create` and `roster_state_def.update` (#33): org-named roster states, each mapped
// to a fixed category (product decision 13). Workflows key off the category, never the name, so a
// used state's category is locked (decision 7); its name, color, and order aren't.
import { schema, uuidv7 } from '@tactus/db';
import {
  CreateRosterStateDefInput,
  ROSTER_STATE_DEF_FIELDS,
  UpdateRosterStateDefInput,
  type RosterCategory,
  type RosterStateDefField,
} from '@tactus/domain';
import { and, eq, sql } from 'drizzle-orm';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandNotFound, CommandRejected } from '../errors.ts';
import { operatorOnly } from '../people/policies.ts';
import { tenantOf } from '../people/profile.ts';
import { rejectTakenName } from '../structure/shared.ts';

const { rosterEntry, rosterStateDef } = schema;

/**
 * The tenant's roster state, or `CommandNotFound`. `lock: 'share'` holds it against a concurrent
 * category change until the transaction ends; `'no key update'` is the category change's own lock.
 */
export async function findRosterStateDef(
  tx: CommandTx,
  orgId: string,
  rosterStateDefId: string,
  lock?: 'share' | 'no key update',
): Promise<typeof rosterStateDef.$inferSelect> {
  const query = tx
    .select()
    .from(rosterStateDef)
    .where(
      and(
        eq(rosterStateDef.orgId, orgId),
        eq(rosterStateDef.id, rosterStateDefId),
      ),
    );
  const [row] = await (lock === undefined ? query : query.for(lock));
  if (!row) throw new CommandNotFound();
  return row;
}

/** A stored category, as the domain type. */
export const asRosterCategory = (value: string): RosterCategory =>
  value as RosterCategory;

/**
 * Inserts a roster state and emits `roster_state_def.defined`. `sortOrder` defaults to one past the
 * last. A taken name is `name_taken`.
 */
export async function createRosterStateDef(
  tx: CommandTx,
  ctx: HandlerContext,
  input: CreateRosterStateDefInput,
): Promise<{ rosterStateDefId: string }> {
  const orgId = tenantOf(ctx);
  let sortOrder = input.sortOrder;
  if (sortOrder === undefined) {
    const [last] = await tx
      .select({ max: sql<number | null>`max(${rosterStateDef.sortOrder})` })
      .from(rosterStateDef)
      .where(eq(rosterStateDef.orgId, orgId));
    sortOrder = (last?.max ?? 0) + 1;
  }
  const rosterStateDefId = uuidv7(ctx.clock);
  await rejectTakenName('roster_state_def_name_idx', () =>
    tx.insert(rosterStateDef).values({
      orgId,
      id: rosterStateDefId,
      name: input.name,
      color: input.color,
      sortOrder,
      category: input.category,
    }),
  );
  await tx.emit({
    type: 'roster_state_def.defined',
    rosterStateDefId,
    name: input.name,
    category: input.category,
  });
  return { rosterStateDefId };
}

export const createRosterStateDefCommand = defineCommand({
  type: 'roster_state_def.create',
  scope: 'org',
  input: CreateRosterStateDefInput,
  system: ['seed.synthetic'],
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: createRosterStateDef,
});

const COLUMNS = {
  name: 'name',
  color: 'color',
  sortOrder: 'sort_order',
  category: 'category',
} as const satisfies Record<
  Exclude<keyof UpdateRosterStateDefInput, 'rosterStateDefId'>,
  RosterStateDefField
>;

/**
 * Changes a roster state, only in the given fields that differ, and emits `roster_state_def.changed`.
 * Changing the category of a state any roster entry uses is `roster_state_in_use` (decision 7): the
 * row is locked first, and `roster.set_state` locks it `FOR SHARE`, so a concurrent first use can't
 * slip past the check. A taken name is `name_taken`. If nothing differs it writes and emits nothing.
 */
export async function updateRosterStateDef(
  tx: CommandTx,
  ctx: HandlerContext,
  input: UpdateRosterStateDefInput,
): Promise<{ changed: RosterStateDefField[] }> {
  const orgId = tenantOf(ctx);
  const current = await findRosterStateDef(tx, orgId, input.rosterStateDefId);
  const set: Partial<typeof rosterStateDef.$inferInsert> = {};
  const names = new Set<RosterStateDefField>();
  for (const key of Object.keys(COLUMNS) as (keyof typeof COLUMNS)[]) {
    const value = input[key];
    if (value !== undefined && value !== current[key]) {
      Object.assign(set, { [key]: value });
      names.add(COLUMNS[key]);
    }
  }
  const changed = ROSTER_STATE_DEF_FIELDS.filter((name) => names.has(name));
  if (changed.length === 0) return { changed };
  if (names.has('category')) {
    await findRosterStateDef(tx, orgId, current.id, 'no key update');
    const [used] = await tx
      .select({ id: rosterEntry.id })
      .from(rosterEntry)
      .where(
        and(
          eq(rosterEntry.orgId, orgId),
          eq(rosterEntry.rosterStateDefId, current.id),
        ),
      )
      .limit(1);
    if (used) {
      throw new CommandRejected('roster_state_in_use', { status: 409 });
    }
  }
  await rejectTakenName('roster_state_def_name_idx', () =>
    tx
      .update(rosterStateDef)
      .set(set)
      .where(
        and(eq(rosterStateDef.orgId, orgId), eq(rosterStateDef.id, current.id)),
      ),
  );
  await tx.emit({
    type: 'roster_state_def.changed',
    rosterStateDefId: current.id,
    changedFields: changed,
  });
  return { changed };
}

export const updateRosterStateDefCommand = defineCommand({
  type: 'roster_state_def.update',
  scope: 'org',
  input: UpdateRosterStateDefInput,
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: updateRosterStateDef,
});
