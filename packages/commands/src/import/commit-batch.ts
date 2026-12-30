import { schema, uuidv7 } from '@tactus/db';
import {
  externalKeyId,
  type ExternalKey,
  type ImportEntityCounts,
  type ImportRunCounts,
} from '@tactus/domain';
import { and, eq, sql } from 'drizzle-orm';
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
  personPrimary: boolean;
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
      personPrimary: externalRef.personPrimary,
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

async function lockRefs(
  tx: CommandTx,
  orgId: string,
  refs: CompiledImportWrite['refs'],
  locked: Map<string, string>,
): Promise<void> {
  // Lock new references in input order, including repeated keys.
  const { rows } = await tx.execute<{ id: string }>(sql`
    select r.entity_id as id
    from unnest(
      ${sql.param(refs.map(([, key]) => key.sourceId))}::uuid[],
      ${sql.param(refs.map(([, key]) => key.type))}::text[],
      ${sql.param(refs.map(([, key]) => key.id))}::text[]
    ) with ordinality as k(source_id, external_type, external_id, pos)
    join ${externalRef} r on r.source_id=k.source_id
      and r.external_type=k.external_type and r.external_id=k.external_id
    where r.org_id=${orgId}
    order by k.pos for share of r
  `);
  if (rows.length !== refs.length) commitConflict();
  for (const [index, [, key]] of refs.entries()) {
    const target = rows[index];
    if (!target) commitConflict();
    locked.set(externalKeyId(key), target.id);
  }
}

async function resolveRefs(
  tx: CommandTx,
  orgId: string,
  refs: CompiledImportWrite['refs'],
  locked = new Map<string, string>(),
): Promise<Record<string, string>> {
  if (!refs.length) return {};
  const pending = refs.filter(([, key]) => !locked.has(externalKeyId(key)));
  if (pending.length) await lockRefs(tx, orgId, pending, locked);

  const resolved = new Map<string, string>();
  for (const [name, key] of refs) {
    const id = locked.get(externalKeyId(key));
    if (id === undefined || resolved.has(name)) commitConflict();
    resolved.set(name, id);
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
  personPrimary: boolean;
  missing: ExternalKey[];
}> {
  let existingId: string | undefined;
  let personPrimary = false;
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
    if (key === keys[0]) personPrimary = target.personPrimary;
  }

  return { existingId, personPrimary, missing };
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
      personPrimary: target.personPrimary,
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

/** Preserve the key that the administrator reviewed, even if the old
 * primary was absent in this snapshot. Only the preference changes. */
async function preferPersonKey(
  tx: CommandTx,
  orgId: string,
  entityId: string,
  key: ExternalKey,
) {
  const person = and(
    eq(externalRef.orgId, orgId),
    eq(externalRef.entityType, 'org_person'),
    eq(externalRef.entityId, entityId),
  );
  await tx
    .update(externalRef)
    .set({ personPrimary: false })
    .where(and(person, eq(externalRef.personPrimary, true)));
  const selected = await tx
    .update(externalRef)
    .set({ personPrimary: true })
    .where(
      and(
        person,
        eq(externalRef.sourceId, key.sourceId),
        eq(externalRef.externalType, key.type),
        eq(externalRef.externalId, key.id),
      ),
    )
    .returning({ id: externalRef.id });
  if (selected.length !== 1) commitConflict();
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
  let lockedRefs: Map<string, string> | undefined;

  // Sequential execution makes earlier writes visible to later refs
  // within this transaction, including across stage boundaries.
  for (const write of writes) {
    if (write.stage !== first.stage) stage = 'mixed';

    // FOR SHARE protects against other transactions. Our own writers can
    // change bindings, so reuse IDs only across consecutive opt-in writes.
    if (write.writer.preservesExternalRefs) lockedRefs ??= new Map();
    else lockedRefs = undefined;
    const refs = await resolveRefs(tx, orgId, write.refs, lockedRefs);
    const keys = writeKeys(write);
    const entityType = write.writer.entityType;

    const { existingId, personPrimary, missing } = await resolveIdentity(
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
      const createdAsAlias = write.key !== null && !sameKey(key, write.key);
      await insertRef(tx, ctx, orgId, runId, key, {
        createdAsAlias,
        personPrimary:
          entityType === 'org_person' &&
          existingId === undefined &&
          !createdAsAlias,
        entityType,
        entityId,
      });
    }

    if (
      entityType === 'org_person' &&
      existingId !== undefined &&
      !personPrimary &&
      write.key
    )
      await preferPersonKey(tx, orgId, entityId, write.key);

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
