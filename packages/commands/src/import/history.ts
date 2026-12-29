import { encodeInstantRange, type InstantRange, type schema } from '@tactus/db';
import { and, eq, type SQL } from 'drizzle-orm';
import type { HandlerContext } from '../context.ts';
import type { CommandTx } from '../define.ts';
import { CommandForbidden, CommandNotFound } from '../errors.ts';
import { tenantOf } from '../people/profile.ts';

type HistoryTable =
  | typeof schema.rosterEntry
  | typeof schema.sectionAssignment
  | typeof schema.groupMembership
  | typeof schema.positionHolder;

/**
 * Only import.commit may correct a previously imported fact. Never move a
 * binding to a different person or target. Keep its ID so every external
 * reference survives the DELETE and the caller's openFact in the same tx.
 */
export async function prepareCorrection(
  tx: CommandTx,
  ctx: HandlerContext,
  table: HistoryTable,
  id: string,
  range: InstantRange,
  ...keys: SQL[]
): Promise<'unchanged' | 'replace'> {
  if (
    ctx.actor.kind !== 'system' ||
    ctx.actor.purpose !== 'import.commit' ||
    ctx.source !== 'import'
  )
    throw new CommandForbidden();
  const where = and(eq(table.orgId, tenantOf(ctx)), eq(table.id, id), ...keys);
  const [fact] = await tx
    .select({ validDuring: table.validDuring })
    .from(table)
    .where(where)
    .for('update');
  if (!fact) throw new CommandNotFound();
  if (encodeInstantRange(fact.validDuring) === encodeInstantRange(range))
    return 'unchanged';
  await tx.delete(table).where(where);
  return 'replace';
}
