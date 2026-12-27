import { schema } from '@tactus/db';
import { and, eq } from 'drizzle-orm';
import type { CommandTx } from '../define.ts';
import type { MappingReviewItem } from './record-mapping.ts';
import { commitConflict } from './writer.ts';

const { importProfile, importDecision, importReviewItem } = schema;
type Decision = Pick<
  typeof importDecision.$inferSelect,
  'kind' | 'subjectKey' | 'fingerprint' | 'value'
>;
type Matches = (
  items: readonly MappingReviewItem[],
  decisions: readonly Decision[],
) => boolean;

/** A trusted worker binds the plan to the review rows and profile decisions it read. */
export class MappingGuard {
  readonly matches: Matches;
  constructor(matches: Matches) {
    this.matches = matches;
  }
}

/** The caller already holds the run lock used by recordMapping. */
export async function checkMapping(
  tx: CommandTx,
  orgId: string,
  profileId: string,
  runId: string,
  guard: MappingGuard,
): Promise<void> {
  // Serialize new decisions via the profile FK, and protect existing ones
  // against replacement or deletion through the end of this batch.
  const [profile] = await tx
    .select({ id: importProfile.id })
    .from(importProfile)
    .where(and(eq(importProfile.orgId, orgId), eq(importProfile.id, profileId)))
    .for('update');
  if (!profile) commitConflict();
  const decisions = await tx
    .select({
      kind: importDecision.kind,
      subjectKey: importDecision.subjectKey,
      fingerprint: importDecision.fingerprint,
      value: importDecision.value,
    })
    .from(importDecision)
    .where(
      and(
        eq(importDecision.orgId, orgId),
        eq(importDecision.profileId, profileId),
      ),
    )
    .for('share');
  const items = await tx
    .select({
      kind: importReviewItem.kind,
      subjectKey: importReviewItem.subjectKey,
      fingerprint: importReviewItem.fingerprint,
      blocking: importReviewItem.blocking,
      status: importReviewItem.status,
      proposal: importReviewItem.proposal,
      defaultValue: importReviewItem.defaultValue,
      sortKey: importReviewItem.sortKey,
    })
    .from(importReviewItem)
    .where(
      and(eq(importReviewItem.orgId, orgId), eq(importReviewItem.runId, runId)),
    )
    .for('share');
  if (!guard.matches(items, decisions)) commitConflict();
}
