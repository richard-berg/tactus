import { wipeStatements, type KeptRows, type WipeResult } from '@tactus/db';
import { sql } from 'drizzle-orm';
import type { CommandTx } from './define.ts';
import { CommandMisuseError } from './errors.ts';
import { requireEvaluation } from './people/lifecycle.ts';

class CascadeConflict extends Error {
  readonly code = '23503';
  constructor() {
    super('retained row references a purged parent');
  }
}

/** Transaction operation for #52. The enclosing command must emit its event after the wipe. */
export async function wipeOrgData(
  tx: CommandTx,
  orgId: string,
  opts?: { keepRows?: KeptRows },
): Promise<WipeResult> {
  // runCommand tracks emitted events for its post-handler hooks. Removing an
  // event in this transaction would leave a phantom hook and defeat invariant 41.
  // Match the stored UUID instead of comparing potentially mixed-case org keys.
  const {
    rows: [state],
  } = await tx.execute<{
    matches: boolean;
    emitted: boolean;
    isolated: boolean;
  }>(sql`
    select current_setting('transaction_isolation') in ('repeatable read','serializable') as isolated,
      public.tactus_org_id()=${orgId}::uuid as matches,
      exists (select from public.domain_event
        where org_id=${orgId}::uuid
          and xact_id=pg_current_xact_id_if_assigned()::text::bigint) as emitted`);
  if (typeof tx.emit !== 'function' || !state?.matches)
    throw new CommandMisuseError('wipe_org_mismatch');
  if (!state.isolated) throw new CommandMisuseError('wipe_requires_snapshot');
  if (state.emitted) throw new CommandMisuseError('wipe_after_emit');
  await requireEvaluation(tx);
  const plan = wipeStatements(orgId, opts?.keepRows ?? {});
  for (const query of plan.preflight) {
    const result = await tx.execute<{ conflict: boolean }>(query);
    if (result.rows.some((row) => row.conflict)) throw new CascadeConflict();
  }
  const cleared: Record<string, number> = {};
  const deleted: Record<string, number> = {};
  for (const [name, query] of plan.clear)
    cleared[name] = (await tx.execute(query)).rowCount ?? 0;
  for (const [name, query] of plan.deletes)
    deleted[name] = (await tx.execute(query)).rowCount ?? 0;
  const result = await tx.execute<{
    events_deleted: string;
    audit_deleted: string;
  }>(plan.history);
  const counts = result.rows[0];
  if (!counts) throw new Error('missing history purge counts');
  return {
    cleared,
    deleted,
    eventsDeleted: Number(counts.events_deleted),
    auditDeleted: Number(counts.audit_deleted),
  };
}
