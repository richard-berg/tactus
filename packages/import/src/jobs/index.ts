import { timeContext } from '@tactus/clock';
import {
  CommandNotFound,
  defineTaskHandler,
  markImportFetchedCommand,
  recordImportProgressCommand,
  recordImportSourceCheckCommand,
  runCommand,
  setImportRunStatusCommand,
  withReadTransaction,
  type JobContext,
  type TaskHandler,
} from '@tactus/commands';
import { systemActor } from '@tactus/commands/system';
import { schema, uuidv7 } from '@tactus/db';
import type {
  ConnectionStatus,
  ImportRunCounts,
  ImportRunStatus,
} from '@tactus/domain';
import type { ObjectStore } from '@tactus/object-store';
import { and, eq } from 'drizzle-orm';
import { completedUploads } from '../framework/mapping.ts';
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
const system = { source: 'system' } as const;
type Run = typeof run.$inferSelect;

export function createImportWorker(deps: ImportWorkerOptions): TaskHandler[] {
  const { clock, pool, objects, stages, writers, logger } = deps;
  const imports = createImportRegistry(deps);
  validateWriters(writers);
  const connectors: readonly RegisteredConnector[] = deps.connectors ?? [
    choirGeniusConnector,
  ];

  function connectorFor(row: Source) {
    const connector = connectors.find((c) => c.kind === row.connector);
    if (!connector || !imports.connectorEnabled(row.orgId, row.connector))
      throw new ImportError('connector_disabled');
    return connector;
  }

  function scoped(job: JobContext) {
    const { orgId, requestId } = job;
    if (!orgId) throw new CommandNotFound();
    return {
      ...timeContext(clock, null),
      orgId: orgId.toLowerCase(),
      requestId: requestId.toLowerCase(),
      actor: systemActor('job.' + job.task),
      ...system,
      imports,
    };
  }

  const checkSource = defineTaskHandler(
    imports.tasks.check,
    async ({ sourceId }, job) => {
      const ctx = scoped(job);
      const [row] = await withReadTransaction(pool, ctx, (db) =>
        db
          .select()
          .from(source)
          .where(and(eq(source.orgId, ctx.orgId), eq(source.id, sourceId))),
      );
      if (!row) return;
      const deadline = new Deadline(clock);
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
      } finally {
        deadline.close();
      }
      try {
        await job.run(
          recordImportSourceCheckCommand,
          {
            sourceId,
            status,
            expected: { config: row.config, secretRef: row.secretRef },
          },
          system,
        );
      } catch (error) {
        // Deleted or reconfigured while the request was in flight.
        if (!(error instanceof CommandNotFound)) throw error;
      }
    },
  );

  async function fetchSources(
    job: JobContext,
    row: Run,
    deadline: Deadline,
    checkpoint: () => Promise<void>,
  ) {
    const { orgId, id: runId, profileId } = row;
    const { sources, completed } = await withReadTransaction(
      pool,
      scoped(job),
      async (db) => ({
        completed: await completedUploads(db, orgId, runId),
        sources: await db
          .select()
          .from(source)
          .where(and(eq(source.orgId, orgId), eq(source.profileId, profileId)))
          .orderBy(source.connector),
      }),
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
      if (completed.has(sourceId)) continue;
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
              job.run(recordImportProgressCommand, { runId, progress }, system),
            )
            .catch(() => {
              deadline.controller.abort(new ImportError('internal'));
            });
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
        await reports;
        await checkpoint();
        await deadline.wait(writer.close());
        await job.run(
          markImportFetchedCommand,
          { runId, sourceId, uploadId },
          system,
        );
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
      const runId = input.runId.toLowerCase();
      const ctx = scoped(job);
      const { orgId, requestId } = ctx;
      const load = async () => {
        const [row] = await withReadTransaction(pool, ctx, (db) =>
          db
            .select()
            .from(run)
            .where(and(eq(run.orgId, orgId), eq(run.id, runId))),
        );
        return row;
      };
      const status = (
        to: ImportRunStatus,
        counts?: ImportRunCounts,
        errorCode?: ImportError['code'],
      ) =>
        runCommand(pool, ctx, setImportRunStatusCommand, {
          runId,
          to,
          counts,
          errorCode,
        });
      const row = await load();
      if (!row) return;
      if (task === 'cleanup') {
        if (
          row.status === 'committed' ||
          row.status === 'cancelled' ||
          row.status === 'failed'
        ) {
          const deadline = new Deadline(clock);
          try {
            await deadline.wait(
              createSnapshotStore(objects, orgId, runId).deleteAll(),
            );
          } finally {
            deadline.close();
          }
        }
        return;
      }
      const expected =
        task === 'fetch'
          ? 'fetching'
          : task === 'map'
            ? 'mapping'
            : 'committing';
      if (task === 'fetch' && row.status === 'queued') await status('fetching');
      else if (row.status !== expected) return;
      const deadline = new Deadline(clock);
      async function checkpoint() {
        if ((await load())?.status !== expected)
          deadline.controller.abort(new ImportError('cancelled'));
        deadline.signal.throwIfAborted();
      }
      let checking = false;
      const poll = setInterval(() => {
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
      try {
        if (task === 'fetch') {
          await fetchSources(job, row, deadline, checkpoint);
          await checkpoint();
          await status('mapping');
          return;
        }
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
            purpose: task === 'map' ? 'job.import.map' : 'job.import.commit',
          }),
        );
        await checkpoint();
        if (task === 'map') await status('awaiting_review');
        else {
          const counts = await deadline.wait(
            commitPlan(engine, { ...args, writers, plan }),
          );
          await status('committed', counts);
        }
      } catch (error) {
        if ((await load())?.status !== expected) return;
        const safe = failure(
          deadline.signal.aborted ? deadline.signal.reason : error,
        );
        logger.warn(
          { task: job.task, runId, code: safe.code, attempt: job.attempt },
          'import job failed',
        );
        if (
          (task !== 'fetch' || safe.retryable) &&
          job.attempt < job.maxAttempts
        )
          throw safe;
        await status('failed', undefined, safe.code);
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
