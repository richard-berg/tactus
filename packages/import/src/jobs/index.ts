import { timeContext } from '@tactus/clock';
import {
  CommandNotFound,
  CommandRejected,
  defineTaskHandler,
  markImportFetchedCommand,
  recordImportProgressCommand,
  recordImportSourceCheckCommand,
  runCommand,
  setImportRunStatusCommand,
  wipeForRunCommand,
  withReadTransaction,
  type CommandDefinition,
  type JobContext,
  type TaskHandler,
} from '@tactus/commands';
import { systemActor } from '@tactus/commands/system';
import { schema, truncateInstant, uuidv7, type DbExecutor } from '@tactus/db';
import {
  ImportRunUploads,
  type ConnectionStatus,
  type ImportRunCounts,
  type ImportRunStatus,
} from '@tactus/domain';
import type { ObjectStore } from '@tactus/object-store';
import { and, eq, ne } from 'drizzle-orm';
import { choirGeniusConnector } from '../connectors/choirgenius/index.ts';
import {
  commitPlan,
  createSnapshotStore,
  ImportError,
  runMapping,
  validateWriters,
  type EntityWriter,
  type ImportDeps,
} from '../framework/index.ts';
import {
  contextFor,
  Deadline,
  guardedClient,
  type ConnectorDeps,
  type Source,
} from './connector.ts';
import { failure } from './errors.ts';
import {
  createImportRegistry,
  type RegisteredConnector,
  type ImportRegistration,
} from './tasks.ts';

export interface ImportWorkerOptions extends ImportRegistration, ConnectorDeps {
  pool: ImportDeps['pool'];
  objects: ObjectStore;
  writers: readonly EntityWriter<unknown>[];
}

const { importRun: run, importSource: source } = schema;
// Persist a failure even when its original transaction timed out. A blocked
// recovery must still return control to the queue.
const failureTimeoutMs = 10_000;
type Run = typeof run.$inferSelect;

async function retryRecovery<T>(budget: Deadline, recover: () => Promise<T>) {
  let delayMs = 100;
  for (;;) {
    try {
      return await recover();
    } catch {
      // The same deadline bounds every checkout, write and wait.
      await budget.sleep(delayMs);
      delayMs = Math.min(delayMs * 2, 1_000);
    }
  }
}

export function createImportWorker(deps: ImportWorkerOptions): TaskHandler[] {
  const { clock, pool, objects, stages, writers, logger } = deps;
  const imports = createImportRegistry(deps);
  validateWriters(writers);
  const entityTypes = new Map(
    writers.map(({ op, entityType }) => [op, entityType]),
  );
  const connectors: readonly RegisteredConnector[] = deps.connectors ?? [
    choirGeniusConnector,
  ];

  function connectorFor(row: Source) {
    const connector = connectors.find((c) => c.kind === row.connector);
    if (!connector || !imports.connectorEnabled(row.orgId, row.connector))
      throw new ImportError('connector_disabled');
    return connector;
  }

  function scoped(job: JobContext, deadline: Deadline) {
    const { orgId, requestId } = job;
    if (!orgId) throw new CommandNotFound();
    const ctx = {
      ...timeContext(clock, null),
      orgId: orgId.toLowerCase(),
      requestId: requestId.toLowerCase(),
      actor: systemActor('job.' + job.task),
      source: 'system' as const,
      imports,
    };
    return {
      orgId: ctx.orgId,
      requestId: ctx.requestId,
      read<T>(query: (db: DbExecutor) => Promise<T>) {
        return deadline.wait(
          withReadTransaction(pool, ctx, query, deadline.signal),
        );
      },
      run<I, O>(
        command: CommandDefinition<string, I, O>,
        input: I,
        source: 'system' | 'import' = 'system',
      ) {
        return deadline.wait(
          runCommand(pool, { ...ctx, source }, command, input, {
            signal: deadline.signal,
          }),
        );
      },
    };
  }
  type JobDb = ReturnType<typeof scoped>;

  async function prepareReplay(db: JobDb, row: Run, deadline: Deadline) {
    const { orgId, id: runId } = row;
    if (row.wipedAt === null)
      await db.run(wipeForRunCommand, { runId }, 'import');

    // A lost acknowledgement or storage error may interrupt cleanup after
    // the database commit. Removing the other runs' prefixes is idempotent.
    const previous = await db.read((tx) =>
      tx
        .select({ id: run.id })
        .from(run)
        .where(and(eq(run.orgId, orgId), ne(run.id, runId))),
    );
    for (const { id } of previous) {
      deadline.signal.throwIfAborted();
      await deadline.wait(createSnapshotStore(objects, orgId, id).deleteAll());
    }
  }

  async function onFailure(
    job: JobContext,
    record: (db: JobDb, budget: Deadline) => Promise<void>,
  ) {
    const recovery = new Deadline(clock, failureTimeoutMs);
    try {
      await record(scoped(job, recovery), recovery);
    } finally {
      recovery.close();
    }
  }

  const checkSource = defineTaskHandler(
    imports.tasks.check,
    async ({ sourceId }, job) => {
      const deadline = new Deadline(clock);
      try {
        const db = scoped(job, deadline);
        const [row] = await db.read((tx) =>
          tx
            .select()
            .from(source)
            .where(and(eq(source.orgId, db.orgId), eq(source.id, sourceId))),
        );
        if (!row) return;
        let status: Exclude<ConnectionStatus, 'untested'> = 'ok';
        try {
          const connector = connectorFor(row);
          const context = await contextFor(
            deps,
            job,
            deadline,
            row,
            connector,
            guardedClient(deps, [connector]),
            () => Promise.resolve(),
            () => {},
          );
          await deadline.wait(connector.check(context));
        } catch (error) {
          const { code } = failure(error);
          status =
            code === 'auth_failed' || code === 'unreachable' ? code : 'error';
          logger.warn(
            {
              task: job.task,
              sourceId,
              connector: row.connector,
              code,
              attempt: job.attempt,
            },
            'import source check failed',
          );
        }
        // A database error cannot change the connector's result. Retry only
        // persistence and check for an already committed result under lock.
        const checkedSince = truncateInstant(clock.now()).toString();
        const record = async (target: JobDb, retrySince?: string) => {
          try {
            await target.run(recordImportSourceCheckCommand, {
              sourceId,
              status,
              expected: { config: row.config, secretRef: row.secretRef },
              retrySince,
            });
          } catch (error) {
            // Already saved, deleted or reconfigured while the check ran.
            if (!(error instanceof CommandNotFound)) throw error;
          }
        };
        try {
          await record(db);
        } catch {
          await onFailure(job, (target, budget) =>
            retryRecovery(budget, () => record(target, checkedSince)),
          );
        }
      } finally {
        deadline.close();
      }
    },
  );

  async function fetchSources(
    job: JobContext,
    db: JobDb,
    row: Run,
    deadline: Deadline,
    checkpoint: () => Promise<void>,
  ) {
    const { orgId, id: runId, profileId } = row;
    const completed = ImportRunUploads.parse(row.uploads);
    const sources = await db.read((tx) =>
      tx
        .select()
        .from(source)
        .where(and(eq(source.orgId, orgId), eq(source.profileId, profileId)))
        .orderBy(source.connector),
    );
    let last = -Infinity;
    const plan = sources.map((current) => ({
      current,
      connector: connectorFor(current),
    }));
    if (!plan.length) throw new ImportError('internal');
    const client = guardedClient(
      deps,
      plan.map((s) => s.connector),
    );
    for (const { current, connector } of plan) {
      await checkpoint();
      const sourceId = current.id;
      if (Object.hasOwn(completed, sourceId)) continue;
      let reports = Promise.resolve();
      const context = await contextFor(
        deps,
        job,
        deadline,
        current,
        connector,
        client,
        checkpoint,
        ({ done, total }) => {
          const now = deadline.clock.now().epochMilliseconds;
          if (now - last < 1000 || deadline.signal.aborted) return;
          last = now;
          const progress = {
            phase: 'fetching' as const,
            sourceId,
            done,
            ...(total === undefined ? {} : { total }),
          };
          reports = reports
            .then(() =>
              db.run(recordImportProgressCommand, { runId, progress }),
            )
            .catch(() => {
              deadline.controller.abort(new ImportError('internal'));
            });
        },
        async () => {
          const [binding] = await db.read((tx) =>
            tx
              .select({ secretRef: source.secretRef })
              .from(source)
              .where(
                and(
                  eq(source.orgId, orgId),
                  eq(source.profileId, profileId),
                  eq(source.id, sourceId),
                ),
              ),
          );
          return binding?.secretRef ?? null;
        },
      );
      const uploadId = uuidv7(clock);
      const snapshot = createSnapshotStore(
        objects,
        orgId,
        runId,
        new Map([[sourceId, uploadId]]),
      );
      const writer = snapshot.writer(sourceId, connector.records);
      try {
        await deadline.wait(connector.fetch(context, writer));
        await deadline.wait(reports);
        await checkpoint();
        await deadline.wait(writer.close());
        await db.run(markImportFetchedCommand, { runId, sourceId, uploadId });
      } catch (error) {
        await writer.abort();
        // Observe outstanding work without holding the tenant queue open
        // after cancellation. Late uploads can only touch this attempt.
        await deadline.wait(Promise.allSettled([reports, writer.close()]));
        throw error;
      }
    }
  }

  function lifecycle(task: 'fetch' | 'map' | 'commit' | 'cleanup') {
    return defineTaskHandler(imports.tasks[task], async (input, job) => {
      const deadline = new Deadline(clock);
      const runId = input.runId.toLowerCase();
      const mappingId =
        'mappingId' in input && typeof input.mappingId === 'string'
          ? input.mappingId.toLowerCase()
          : undefined;
      const load = async (db: JobDb) => {
        const [row] = await db.read((tx) =>
          tx
            .select()
            .from(run)
            .where(and(eq(run.orgId, db.orgId), eq(run.id, runId))),
        );
        // An acknowledgement can be lost after reaching review. A subsequent
        // admin decision then resumes mapping under a different job.
        if (task === 'map' && row?.progress.mappingId !== mappingId) return;
        return row;
      };
      const expected =
        task === 'fetch'
          ? 'fetching'
          : task === 'map'
            ? 'mapping'
            : 'committing';
      let poll: ReturnType<typeof setInterval> | undefined;
      try {
        const db = scoped(job, deadline);
        const { orgId, requestId } = db;
        const status = (to: ImportRunStatus, counts?: ImportRunCounts) =>
          db.run(setImportRunStatusCommand, { runId, to, counts, mappingId });
        const row = await load(db);
        if (!row) return;
        if (task === 'cleanup') {
          if (
            row.status === 'committed' ||
            row.status === 'cancelled' ||
            row.status === 'failed'
          )
            await deadline.wait(
              createSnapshotStore(objects, orgId, runId).deleteAll(),
            );
          return;
        }
        if (task === 'fetch' && row.status === 'queued')
          await status('fetching');
        else if (row.status !== expected) return;

        async function checkpoint() {
          if ((await load(db))?.status !== expected)
            deadline.controller.abort(new ImportError('cancelled'));
          deadline.signal.throwIfAborted();
        }
        let checking = false;
        poll = setInterval(() => {
          if (checking) return;
          checking = true;
          void checkpoint()
            .catch(() => {
              deadline.controller.abort(new ImportError('internal'));
            })
            .finally(() => {
              checking = false;
            });
        }, 1000);
        if (task === 'fetch') {
          await fetchSources(job, db, row, deadline, checkpoint);
          await checkpoint();
          await status('mapping');
          return;
        }
        if (task === 'commit' && row.wipe)
          await prepareReplay(db, row, deadline);
        const engine = {
          pool,
          clock,
          timeTravel: null,
          store: objects,
          signal: deadline.signal,
        };
        const args = { orgId, runId, requestId, stages };
        const plan = await deadline.wait(
          runMapping(engine, {
            ...args,
            entityTypes,
            ...(mappingId && { mappingId }),
            purpose: task === 'map' ? 'job.import.map' : 'job.import.commit',
          }),
        );
        await checkpoint();
        if (
          task === 'map' ||
          (row.wipe &&
            Object.values(plan.counts.reviews).some(
              (counts) => counts.pending > 0,
            ))
        )
          await status('awaiting_review');
        else {
          const counts = await deadline.wait(
            commitPlan(engine, { ...args, writers, plan }),
          );
          await status('committed', counts);
        }
      } catch (error) {
        const blocked =
          (task === 'map' || task === 'commit') &&
          error instanceof CommandRejected &&
          (error.code === 'wipe_would_lock_out' ||
            error.code === 'org_not_in_evaluation' ||
            error.code === 'commit_conflict');
        const safe = blocked
          ? new ImportError('commit_conflict')
          : failure(deadline.signal.aborted ? deadline.signal.reason : error);
        if (task === 'cleanup') throw safe;
        clearInterval(poll);
        await onFailure(job, async (recovery, budget) => {
          const result = await retryRecovery(budget, async () => {
            // A previous write may have committed or an admin may have cancelled.
            const current = await load(recovery);
            const queued = task === 'fetch' && current?.status === 'queued';
            if (!queued && current?.status !== expected) return;
            if (
              !blocked &&
              job.attempt < job.maxAttempts &&
              (queued || task !== 'fetch' || safe.retryable)
            )
              return 'retry';

            // A checkout can fail before the first transition. On the last
            // attempt, take the legal path through fetching to release the run.
            if (queued)
              await recovery.run(setImportRunStatusCommand, {
                runId,
                to: 'fetching',
              });
            await recovery.run(setImportRunStatusCommand, {
              runId,
              mappingId,
              to: 'failed',
              errorCode: safe.code,
            });
            return 'failed';
          });
          if (!result) return;
          logger.warn(
            { task: job.task, runId, code: safe.code, attempt: job.attempt },
            'import job failed',
          );
          if (result === 'retry') throw safe;
        });
      } finally {
        clearInterval(poll);
        deadline.close();
      }
    });
  }
  return [
    checkSource,
    lifecycle('fetch'),
    lifecycle('map'),
    lifecycle('commit'),
    lifecycle('cleanup'),
  ];
}
