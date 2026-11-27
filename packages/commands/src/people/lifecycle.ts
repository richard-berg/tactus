// The status guard for commands that only an evaluation org may run (#58).
import { getOrgLifecycle } from '@tactus/db';
import type { CommandTx } from '../define.ts';
import { CommandRejected } from '../errors.ts';

/**
 * For commands that only an evaluation org may run (#128's wipe). Locks the org row FOR SHARE for
 * the rest of the transaction, so a concurrent go-live can't land mid-transaction.
 */
export async function requireEvaluation(tx: CommandTx): Promise<void> {
  const { status } = await getOrgLifecycle(tx, { lock: 'share' });
  if (status !== 'evaluation') {
    throw new CommandRejected('org_not_in_evaluation', { status: 409 });
  }
}
