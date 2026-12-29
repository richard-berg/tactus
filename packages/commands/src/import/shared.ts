import { schema } from '@tactus/db';
import { and, eq } from 'drizzle-orm';
import type { HandlerContext } from '../context.ts';
import type { CommandTx } from '../define.ts';
import { CommandForbidden, CommandNotFound } from '../errors.ts';
import { tenantOf } from '../people/profile.ts';
import { commitConflict } from './writer.ts';

const { importRun } = schema;

/**
 * Only the system purposes explicitly listed on each command bypass
 * authorization through the existing command runner.
 */
export function refuseImportActor(): Promise<void> {
  return Promise.reject(new CommandForbidden());
}

export async function lockImportRun(
  tx: CommandTx,
  ctx: HandlerContext,
  runId: string,
  mappingId?: string,
) {
  if (ctx.source !== 'import') throw new CommandForbidden();

  const orgId = tenantOf(ctx);

  const [run] = await tx
    .select({
      profileId: importRun.profileId,
      orgName: importRun.orgName,
      timeZone: importRun.timeZone,
      status: importRun.status,
      progress: importRun.progress,
      wipe: importRun.wipe,
      wipedAt: importRun.wipedAt,
    })
    .from(importRun)
    .where(and(eq(importRun.orgId, orgId), eq(importRun.id, runId)))
    .for('update');

  if (run === undefined || run.progress.mappingId !== mappingId)
    throw new CommandNotFound();
  if (run.status !== 'mapping' && run.status !== 'committing')
    throw new CommandForbidden();
  if (
    run.wipe &&
    ctx.actor.kind === 'system' &&
    ctx.actor.purpose === 'import.commit' &&
    (run.status !== 'committing' || !run.wipedAt)
  )
    commitConflict();

  const { profileId, orgName, timeZone } = run;
  return { orgId, profileId, orgName, timeZone };
}
