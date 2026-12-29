// `position.create`, `position.update`, `position.add_holder`, and `position.end_holder` (#35), and
// the operation `recordPositionHolderHistory()`. Holders are time-ranged facts (#29). `max_holders` is
// enforced here, not by a constraint (decision 10): every holder write locks the position row, then
// counts the holders at every instant of the new range.
import {
  closeFact,
  openFact,
  replaceFact,
  schema,
  truncateInstant,
  uuidv7,
  type InstantRange,
} from '@tactus/db';
import {
  CreatePositionInput,
  POSITION_FIELDS,
  PositionHolderInput,
  UpdatePositionInput,
  type PositionField,
} from '@tactus/domain';
import { and, eq } from 'drizzle-orm';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandRejected } from '../errors.ts';
import { manageDirectory } from '../permissions/directory.ts';
import { prepareCorrection } from '../import/history.ts';
import { tenantOf } from '../people/profile.ts';
import { rejectTakenName, requireOrgPerson } from '../structure/shared.ts';
import {
  atOf,
  checkCapacity,
  findPosition,
  maxConcurrentHolders,
  openOf,
  inEffectBy,
} from './shared.ts';

const { position, positionHolder } = schema;

/** Inserts a position and emits `position.defined`. A taken name is `name_taken`. */
export async function createPosition(
  tx: CommandTx,
  ctx: HandlerContext,
  input: CreatePositionInput,
): Promise<{ positionId: string }> {
  const orgId = tenantOf(ctx);
  const positionId = uuidv7(ctx.clock);
  await rejectTakenName('position_name_idx', () =>
    tx.insert(position).values({
      orgId,
      id: positionId,
      name: input.name,
      category: input.category ?? null,
      maxHolders: input.maxHolders ?? null,
    }),
  );
  await tx.emit({ type: 'position.defined', positionId, name: input.name });
  return { positionId };
}

export const createPositionCommand = defineCommand({
  type: 'position.create',
  scope: 'org',
  input: CreatePositionInput,
  system: ['seed.synthetic'],
  authorize: manageDirectory,
  handler: createPosition,
});

/**
 * Changes a position's name, category, or limit, only where they differ, and emits `position.changed`.
 * Lowering `maxHolders` below the most holders at any instant from the command's instant on is
 * `max_holders_exceeded`; that check runs with the position row locked. A taken name is `name_taken`.
 * If nothing differs it writes and emits nothing.
 */
export async function updatePosition(
  tx: CommandTx,
  ctx: HandlerContext,
  input: UpdatePositionInput,
): Promise<{ changed: PositionField[] }> {
  const orgId = tenantOf(ctx);
  const current = await findPosition(tx, orgId, input.positionId);
  const set: Partial<typeof position.$inferInsert> = {};
  const names = new Set<PositionField>();
  if (input.name !== undefined && input.name !== current.name) {
    set.name = input.name;
    names.add('name');
  }
  if (input.category !== undefined && input.category !== current.category) {
    set.category = input.category;
    names.add('category');
  }
  if (
    input.maxHolders !== undefined &&
    input.maxHolders !== current.maxHolders
  ) {
    set.maxHolders = input.maxHolders;
    names.add('max_holders');
  }
  const changed = POSITION_FIELDS.filter((name) => names.has(name));
  if (changed.length === 0) return { changed };
  const max = set.maxHolders;
  if (max != null) {
    // An apparent increase can become a decrease while we wait for another writer.
    const locked = await findPosition(tx, orgId, current.id, { lock: true });
    if (locked.maxHolders === null || max < locked.maxHolders) {
      const held = await maxConcurrentHolders(tx, orgId, locked.id, {
        from: ctx.now,
        to: null,
      });
      if (held > max) {
        throw new CommandRejected('max_holders_exceeded', { status: 409 });
      }
    }
  }
  await rejectTakenName('position_name_idx', () =>
    tx
      .update(position)
      .set(set)
      .where(and(eq(position.orgId, orgId), eq(position.id, current.id))),
  );
  await tx.emit({
    type: 'position.changed',
    positionId: current.id,
    changedFields: changed,
  });
  return { changed };
}

export const updatePositionCommand = defineCommand({
  type: 'position.update',
  scope: 'org',
  input: UpdatePositionInput,
  authorize: manageDirectory,
  handler: updatePosition,
});

type Key = { orgId: string; positionId: string; orgPersonId: string };

/** The key's holder facts, read without locking. */
const holdingsOf = (tx: CommandTx, key: Key) =>
  tx
    .select({ id: positionHolder.id, validDuring: positionHolder.validDuring })
    .from(positionHolder)
    .where(
      and(
        eq(positionHolder.orgId, key.orgId),
        eq(positionHolder.positionId, key.positionId),
        eq(positionHolder.orgPersonId, key.orgPersonId),
      ),
    );

/**
 * Makes the person a holder from `at` (default: the command's instant) onward, with `replaceFact()`
 * (splicing later facts, C6). An open holding that started at or before `at` makes it a no-op. Otherwise
 * it locks the position row and refuses with `max_holders_exceeded` if anyone else's holdings plus
 * this one would exceed the limit at any instant from `at` on. `at` inside a closed past holding fails
 * with `fact_overlap`.
 */
export async function addPositionHolder(
  tx: CommandTx,
  ctx: HandlerContext,
  input: PositionHolderInput,
): Promise<{ changed: boolean; positionHolderId: string | null }> {
  const key: Key = {
    orgId: tenantOf(ctx),
    positionId: input.positionId,
    orgPersonId: input.orgPersonId,
  };
  await findPosition(tx, key.orgId, key.positionId);
  await requireOrgPerson(tx, key.orgId, key.orgPersonId);
  const at = atOf(ctx, input.at);
  // Found before any lock: a lock assigns a transaction ID (invariant 41).
  const open = openOf(await holdingsOf(tx, key));
  if (open && inEffectBy(open, at)) {
    return { changed: false, positionHolderId: open.id };
  }
  const target = await findPosition(tx, key.orgId, key.positionId, {
    lock: true,
  });
  await checkCapacity(
    tx,
    key.orgId,
    target,
    { from: at, to: null },
    key.orgPersonId,
  );
  const positionHolderId = uuidv7(ctx.clock);
  const { changed } = await replaceFact(tx, positionHolder, {
    key,
    at,
    id: positionHolderId,
    values: {},
  });
  if (!changed) return { changed: false, positionHolderId: null };
  await tx.emit({
    type: 'position.holder_started',
    positionId: key.positionId,
    orgPersonId: key.orgPersonId,
    at: at.toString(),
  });
  return { changed: true, positionHolderId };
}

export const addPositionHolderCommand = defineCommand({
  type: 'position.add_holder',
  scope: 'org',
  input: PositionHolderInput,
  system: ['seed.synthetic'],
  authorize: manageDirectory,
  handler: addPositionHolder,
});

/**
 * Ends the person's open holding at `at` (default: the command's instant) with `closeFact()`, and
 * emits `position.holder_ended`. With no open holding it's a no-op.
 */
export async function endPositionHolder(
  tx: CommandTx,
  ctx: HandlerContext,
  input: PositionHolderInput,
): Promise<{ changed: boolean }> {
  const key: Key = {
    orgId: tenantOf(ctx),
    positionId: input.positionId,
    orgPersonId: input.orgPersonId,
  };
  await findPosition(tx, key.orgId, key.positionId);
  await requireOrgPerson(tx, key.orgId, key.orgPersonId);
  const at = atOf(ctx, input.at);
  if (!openOf(await holdingsOf(tx, key))) return { changed: false };
  await closeFact(tx, positionHolder, { key, at });
  await tx.emit({
    type: 'position.holder_ended',
    positionId: key.positionId,
    orgPersonId: key.orgPersonId,
    at: at.toString(),
  });
  return { changed: true };
}

export const endPositionHolderCommand = defineCommand({
  type: 'position.end_holder',
  scope: 'org',
  input: PositionHolderInput,
  authorize: manageDirectory,
  handler: endPositionHolder,
});

export interface RecordPositionHolderHistoryInput {
  positionId: string;
  orgPersonId: string;
  /** Such as `seasonRange()` of an imported season. */
  validDuring: InstantRange;
  /** Already bound by import.commit_batch for a retry or C6 correction. */
  existingId?: string | undefined;
}

/**
 * Inserts a holding with the given, possibly closed, range (`openFact()`), for imports (#56) and #121;
 * there's no command. `max_holders` is checked over the range, with the position locked. An overlap
 * fails with `23P01` (`fact_overlap`). Emits `position.holder_started` at the start, and
 * `position.holder_ended` at the end if the range is closed.
 */
export async function recordPositionHolderHistory(
  tx: CommandTx,
  ctx: HandlerContext,
  input: RecordPositionHolderHistoryInput,
): Promise<{ positionHolderId: string; unchanged?: true }> {
  const orgId = tenantOf(ctx);
  await requireOrgPerson(tx, orgId, input.orgPersonId);
  const target = await findPosition(tx, orgId, input.positionId, {
    lock: true,
  });
  const validDuring = {
    from: truncateInstant(input.validDuring.from),
    to: input.validDuring.to && truncateInstant(input.validDuring.to),
  };
  await checkCapacity(tx, orgId, target, validDuring, input.orgPersonId);
  if (
    input.existingId !== undefined &&
    (await prepareCorrection(
      tx,
      ctx,
      positionHolder,
      input.existingId,
      input.validDuring,
      eq(positionHolder.orgPersonId, input.orgPersonId),
      eq(positionHolder.positionId, input.positionId),
    )) === 'unchanged'
  ) {
    return { positionHolderId: input.existingId, unchanged: true };
  }
  const positionHolderId = input.existingId ?? uuidv7(ctx.clock);
  await openFact(tx, positionHolder, {
    orgId,
    id: positionHolderId,
    positionId: input.positionId,
    orgPersonId: input.orgPersonId,
    validDuring,
  });
  const ids = { positionId: input.positionId, orgPersonId: input.orgPersonId };
  await tx.emit({
    type: 'position.holder_started',
    ...ids,
    at: validDuring.from.toString(),
  });
  if (validDuring.to !== null) {
    await tx.emit({
      type: 'position.holder_ended',
      ...ids,
      at: validDuring.to.toString(),
    });
  }
  return { positionHolderId };
}
