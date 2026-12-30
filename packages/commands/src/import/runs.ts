import { getOrg, schema, uuidv7, type DbExecutor } from '@tactus/db';
import {
  IMPORT_RUN_STATUSES,
  IMPORT_ERROR_CODES,
  ImportRunCounts,
  ImportRunInput,
  ImportRunProgress,
  ImportRunUploads,
  StartImportRunInput,
  canTransitionImportRun,
  type ImportRunStatus,
  type ImportErrorCode,
} from '@tactus/domain';
import { and, eq, exists, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import {
  CommandForbidden,
  CommandMisuseError,
  CommandNotFound,
  CommandRejected,
} from '../errors.ts';
import { requireEvaluation } from '../people/lifecycle.ts';
import { tenantOf } from '../people/profile.ts';
import { administerOrg } from '../permissions/directory.ts';
import { enabledConfig, imports } from './registry.ts';
import { refuseImportActor } from './shared.ts';
import { idleProfile } from './sources.ts';

const { importRun: run, importSource: source, importReviewItem: item } = schema;
type Run = typeof run.$inferSelect;
const target = (orgId: string, runId: string) =>
  and(eq(run.orgId, orgId), eq(run.id, runId));

/** A failed run may have changed tenant data in a prior committed batch.
 * A wipe purges the old batch events along with that data. */
export function importRunRequiresWipe(db: Pick<DbExecutor, 'select'>) {
  const { domainEvent: event } = schema;
  const batch = db
    .select({ id: event.id })
    .from(event)
    .where(
      and(
        eq(event.orgId, run.orgId),
        eq(event.type, 'import.batch_committed'),
        eq(sql`${event.payload}->>'runId'`, sql`${run.id}::text`),
      ),
    );
  return sql<boolean>`(${or(
    eq(run.status, 'committed'),
    and(eq(run.status, 'failed'), exists(batch)),
  )})`;
}

export function assertImportTransition(
  from: ImportRunStatus,
  to: ImportRunStatus,
) {
  if (!canTransitionImportRun(from, to))
    throw new CommandMisuseError('invalid_import_transition');
}

export async function lockedRun(
  tx: CommandTx,
  ctx: HandlerContext,
  runId: string,
) {
  const [row] = await tx
    .select()
    .from(run)
    .where(target(tenantOf(ctx), runId))
    .for('update');
  if (!row) throw new CommandNotFound();
  return row;
}
export async function reviewable(
  tx: CommandTx,
  ctx: HandlerContext,
  runId: string,
) {
  const row = await lockedRun(tx, ctx, runId);
  if (row.status !== 'awaiting_review')
    throw new CommandRejected('run_not_reviewable');
  return row;
}
async function pending(tx: CommandTx, { orgId, id }: Run) {
  const [row] = await tx
    .select({ id: item.id })
    .from(item)
    .where(
      and(
        eq(item.orgId, orgId),
        eq(item.runId, id),
        eq(item.status, 'pending'),
      ),
    )
    .limit(1);
  return row !== undefined;
}
// Serialize a tenant's run jobs, including cleanup after a cancelled in-flight fetch.
async function enqueue(
  tx: CommandTx,
  ctx: HandlerContext,
  runId: string,
  task: 'fetch' | 'map' | 'commit' | 'cleanup',
  mappingId?: string,
) {
  await tx.enqueue(
    imports(ctx).tasks[task],
    { runId, ...(mappingId && { mappingId }) },
    {
      maxAttempts: task === 'cleanup' ? 5 : 3,
      queueName: 'import.run.' + tenantOf(ctx).toLowerCase(),
    },
  );
}

export async function transition(
  tx: CommandTx,
  ctx: HandlerContext,
  row: Run,
  to: ImportRunStatus,
  errorCode?: ImportErrorCode,
  counts?: ImportRunCounts,
) {
  const { orgId, id: runId, status: from } = row;
  assertImportTransition(from, to);
  if (
    (to === 'failed') !== (errorCode !== undefined) ||
    (to === 'committed') !== (counts !== undefined) ||
    (to === 'committed' && row.wipe && !row.wipedAt) ||
    (from === 'committing' &&
      to === 'awaiting_review' &&
      (!row.wipe || !row.wipedAt || !(await pending(tx, row))))
  )
    throw new CommandMisuseError('invalid_import_transition');
  if (to === 'committing' || to === 'committed') {
    await requireEvaluation(tx);
    if (await pending(tx, row)) throw new CommandRejected('review_pending');
  }
  const terminal = to === 'committed' || to === 'failed' || to === 'cancelled';
  // Each pass owns its own job, even when two decisions share a request ID.
  const mappingId = to === 'mapping' ? uuidv7(ctx.clock) : undefined;
  await tx
    .update(run)
    .set({
      status: to,
      errorCode: errorCode ?? null,
      finishedAt: terminal ? ctx.now : null,
      progress: { phase: to, done: 0, ...(mappingId && { mappingId }) },
      ...(counts ? { counts } : {}),
    })
    .where(target(orgId, runId));
  await tx.emit({
    type: 'import.run_status_changed',
    runId,
    from,
    to,
    ...(errorCode ? { errorCode } : {}),
  });
  if (to === 'mapping') await enqueue(tx, ctx, runId, 'map', mappingId);
  if (to === 'committing') await enqueue(tx, ctx, runId, 'commit');
  if (to === 'cancelled' || to === 'committed')
    await enqueue(tx, ctx, runId, 'cleanup');
}

export const startImportRunCommand = defineCommand({
  type: 'import.start_run',
  scope: 'org',
  input: StartImportRunInput,
  authorize: administerOrg,
  async handler(tx, ctx, { mode, autoCommit, wipe, confirmSlug }) {
    await requireEvaluation(tx);
    const orgId = tenantOf(ctx);
    if (ctx.actor.kind !== 'person') throw new CommandForbidden();
    // requireEvaluation holds a share lock on this tenant's org row.
    const { slug, name, timeZone } = await getOrg(tx);
    if (wipe && confirmSlug !== slug)
      throw new CommandRejected('confirm_mismatch', { status: 422 });
    const profile = await idleProfile(tx, orgId);
    // Capture predecessors under the profile lock, even with tied timestamps.
    const previous = await tx
      .select({ id: run.id, requiresWipe: importRunRequiresWipe(tx) })
      .from(run)
      .where(eq(run.orgId, orgId));
    const requiresWipe = previous.some((row) => row.requiresWipe);
    if (wipe && !requiresWipe) throw new CommandRejected('nothing_to_replay');
    if (!wipe && requiresWipe) throw new CommandRejected('wipe_required');
    if (!profile) throw new CommandRejected('no_sources');
    const sources = await tx
      .select()
      .from(source)
      .where(and(eq(source.orgId, orgId), eq(source.profileId, profile.id)))
      .for('share');
    if (!sources.length) throw new CommandRejected('no_sources');
    for (const row of sources) enabledConfig(ctx, orgId, row.connector);
    if (sources.some((s) => !s.secretRef))
      throw new CommandRejected('credentials_missing');
    // A wipe retires earlier snapshots only after its transaction succeeds.
    if (!wipe) {
      for (const prior of previous) await enqueue(tx, ctx, prior.id, 'cleanup');
    }
    const runId = uuidv7(ctx.clock);
    await tx.insert(run).values({
      id: runId,
      orgId,
      profileId: profile.id,
      startedBy: ctx.actor.id,
      orgName: name,
      timeZone,
      startedAt: ctx.now,
      mode,
      autoCommit,
      wipe,
      status: 'queued',
      progress: { phase: 'queued', done: 0 },
      counts: { reviews: {}, entities: {} },
    });
    await tx.emit({ type: 'import.run_started', runId, mode, wipe });
    await enqueue(tx, ctx, runId, 'fetch');
    return { runId };
  },
});
export const commitImportRunCommand = defineCommand({
  type: 'import.commit_run',
  scope: 'org',
  input: ImportRunInput,
  authorize: administerOrg,
  async handler(tx, ctx, { runId }) {
    await requireEvaluation(tx);
    await transition(tx, ctx, await reviewable(tx, ctx, runId), 'committing');
  },
});
export const cancelImportRunCommand = defineCommand({
  type: 'import.cancel_run',
  scope: 'org',
  input: ImportRunInput,
  authorize: administerOrg,
  async handler(tx, ctx, { runId }) {
    const row = await lockedRun(tx, ctx, runId);
    // A second review after a wipe is already past the start of commit.
    if (
      row.wipedAt !== null ||
      !canTransitionImportRun(row.status, 'cancelled')
    )
      throw new CommandRejected('run_not_cancellable');
    await transition(tx, ctx, row, 'cancelled');
  },
});

export const setImportRunStatusCommand = defineCommand({
  type: 'import.set_run_status',
  scope: 'org',
  authorize: refuseImportActor,
  system: ['job.import.fetch', 'job.import.map', 'job.import.commit'],
  input: ImportRunInput.extend({
    to: z.enum(IMPORT_RUN_STATUSES),
    mappingId: z.uuid().optional(),
    errorCode: z.enum(IMPORT_ERROR_CODES).optional(),
    counts: ImportRunCounts.optional(),
  }),
  async handler(tx, ctx, { runId, to, errorCode, counts, mappingId }) {
    const row = await lockedRun(tx, ctx, runId);
    if (row.progress.mappingId !== mappingId) throw new CommandNotFound();
    assertImportTransition(row.status, to);
    const owner =
      row.status === 'mapping'
        ? 'job.import.map'
        : row.status === 'committing'
          ? 'job.import.commit'
          : 'job.import.fetch';
    if (
      ctx.actor.kind !== 'system' ||
      ctx.actor.purpose !== owner ||
      to === 'cancelled' ||
      row.status === 'awaiting_review'
    )
      throw new CommandForbidden();
    await transition(tx, ctx, row, to, errorCode, counts);
    if (
      to === 'awaiting_review' &&
      row.autoCommit &&
      !(await pending(tx, row))
    ) {
      await transition(tx, ctx, { ...row, status: to }, 'committing');
    }
  },
});
export const recordImportProgressCommand = defineCommand({
  type: 'import.record_progress',
  scope: 'org',
  authorize: refuseImportActor,
  system: ['job.import.fetch'],
  allowNoEvent: true,
  input: ImportRunInput.extend({ progress: ImportRunProgress }),
  async handler(tx, ctx, { runId, progress }) {
    const row = await lockedRun(tx, ctx, runId);
    if (row.status !== 'fetching' || progress.phase !== 'fetching')
      throw new CommandMisuseError('invalid_import_transition');
    await tx.update(run).set({ progress }).where(target(row.orgId, runId));
  },
});
export const markImportFetchedCommand = defineCommand({
  type: 'import.mark_fetched',
  scope: 'org',
  authorize: refuseImportActor,
  system: ['job.import.fetch'],
  input: ImportRunInput.extend({
    sourceId: z.uuid().toLowerCase(),
    uploadId: z.uuid().toLowerCase().optional(),
  }),
  async handler(tx, ctx, { runId, sourceId, uploadId }) {
    const row = await lockedRun(tx, ctx, runId);
    if (row.status !== 'fetching')
      throw new CommandMisuseError('invalid_import_transition');
    const updated = await tx
      .update(source)
      .set({ lastFetchedAt: ctx.now })
      .where(
        and(
          eq(source.orgId, row.orgId),
          eq(source.profileId, row.profileId),
          eq(source.id, sourceId),
        ),
      )
      .returning({ id: source.id });
    if (!updated.length) throw new CommandNotFound();
    if (uploadId !== undefined) {
      // Publish only a fully closed source. The locked run owns the snapshot
      // index because an evaluation wipe removes all prior domain events.
      const uploads = ImportRunUploads.parse({
        ...row.uploads,
        [sourceId]: uploadId,
      });
      await tx.update(run).set({ uploads }).where(target(row.orgId, runId));
    }
    await tx.emit({ type: 'import.source_fetched', runId, sourceId, uploadId });
  },
});
