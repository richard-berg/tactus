// Shared lookups for the taxonomy commands (#35).
import { Temporal } from '@tactus/clock';
import {
  encodeInstant,
  schema,
  truncateInstant,
  type InstantRange,
} from '@tactus/db';
import { and, eq, sql } from 'drizzle-orm';
import type { HandlerContext } from '../context.ts';
import type { CommandTx } from '../define.ts';
import { CommandNotFound, CommandRejected } from '../errors.ts';

const { personGroup, position, positionHolder } = schema;

/** The tenant's group, or `CommandNotFound`. */
export async function findGroup(
  tx: CommandTx,
  orgId: string,
  groupId: string,
): Promise<typeof personGroup.$inferSelect> {
  const [row] = await tx
    .select()
    .from(personGroup)
    .where(and(eq(personGroup.orgId, orgId), eq(personGroup.id, groupId)));
  if (!row) throw new CommandNotFound();
  return row;
}

/** The tenant's manual group, `CommandNotFound`, or `group_not_manual` (409) for an expression group. */
export async function findManualGroup(
  tx: CommandTx,
  orgId: string,
  groupId: string,
): Promise<typeof personGroup.$inferSelect> {
  const group = await findGroup(tx, orgId, groupId);
  if (group.kind !== 'manual') {
    throw new CommandRejected('group_not_manual', { status: 409 });
  }
  return group;
}

/**
 * The tenant's position, or `CommandNotFound`. `lock` takes `FOR NO KEY UPDATE` on it, which
 * serializes the holder checks on one position.
 */
export async function findPosition(
  tx: CommandTx,
  orgId: string,
  positionId: string,
  { lock = false } = {},
): Promise<typeof position.$inferSelect> {
  const query = tx
    .select()
    .from(position)
    .where(and(eq(position.orgId, orgId), eq(position.id, positionId)));
  const [row] = lock ? await query.for('no key update') : await query;
  if (!row) throw new CommandNotFound();
  return row;
}

/**
 * The most people holding the position at any one instant of `range`, not counting `except`. Holder
 * counts only rise where a range starts, so it's enough to count at `range.from` and at every later
 * start inside the range.
 */
export async function maxConcurrentHolders(
  tx: CommandTx,
  orgId: string,
  positionId: string,
  range: InstantRange,
  except?: string,
): Promise<number> {
  const from = sql`${encodeInstant(range.from)}::timestamptz`;
  const to =
    range.to === null
      ? sql`'infinity'::timestamptz`
      : sql`${encodeInstant(range.to)}::timestamptz`;
  const others = sql`h.org_id = ${orgId} and h.position_id = ${positionId}
    ${except === undefined ? sql`` : sql`and h.org_person_id <> ${except}`}`;
  const { rows } = await tx.execute<{ n: number }>(sql`
    select coalesce(max((select count(*) from ${positionHolder} h
      where ${others} and h.valid_during @> p.at)), 0)::int as n
    from (
      select ${from} as at
      union
      select lower(h.valid_during) from ${positionHolder} h
      where ${others} and lower(h.valid_during) > ${from} and lower(h.valid_during) < ${to}
    ) p`);
  return rows[0]?.n ?? 0;
}

/** Rejects with `max_holders_exceeded` (409) if one more holder over `range` would exceed the limit. */
export async function checkCapacity(
  tx: CommandTx,
  orgId: string,
  target: { id: string; maxHolders: number | null },
  range: InstantRange,
  orgPersonId: string,
): Promise<void> {
  if (target.maxHolders === null) return;
  const held = await maxConcurrentHolders(
    tx,
    orgId,
    target.id,
    range,
    orgPersonId,
  );
  if (held + 1 > target.maxHolders) {
    throw new CommandRejected('max_holders_exceeded', { status: 409 });
  }
}

/** `at` from the input, or the command's instant, truncated to microseconds. */
export const atOf = (
  ctx: HandlerContext,
  at: string | undefined,
): Temporal.Instant =>
  truncateInstant(at === undefined ? ctx.now : Temporal.Instant.from(at));

/** The open fact (`valid_during` with no upper bound) among `rows`. */
export function openOf<R extends { validDuring: InstantRange }>(
  rows: R[],
): R | undefined {
  return rows.find((row) => row.validDuring.to === null);
}

/** Whether an open fact is in effect by `at` (it started at or before it), so "starting at `at`" is a no-op. */
export const inEffectBy = (
  open: { validDuring: InstantRange } | undefined,
  at: Temporal.Instant,
): boolean =>
  open !== undefined &&
  Temporal.Instant.compare(open.validDuring.from, at) <= 0;
