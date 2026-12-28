// Global account and org creation remain operator-only (C12). The administration
// and directory commands use the capabilities in permissions/directory.ts.
import { isPlatformOperator, type Actor, type DbExecutor } from '@tactus/db';
import { CommandForbidden } from '../errors.ts';

/** Refuses with `CommandForbidden` unless the actor is a platform operator (ADR-029, C9). */
export async function operatorOnly(
  db: DbExecutor,
  ctx: { actor: Actor },
): Promise<void> {
  if (!(await isPlatformOperator(db, ctx.actor))) throw new CommandForbidden();
}
