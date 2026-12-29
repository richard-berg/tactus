import { schema, uuidv7 } from '@tactus/db';
import type {
  ExternalKey,
  ImportEntityCounts,
  ImportRunCounts,
} from '@tactus/domain';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { HandlerContext } from '../context.ts';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandNotFound } from '../errors.ts';
import { requireEvaluation } from '../people/lifecycle.ts';
import { lockImportRun, refuseImportActor } from './shared.ts';
import { checkMapping, MappingGuard } from './mapping-guard.ts';
import { CompiledImportWrite, commitConflict } from './writer.ts';

const { externalRef, importReviewItem, importSource } = schema;

export const CommitBatchInput = z.strictObject({
  runId: z.uuid(),
  guard: z.instanceof(MappingGuard).optional(),
  writes: z.array(CompiledImportWrite).min(1),
});

export type CommitBatchInput = z.infer<typeof CommitBatchInput>;

export type CommitBatchResult = ImportRunCounts['entities'];

interface RefTarget {
  entityType: string;
  entityId: string;
}

function emptyEntityCounts(): ImportEntityCounts {
  return {
    created: 0,
    updated: 0,
    unchanged: 0,
  };
}

async function findRef(
  tx: CommandTx,
  orgId: string,
  key: ExternalKey,
): Promise<RefTarget | undefined> {
  const [row] = await tx
    .select({
      entityType: externalRef.entityType,
      entityId: externalRef.entityId,
    })
    .from(externalRef)
    .where(
      and(
        eq(externalRef.orgId, orgId),
        eq(externalRef.sourceId, key.sourceId),
        eq(externalRef.externalType, key.type),
        eq(externalRef.externalId, key.id),
      ),
    )
    .for('share');

  return row;
}

async function resolveRefs(
  tx: CommandTx,
  orgId: string,
  refs: CompiledImportWrite['refs'],
): Promise<Record<string, string>> {
  const resolved = new Map<string, string>();

  for (const [name, key] of refs) {
    if (resolved.has(name)) commitConflict();

    const target = await findRef(tx, orgId, key);
    if (target === undefined) commitConflict();

    resolved.set(name, target.entityId);
  }

  return Object.fromEntries(resolved);
}

function sameKey(left: ExternalKey, right: ExternalKey): boolean {
  return (
    left.sourceId.toLowerCase() === right.sourceId.toLowerCase() &&
    left.type === right.type &&
    left.id === right.id
  );
}

function writeKeys(write: CompiledImportWrite): ExternalKey[] {
  if (write.writer.natural) {
    if (write.key !== null || write.aliases.length !== 0) {
      commitConflict();
    }

    return [];
  }

  if (write.key === null) commitConflict();

  const keys = [write.key];

  for (const alias of write.aliases) {
    if (!keys.some((key) => sameKey(key, alias))) {
      keys.push(alias);
    }
  }

  return keys;
}

async function resolveIdentity(
  tx: CommandTx,
  orgId: string,
  sources: ReadonlySet<string>,
  entityType: string,
  keys: readonly ExternalKey[],
): Promise<{
  existingId: string | undefined;
  missing: ExternalKey[];
}> {
  let existingId: string | undefined;
  const missing: ExternalKey[] = [];

  for (const key of keys) {
    if (!sources.has(key.sourceId.toLowerCase())) {
      throw new CommandNotFound();
    }

    const target = await findRef(tx, orgId, key);

    if (target === undefined) {
      missing.push(key);
      continue;
    }

    if (target.entityType !== entityType) commitConflict();

    if (existingId !== undefined && existingId !== target.entityId) {
      commitConflict();
    }

    existingId = target.entityId;
  }

  return { existingId, missing };
}

async function insertRef(
  tx: CommandTx,
  ctx: HandlerContext,
  orgId: string,
  runId: string,
  key: ExternalKey,
  target: RefTarget & { createdAsAlias: boolean },
): Promise<void> {
  const inserted = await tx
    .insert(externalRef)
    .values({
      orgId,
      id: uuidv7(ctx.clock),
      sourceId: key.sourceId,
      createdInRunId: runId,
      createdAsAlias: target.createdAsAlias,
      externalType: key.type,
      externalId: key.id,
      entityType: target.entityType,
      entityId: target.entityId,
    })
    .onConflictDoNothing({
      target: [
        externalRef.orgId,
        externalRef.sourceId,
        externalRef.externalType,
        externalRef.externalId,
      ],
    })
    .returning({ id: externalRef.id });

  if (inserted.length !== 0) return;

  // Another transaction may have claimed a previously missing key.
  // Accept only an identical binding. Otherwise roll back the writer.
  const current = await findRef(tx, orgId, key);

  if (
    current === undefined ||
    current.entityType !== target.entityType ||
    current.entityId !== target.entityId
  ) {
    commitConflict();
  }
}

export async function commitBatch(
  tx: CommandTx,
  ctx: HandlerContext,
  input: CommitBatchInput,
): Promise<CommitBatchResult> {
  await requireEvaluation(tx);

  const { runId, writes } = input;
  const { orgId, profileId } = await lockImportRun(tx, ctx, runId);

  const [pending] = await tx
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

  if (pending !== undefined) commitConflict();
  if (input.guard !== undefined)
    await checkMapping(tx, orgId, profileId, runId, input.guard);

  const sourceRows = await tx
    .select({ id: importSource.id })
    .from(importSource)
    .where(
      and(eq(importSource.orgId, orgId), eq(importSource.profileId, profileId)),
    )
    .for('key share');

  const sources = new Set(sourceRows.map((row) => row.id));
  const entities = new Map<string, ImportEntityCounts>();
  const total = emptyEntityCounts();

  const first = writes[0];
  if (first === undefined) commitConflict();

  let stage = first.stage;

  // Sequential execution makes earlier writes visible to later refs
  // within this transaction, including across stage boundaries.
  for (const write of writes) {
    if (write.stage !== first.stage) stage = 'mixed';

    const refs = await resolveRefs(tx, orgId, write.refs);
    const keys = writeKeys(write);
    const entityType = write.writer.entityType;

    const { existingId, missing } = await resolveIdentity(
      tx,
      orgId,
      sources,
      entityType,
      keys,
    );

    const result = await write.writer.invoke(tx, ctx, existingId, refs);

    const entityId = result.id.toLowerCase();

    if (existingId !== undefined && existingId !== entityId) {
      commitConflict();
    }

    for (const key of missing) {
      await insertRef(tx, ctx, orgId, runId, key, {
        createdAsAlias: write.key !== null && !sameKey(key, write.key),
        entityType,
        entityId,
      });
    }

    const counts = entities.get(entityType) ?? emptyEntityCounts();

    counts[result.outcome] += 1;
    total[result.outcome] += 1;
    entities.set(entityType, counts);
  }

  await tx.emit({
    type: 'import.batch_committed',
    runId,
    stage,
    ...total,
  });

  return Object.fromEntries(entities);
}

export const commitBatchCommand = defineCommand({
  type: 'import.commit_batch',
  scope: 'org',
  system: ['import.commit'],
  input: CommitBatchInput,
  allowNoEvent: false,
  authorize: refuseImportActor,
  handler: commitBatch,
});
