import {
  CommandNotFound,
  recordMappingCommand,
  runCommand,
  withReadTransaction,
  type CommandContext,
} from '@tactus/commands';
import { getOrg, schema, uuidv7, type DbExecutor } from '@tactus/db';
import {
  ExternalKey,
  externalKeyId,
  ImportRunUploads,
  type ImportClusterPreview,
  type ProfilePreset,
} from '@tactus/domain';
import { and, eq, inArray } from 'drizzle-orm';
import type { z } from 'zod';
import { configuredLeaveValue } from '../leave-value.ts';
import type { RecordSchemas } from './connector.ts';
import {
  createDecisionCollector,
  reviewRevision,
  type StoredDecision,
} from './decisions.ts';
import { ImportError } from './import-error.ts';
import { stageWrite } from './plan.ts';
import { orderStages } from './registry.ts';
import {
  checkIdentifier,
  conflict,
  failImport,
  importContext,
} from './runtime.ts';
import { createSnapshotStore, type SnapshotReader } from './snapshot.ts';
import type {
  ExternalRefLookup,
  ExternalRefTarget,
  ImportSourceRow,
  MappingArgs,
  MappingDeps,
  MappingResult,
  StageInput,
  StagedWrite,
} from './stage.ts';

const { importRun, importProfile, importSource, importDecision, externalRef } =
  schema;

interface MappingState extends Pick<
  StageInput,
  'org' | 'importedAt' | 'leaveValue'
> {
  uploads: ReadonlyMap<string, string>;
  preset: ProfilePreset;
  sources: readonly ImportSourceRow[];
  decisions: readonly StoredDecision[];
  refs: ExternalRefLookup;
}

async function readMappingState(
  deps: MappingDeps,
  ctx: CommandContext,
  orgId: string,
  runId: string,
): Promise<MappingState> {
  async function load(db: DbExecutor) {
    const [run] = await db
      .select({
        profileId: importRun.profileId,
        importedAt: importRun.startedAt,
        orgName: importRun.orgName,
        timeZone: importRun.timeZone,
        uploads: importRun.uploads,
        preset: importProfile.preset,
      })
      .from(importRun)
      .innerJoin(
        importProfile,
        and(
          eq(importProfile.orgId, orgId),
          eq(importProfile.orgId, importRun.orgId),
          eq(importProfile.id, importRun.profileId),
        ),
      )
      .where(and(eq(importRun.orgId, orgId), eq(importRun.id, runId)))
      .limit(1);

    if (run === undefined) throw new CommandNotFound();

    const sources = await db
      .select({
        orgId: importSource.orgId,
        id: importSource.id,
        profileId: importSource.profileId,
        connector: importSource.connector,
        label: importSource.label,
        config: importSource.config,
      })
      .from(importSource)
      .where(
        and(
          eq(importSource.orgId, orgId),
          eq(importSource.profileId, run.profileId),
        ),
      )
      .orderBy(importSource.id);

    const decisions = await db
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
          eq(importDecision.profileId, run.profileId),
        ),
      );

    const sourceIds = new Set(sources.map((source) => source.id));
    const targets = new Map<string, ExternalRefTarget>();

    if (sourceIds.size !== 0) {
      const refs = await db
        .select({
          sourceId: externalRef.sourceId,
          type: externalRef.externalType,
          id: externalRef.externalId,
          entityType: externalRef.entityType,
          entityId: externalRef.entityId,
          createdInRunId: externalRef.createdInRunId,
          createdAsAlias: externalRef.createdAsAlias,
          personPrimary: externalRef.personPrimary,
          eventStatus: schema.event.status,
        })
        .from(externalRef)
        .leftJoin(
          schema.event,
          and(
            eq(externalRef.entityType, 'event'),
            eq(schema.event.orgId, externalRef.orgId),
            eq(schema.event.id, externalRef.entityId),
          ),
        )
        .where(
          and(
            eq(externalRef.orgId, orgId),
            inArray(externalRef.sourceId, [...sourceIds]),
          ),
        );

      for (const ref of refs) {
        const key = externalKeyId(ref);

        if (targets.has(key)) {
          throw new ImportError('internal');
        }

        targets.set(
          key,
          Object.freeze({
            entityType: ref.entityType,
            entityId: ref.entityId,
            createdInThisRun: ref.createdInRunId === runId.toLowerCase(),
            createdAsAlias: ref.createdAsAlias,
            personPrimary: ref.personPrimary,
            ...(ref.eventStatus === 'cancelled' && {
              eventCancelled: true as const,
            }),
          }),
        );
      }
    }

    const refs: ExternalRefLookup = {
      get(key) {
        const parsed = ExternalKey.safeParse(key);

        if (!parsed.success) {
          throw new ImportError('unexpected_response');
        }

        if (!sourceIds.has(parsed.data.sourceId.toLowerCase())) {
          return undefined;
        }

        return targets.get(externalKeyId(parsed.data));
      },
    };

    const { name, timeZone } =
      run.orgName !== null && run.timeZone !== null
        ? { name: run.orgName, timeZone: run.timeZone }
        : await getOrg(db);
    const leaveValue =
      run.preset === 'cantori' ||
      sources.some((source) => source.connector === 'choirgenius')
        ? await configuredLeaveValue(db, orgId)
        : null;
    return {
      org: Object.freeze({ name, timeZone }),
      ...(leaveValue && { leaveValue }),
      importedAt: run.importedAt,
      uploads: new Map(Object.entries(ImportRunUploads.parse(run.uploads))),
      preset: run.preset,
      sources: Object.freeze(sources.map((source) => Object.freeze(source))),
      decisions,
      refs: Object.freeze(refs),
    };
  }
  return withReadTransaction(deps.pool, ctx, load, deps.signal);
}

function scopedReader(
  reader: SnapshotReader,
  sources: readonly ImportSourceRow[],
  signal: AbortSignal | undefined,
): SnapshotReader {
  const allowed = new Set(sources.map((source) => source.id));

  return {
    read<R extends RecordSchemas, K extends keyof R & string>(
      sourceId: string,
      schemas: R,
      kind: K,
    ): AsyncIterable<z.output<R[K]>> {
      if (!allowed.has(sourceId)) {
        throw new ImportError('unexpected_response');
      }

      async function* records() {
        signal?.throwIfAborted();
        for await (const record of reader.read(sourceId, schemas, kind)) {
          // Storage can stall before delivery, and the stage can pause
          // between records. Throw inside the loop to close the iterator.
          signal?.throwIfAborted();
          yield record;
          signal?.throwIfAborted();
        }
        signal?.throwIfAborted();
      }

      return records();
    },
  };
}

function priorReader(
  completed: ReadonlyMap<string, unknown>,
): StageInput['prior'] {
  // The one-argument form is the trusted stage-to-stage type contract.
  // Callers consuming dynamically shaped data can supply a schema.
  function prior<T>(stage: string, schema?: z.ZodType<T>): T;
  function prior(stage: string, schema?: z.ZodType): unknown {
    if (!completed.has(stage)) {
      throw new ImportError('internal');
    }

    const data = completed.get(stage);

    if (schema === undefined) return data;

    const parsed = schema.safeParse(data);

    if (!parsed.success) {
      throw new ImportError('unexpected_response');
    }

    return parsed.data;
  }

  return prior;
}

export async function runMapping(
  deps: MappingDeps,
  args: MappingArgs,
): Promise<MappingResult> {
  try {
    const { orgId, runId, entityTypes } = args;

    checkIdentifier(orgId);
    checkIdentifier(runId);

    const purpose =
      args.purpose === undefined ? 'job.import.map' : args.purpose;

    if (!['job.import.map', 'job.import.commit'].includes(purpose)) {
      throw new ImportError('internal');
    }

    const stages = orderStages(args.stages);

    const ctx = importContext(
      deps,
      orgId,
      args.requestId === undefined ? uuidv7(deps.clock) : args.requestId,
      purpose,
    );

    const state = await readMappingState(deps, ctx, orgId, runId);

    const snapshot = scopedReader(
      createSnapshotStore(deps.store, orgId, runId, state.uploads).reader,
      state.sources,
      deps.signal,
    );

    const decisions = createDecisionCollector(state.decisions);
    const completed = new Map<string, unknown>();
    const writes: StagedWrite[] = [];
    const reviewClusters: ImportClusterPreview[] = [];
    const planned = new Map<string, number>();
    const dropped = new Map<string, number>();

    for (const stage of stages) {
      deps.signal?.throwIfAborted();
      const decide = decisions.forStage(stage);
      const prior = priorReader(completed);
      let active = true;

      const input: StageInput = {
        orgId,
        org: state.org,
        ...(state.leaveValue && { leaveValue: state.leaveValue }),
        importedAt: state.importedAt,
        preset: state.preset,
        sources: state.sources,
        snapshot,
        refs: state.refs,
        prior,

        savedDecision(kind, key, subject) {
          if (!active || !stage.kinds.includes(kind))
            throw new ImportError('internal');
          return decisions.savedDecision(kind, key, subject);
        },

        wouldReopen(kind, key) {
          if (!active || !stage.kinds.includes(kind))
            throw new ImportError('internal');
          return decisions.wouldReopen(kind, key);
        },

        decide(kind, options) {
          if (!active) throw new ImportError('internal');

          return decide(kind, options);
        },
      };

      try {
        const result = await stage.run(input);
        deps.signal?.throwIfAborted();

        if (!Array.isArray(result.writes)) {
          throw new ImportError('unexpected_response');
        }

        for (const write of result.writes) {
          const staged = stageWrite(stage.name, write);
          writes.push(staged);
          if (entityTypes) {
            const type = entityTypes.get(staged.op);
            if (type === undefined) conflict();
            planned.set(type, (planned.get(type) ?? 0) + 1);
          }
        }
        for (const cluster of result.reviewClusters ?? []) {
          reviewClusters.push(cluster);
        }

        for (const [kind, count] of Object.entries(result.dropped ?? {})) {
          dropped.set(kind, (dropped.get(kind) ?? 0) + count);
        }
        completed.set(stage.name, result.data);
      } finally {
        active = false;
      }
    }

    // The command replaces every review item and its counts atomically.
    const items = decisions.items();
    const revision = reviewRevision(items, state.decisions);
    const counts = await runCommand(
      deps.pool,
      ctx,
      recordMappingCommand,
      {
        runId,
        mappingId: args.mappingId,
        org: state.org,
        items,
        reviewClusters,
        ...(entityTypes && { planned: Object.fromEntries(planned) }),
        ...(dropped.size && { dropped: Object.fromEntries(dropped) }),
      },
      { signal: deps.signal },
    );

    return { orgId, runId, writes, counts, reviewRevision: revision };
  } catch (error) {
    failImport(error);
  }
}
