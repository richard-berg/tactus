import type { PlannedWrite } from '@tactus/commands';
import { ExternalKey, ImportRunCounts } from '@tactus/domain';
import { z } from 'zod';
import { ImportError } from './import-error.ts';
import { conflict } from './runtime.ts';
import type { MapStage, MappingResult, StagedWrite } from './stage.ts';

const writeFields = {
  op: z.string().min(1),
  key: ExternalKey.nullable(),
  aliases: z.array(ExternalKey).optional(),
  input: z.unknown(),
  refs: z.record(z.string(), ExternalKey).optional(),
};

const Write = z.strictObject(writeFields);

const Staged = z.strictObject({
  ...writeFields,
  stage: z.string().min(1),
});

const Plan = z.strictObject({
  orgId: z.uuid(),
  runId: z.uuid(),
  counts: ImportRunCounts,
  reviewRevision: z.string().regex(/^[0-9a-f]{64}$/),
  writes: z.array(Staged),
});

function checkOwnProperties(value: unknown): void {
  if (value === null || typeof value !== 'object') conflict();

  const prototype: unknown = Object.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null) conflict();

  for (const key of Reflect.ownKeys(value)) {
    if (
      typeof key !== 'string' ||
      key === '__proto__' ||
      key === 'constructor' ||
      key === 'prototype'
    ) {
      conflict();
    }

    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (
      descriptor === undefined ||
      !descriptor.enumerable ||
      !Object.hasOwn(descriptor, 'value')
    ) {
      conflict();
    }
  }
}

function checkWriteShape(write: PlannedWrite): void {
  checkOwnProperties(write);

  if (
    !Object.hasOwn(write, 'input') ||
    !Object.hasOwn(write, 'op') ||
    !Object.hasOwn(write, 'key') ||
    write.input === undefined
  ) {
    conflict();
  }

  if (write.refs !== undefined) {
    checkOwnProperties(write.refs);

    for (const name of Object.keys(write.refs)) {
      if (name.length === 0 || name.includes('\0')) conflict();
    }
  }
}

function normalizeWrite(
  stage: string,
  write: z.infer<typeof Write>,
): StagedWrite {
  return {
    stage,
    op: write.op,
    key: write.key,
    input: write.input,
    ...(write.aliases === undefined ? {} : { aliases: write.aliases }),
    ...(write.refs === undefined ? {} : { refs: write.refs }),
  };
}

export function stageWrite(stage: string, write: PlannedWrite): StagedWrite {
  try {
    checkWriteShape(write);

    const parsed = Write.safeParse(write);

    if (!parsed.success) {
      throw new ImportError('unexpected_response');
    }

    return normalizeWrite(stage, parsed.data);
  } catch {
    throw new ImportError('unexpected_response');
  }
}

function isArrayValue(value: unknown): boolean {
  return Array.isArray(value);
}

export function checkPlan(
  plan: MappingResult,
  orgId: string,
  runId: string,
  stages: readonly MapStage[],
): MappingResult {
  try {
    checkOwnProperties(plan);

    if (
      plan.orgId !== orgId ||
      plan.runId !== runId ||
      !isArrayValue(plan.writes)
    ) {
      conflict();
    }

    for (const write of plan.writes) {
      checkWriteShape(write);

      if (!Object.hasOwn(write, 'stage')) conflict();
    }

    const parsed = Plan.safeParse(plan);

    if (!parsed.success) conflict();

    if (
      Object.values(parsed.data.counts.reviews).some(
        (counts) => counts.pending !== 0,
      )
    ) {
      conflict();
    }

    const positions = new Map<string, number>();

    for (const [index, stage] of stages.entries()) {
      positions.set(stage.name, index);
    }

    const writes: StagedWrite[] = [];
    let previous = -1;

    for (const write of parsed.data.writes) {
      const position = positions.get(write.stage);

      if (position === undefined || position < previous) conflict();

      previous = position;
      writes.push(normalizeWrite(write.stage, write));
    }

    return {
      orgId,
      runId,
      counts: parsed.data.counts,
      reviewRevision: parsed.data.reviewRevision,
      writes,
    };
  } catch {
    throw new ImportError('commit_conflict');
  }
}
