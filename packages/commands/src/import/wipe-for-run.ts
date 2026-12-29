import { activeAt, schema } from '@tactus/db';
import { ImportRunInput, ImportRunUploads } from '@tactus/domain';
import { and, eq, inArray, isNotNull, isNull, ne } from 'drizzle-orm';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandForbidden, CommandRejected } from '../errors.ts';
import { requireEvaluation } from '../people/lifecycle.ts';
import { hasLoginAccess } from '../permissions/login.ts';
import { postgresError } from '../pg-error.ts';
import { openOf } from '../taxonomy/shared.ts';
import { wipeOrgData } from '../wipe.ts';
import { lockedRun } from './runs.ts';
import { refuseImportActor } from './shared.ts';
import { commitConflict } from './writer.ts';

const {
  importRun,
  importSource,
  orgPerson,
  roleAssignment: role,
  externalRef,
  policyBinding,
} = schema;

/** Only the commit job may erase an evaluation org, once per confirmed run. */
export async function wipeForRun(
  tx: CommandTx,
  ctx: HandlerContext,
  { runId }: ImportRunInput,
) {
  if (ctx.source !== 'import') throw new CommandForbidden();
  await requireEvaluation(tx);
  const run = await lockedRun(tx, ctx, runId);
  if (
    run.status !== 'committing' ||
    !run.wipe ||
    run.mode !== 'replay' ||
    run.wipedAt !== null
  )
    commitConflict();

  const { orgId, profileId } = run;
  const sources = await tx
    .select({ id: importSource.id })
    .from(importSource)
    .where(
      and(eq(importSource.orgId, orgId), eq(importSource.profileId, profileId)),
    );
  const uploads = ImportRunUploads.parse(run.uploads);
  if (!sources.length || sources.some(({ id }) => !Object.hasOwn(uploads, id)))
    commitConflict();

  // Hold each retained link and grant, and the binding used for the final
  // check. A concurrent edit must wait or invalidate this transaction's snapshot.
  const anchors = await tx
    .select({
      orgPersonId: orgPerson.id,
      roleId: role.id,
      validDuring: role.validDuring,
    })
    .from(orgPerson)
    .innerJoin(
      role,
      and(eq(role.orgId, orgId), eq(role.orgPersonId, orgPerson.id)),
    )
    .where(
      and(
        eq(orgPerson.orgId, orgId),
        isNotNull(orgPerson.personId),
        eq(role.role, 'org_admin'),
        isNull(role.scopeGroupId),
        isNull(role.productionId),
        activeAt(role.validDuring, ctx.now),
      ),
    )
    .for('update');
  // Future grants are purged, including scheduled successors. Keep every
  // current anchor, but at least one must hold an open-ended grant.
  if (!openOf(anchors)) throw new CommandRejected('wipe_would_lock_out');
  const people = anchors.map((a) => a.orgPersonId);
  const refs = await tx
    .select({ id: externalRef.id })
    .from(externalRef)
    .where(
      and(
        eq(externalRef.orgId, orgId),
        eq(externalRef.entityType, 'org_person'),
        inArray(externalRef.entityId, people),
      ),
    )
    .for('update');
  await tx
    .select({ id: policyBinding.id })
    .from(policyBinding)
    .where(
      and(
        eq(policyBinding.orgId, orgId),
        eq(policyBinding.policy, 'login_access'),
      ),
    )
    .for('share');

  // Custom definitions and referenced people can disappear in the purge.
  // Clear their values before it removes the corresponding audit history.
  await tx
    .update(orgPerson)
    .set({ custom: {} })
    .where(
      and(
        eq(orgPerson.orgId, orgId),
        inArray(orgPerson.id, people),
        ne(orgPerson.custom, {}),
      ),
    );

  const { deleted, eventsDeleted, auditDeleted } = await wipeOrgData(
    tx,
    orgId,
    {
      keepRows: {
        org_person: people,
        role_assignment: anchors.map((a) => a.roleId),
        external_ref: refs.map((ref) => ref.id),
      },
    },
  ).catch((error: unknown) => {
    const pg = postgresError(error);
    if (pg?.code === '23514' && pg.constraint === 'import_wipe_start_event')
      commitConflict();
    throw error;
  });
  for (const orgPersonId of people) {
    const allowed = await hasLoginAccess(tx, {
      orgId,
      orgPersonId,
      at: ctx.now,
    }).catch(() => false);
    if (!allowed) throw new CommandRejected('wipe_would_lock_out');
  }

  await tx
    .update(importRun)
    .set({ wipedAt: ctx.now })
    .where(and(eq(importRun.orgId, orgId), eq(importRun.id, runId)));
  await tx.emit({
    type: 'import.org_wiped',
    runId,
    purgedTables: Object.keys(deleted).length,
    rowsDeleted: Object.values(deleted).reduce((sum, count) => sum + count, 0),
    eventsDeleted,
    auditDeleted,
    anchors: people.length,
  });
}

export const wipeForRunCommand = defineCommand({
  type: 'import.wipe_for_run',
  scope: 'org',
  wipeIsolation: true,
  system: ['job.import.commit'],
  input: ImportRunInput,
  authorize: refuseImportActor,
  handler: wipeForRun,
});
