// The interim authorization policy for people and orgs (C12). When #118 lands, the org-scoped
// commands here accept org admins as well; `org.create` stays operator-only.
import { isPlatformOperator, type Actor, type DbExecutor } from '@tactus/db';
import { CommandForbidden } from '../errors.ts';

/** Refuses with `CommandForbidden` unless the actor is a platform operator (ADR-029, C9). */
export async function operatorOnly(
  db: DbExecutor,
  ctx: { actor: Actor },
): Promise<void> {
  if (!(await isPlatformOperator(db, ctx.actor))) throw new CommandForbidden();
}
