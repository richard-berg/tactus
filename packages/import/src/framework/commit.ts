import {
  CommandNotFound,
  MappingGuard,
  commitBatchCommand,
  compileImportWriters,
  runCommand,
  withReadTransaction,
  type CommandContext,
  type CommitBatchResult,
  type CompiledImportWrite,
} from '@tactus/commands';
import { schema, type DbExecutor } from '@tactus/db';
import { ImportRunCounts, type ImportEntityCounts } from '@tactus/domain';
import { and, eq } from 'drizzle-orm';
import { canonicalJson } from './canonical.ts';
import { reviewRevision } from './decisions.ts';
import { checkPlan } from './plan.ts';
import { orderStages, validateWriters } from './registry.ts';
import {
  checkIdentifier,
  conflict,
  failImport,
  importContext,
} from './runtime.ts';
import type { CommitDeps, CommitPlanArgs, MappingResult } from './stage.ts';

const { importRun, importReviewItem } = schema;

const DEFAULT_BATCH_SIZE = 500;
const MAX_BATCH_SIZE = 500;

function checkedBatchSize(value: number | undefined): number {
  if (value === undefined) return DEFAULT_BATCH_SIZE;

  if (!Number.isSafeInteger(value) || value < 1) conflict();

  return Math.min(value, MAX_BATCH_SIZE);
}

async function checkStoredReview(
  deps: CommitDeps,
  ctx: CommandContext,
  plan: MappingResult,
): Promise<ImportRunCounts> {
  const { orgId, runId } = plan;

  async function check(db: DbExecutor) {
    const [run] = await db
      .select({ counts: importRun.counts, profileId: importRun.profileId })
      .from(importRun)
      .where(and(eq(importRun.orgId, orgId), eq(importRun.id, runId)))
      .limit(1);

    if (run === undefined) throw new CommandNotFound();

    const [pending] = await db
      .select({ id: importReviewItem.id })
      .from(importReviewItem)
      .where(
        and(
          eq(importReviewItem.orgId, orgId),
          eq(importReviewItem.runId, runId),
          eq(importReviewItem.status, 'pending'),
        ),
      )
      .limit(1);

    if (pending !== undefined) conflict();

    const counts = ImportRunCounts.safeParse(run.counts);

    if (!counts.success) conflict();

    if (
      canonicalJson(counts.data.reviews) !== canonicalJson(plan.counts.reviews)
    ) {
      conflict();
    }

    // A no-op still needs a current decision set. A nonempty plan gets
    // the same validation under locks inside every commit command.
    if (plan.writes.length === 0) {
      const d = schema.importDecision;
      const r = importReviewItem;
      const decisions = await db
        .select({
          kind: d.kind,
          subjectKey: d.subjectKey,
          fingerprint: d.fingerprint,
          value: d.value,
        })
        .from(d)
        .where(and(eq(d.orgId, orgId), eq(d.profileId, run.profileId)));
      const items = await db
        .select({
          kind: r.kind,
          subjectKey: r.subjectKey,
          fingerprint: r.fingerprint,
          blocking: r.blocking,
          status: r.status,
          proposal: r.proposal,
          defaultValue: r.defaultValue,
          sortKey: r.sortKey,
        })
        .from(r)
        .where(and(eq(r.orgId, orgId), eq(r.runId, runId)));
      if (reviewRevision(items, decisions) !== plan.reviewRevision) conflict();
    }
    return counts.data;
  }
  return withReadTransaction(deps.pool, ctx, check, deps.signal);
}

function accumulate(
  totals: Map<string, ImportEntityCounts>,
  batch: CommitBatchResult,
): void {
  for (const [entityType, counts] of Object.entries(batch)) {
    const current = totals.get(entityType) ?? {
      created: 0,
      updated: 0,
      unchanged: 0,
    };

    totals.set(entityType, {
      created: current.created + counts.created,
      updated: current.updated + counts.updated,
      unchanged: current.unchanged + counts.unchanged,
    });
  }
}

export async function commitPlan(
  deps: CommitDeps,
  args: CommitPlanArgs,
): Promise<ImportRunCounts> {
  try {
    const { orgId, runId, requestId } = args;

    checkIdentifier(orgId);
    checkIdentifier(runId);
    checkIdentifier(requestId);

    const ctx = importContext(deps, orgId, requestId, 'import.commit');

    const batchSize = checkedBatchSize(args.batchSize);
    const stages = orderStages(args.stages);
    const plan = checkPlan(args.plan, orgId, runId, stages);

    validateWriters(args.writers);

    const compile = compileImportWriters(args.writers);
    const registered = new Map(
      args.writers.map((writer) => [writer.op, writer]),
    );

    // Validate the complete operation list before committing the first
    // batch. Reference resolution remains transactional in commit_batch.
    for (const write of plan.writes) {
      const writer = registered.get(write.op);

      if (writer === undefined) conflict();

      if (writer.natural === true) {
        if (write.key !== null || (write.aliases?.length ?? 0) !== 0) {
          conflict();
        }
      } else if (write.key === null) {
        conflict();
      }
    }

    // This also covers empty plans. Each nonempty batch independently
    // locks the run and rechecks pending items and evaluation status.
    const stored = await checkStoredReview(deps, ctx, plan);
    const guard = new MappingGuard(
      (items, decisions) =>
        reviewRevision(items, decisions) === plan.reviewRevision,
    );
    const totals = new Map<string, ImportEntityCounts>();

    for (let offset = 0; offset < plan.writes.length; offset += batchSize) {
      const writes: CompiledImportWrite[] = [];
      const end = Math.min(offset + batchSize, plan.writes.length);

      for (let index = offset; index < end; index += 1) {
        const write = plan.writes[index];

        if (write === undefined) conflict();

        // Executable writer capabilities come exclusively from the
        // invocation's trusted registry.
        writes.push(compile(write.stage, write));
      }

      const result = await runCommand(
        deps.pool,
        ctx,
        commitBatchCommand,
        {
          runId,
          guard,
          writes,
        },
        { signal: deps.signal },
      );

      accumulate(totals, result);
    }

    const counts = ImportRunCounts.safeParse({
      entities: Object.fromEntries(totals),
      reviews: stored.reviews,
      ...(stored.dropped && { dropped: stored.dropped }),
    });

    if (!counts.success) conflict();

    return counts.data;
  } catch (error) {
    failImport(error);
  }
}
