// `audition_stage_def.create` and `audition_stage_def.update` (#36): org-named audition stages, each
// mapped to a fixed category. Workflows key off the category, so a used stage's category is locked
// (decision 4), as for roster states (#33); its name and order aren't.
import { schema, uuidv7 } from '@tactus/db';
import {
  AUDITION_STAGE_DEF_FIELDS,
  CreateAuditionStageDefInput,
  UpdateAuditionStageDefInput,
  type AuditionCategory,
  type AuditionStageDefField,
} from '@tactus/domain';
import { and, eq, sql } from 'drizzle-orm';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandNotFound, CommandRejected } from '../errors.ts';
import { operatorOnly } from '../people/policies.ts';
import { tenantOf } from '../people/profile.ts';
import { rejectTakenName } from '../structure/shared.ts';

const { audition, auditionStageDef } = schema;

/**
 * The tenant's audition stage, or `CommandNotFound`. `lock: 'share'` holds it against a concurrent
 * category change until the transaction ends; `'no key update'` is the category change's own lock.
 */
export async function findAuditionStageDef(
  tx: CommandTx,
  orgId: string,
  auditionStageDefId: string,
  lock?: 'share' | 'no key update',
): Promise<typeof auditionStageDef.$inferSelect> {
  const query = tx
    .select()
    .from(auditionStageDef)
    .where(
      and(
        eq(auditionStageDef.orgId, orgId),
        eq(auditionStageDef.id, auditionStageDefId),
      ),
    );
  const [row] = await (lock === undefined ? query : query.for(lock));
  if (!row) throw new CommandNotFound();
  return row;
}

/** A stored category, as the domain type. */
export const asAuditionCategory = (value: string): AuditionCategory =>
  value as AuditionCategory;

/**
 * Inserts an audition stage and emits `audition_stage_def.defined`. `sortOrder` defaults to one past
 * the last. A taken name is `name_taken`.
 */
export async function createAuditionStageDef(
  tx: CommandTx,
  ctx: HandlerContext,
  input: CreateAuditionStageDefInput,
): Promise<{ auditionStageDefId: string }> {
  const orgId = tenantOf(ctx);
  let sortOrder = input.sortOrder;
  if (sortOrder === undefined) {
    const [last] = await tx
      .select({ max: sql<number | null>`max(${auditionStageDef.sortOrder})` })
      .from(auditionStageDef)
      .where(eq(auditionStageDef.orgId, orgId));
    sortOrder = (last?.max ?? 0) + 1;
  }
  const auditionStageDefId = uuidv7(ctx.clock);
  await rejectTakenName('audition_stage_def_name_idx', () =>
    tx.insert(auditionStageDef).values({
      orgId,
      id: auditionStageDefId,
      name: input.name,
      sortOrder,
      category: input.category,
    }),
  );
  await tx.emit({
    type: 'audition_stage_def.defined',
    auditionStageDefId,
    name: input.name,
    category: input.category,
  });
  return { auditionStageDefId };
}

export const createAuditionStageDefCommand = defineCommand({
  type: 'audition_stage_def.create',
  scope: 'org',
  input: CreateAuditionStageDefInput,
  system: ['seed.synthetic'],
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: createAuditionStageDef,
});

const COLUMNS = {
  name: 'name',
  sortOrder: 'sort_order',
  category: 'category',
} as const satisfies Record<
  Exclude<keyof UpdateAuditionStageDefInput, 'auditionStageDefId'>,
  AuditionStageDefField
>;

/**
 * Changes an audition stage, only in the given fields that differ, and emits
 * `audition_stage_def.changed`. Changing the category of a stage any audition uses is
 * `audition_stage_in_use` (decision 4): the row is locked first, and the audition commands lock it
 * `FOR SHARE`, so a concurrent first use can't slip past the check. A taken name is `name_taken`. If
 * nothing differs it writes and emits nothing.
 */
export async function updateAuditionStageDef(
  tx: CommandTx,
  ctx: HandlerContext,
  input: UpdateAuditionStageDefInput,
): Promise<{ changed: AuditionStageDefField[] }> {
  const orgId = tenantOf(ctx);
  const current = await findAuditionStageDef(
    tx,
    orgId,
    input.auditionStageDefId,
  );
  const set: Partial<typeof auditionStageDef.$inferInsert> = {};
  const names = new Set<AuditionStageDefField>();
  for (const key of Object.keys(COLUMNS) as (keyof typeof COLUMNS)[]) {
    const value = input[key];
    if (value !== undefined && value !== current[key]) {
      Object.assign(set, { [key]: value });
      names.add(COLUMNS[key]);
    }
  }
  const changed = AUDITION_STAGE_DEF_FIELDS.filter((name) => names.has(name));
  if (changed.length === 0) return { changed };
  if (names.has('category')) {
    await findAuditionStageDef(tx, orgId, current.id, 'no key update');
    const [used] = await tx
      .select({ id: audition.id })
      .from(audition)
      .where(
        and(
          eq(audition.orgId, orgId),
          eq(audition.auditionStageDefId, current.id),
        ),
      )
      .limit(1);
    if (used) {
      throw new CommandRejected('audition_stage_in_use', { status: 409 });
    }
  }
  await rejectTakenName('audition_stage_def_name_idx', () =>
    tx
      .update(auditionStageDef)
      .set(set)
      .where(
        and(
          eq(auditionStageDef.orgId, orgId),
          eq(auditionStageDef.id, current.id),
        ),
      ),
  );
  await tx.emit({
    type: 'audition_stage_def.changed',
    auditionStageDefId: current.id,
    changedFields: changed,
  });
  return { changed };
}

export const updateAuditionStageDefCommand = defineCommand({
  type: 'audition_stage_def.update',
  scope: 'org',
  input: UpdateAuditionStageDefInput,
  authorize: (tx, ctx) => operatorOnly(tx, ctx),
  handler: updateAuditionStageDef,
});
