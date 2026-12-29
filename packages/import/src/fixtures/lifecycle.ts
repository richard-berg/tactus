import { FixedClock, timeContext } from '@tactus/clock';
import * as commands from '@tactus/commands';
import { createJobRunner } from '@tactus/commands/jobs';
import { schema, sensitiveColumns, uuidv7 } from '@tactus/db';
import { createMemoryObjectStore } from '@tactus/object-store/testing';
import { createLogger, redactionPolicy } from '@tactus/observability';
import { canary, captureLogs } from '@tactus/observability/testing';
import { createMemorySecrets } from '@tactus/secrets/testing';
import type { FreshDb } from '@tactus/test-db';
import {
  asTenant,
  createSyntheticTables,
  ORG_A,
  PERSON_LINKED,
  seedTaxonomy,
  SYNTHETIC_ACTOR,
  SYNTHETIC_NOW,
  syntheticPerson,
} from '@tactus/test-db/fixtures';
import { drizzle } from 'drizzle-orm/node-postgres';
import { runOnce } from 'graphile-worker';
import { expect, vi } from 'vitest';
import {
  fakeJobConnector,
  fakeJobStage,
  fakeWriter,
  type FakeConfig,
} from '../framework/testing.ts';
import {
  createImportRegistry,
  importFlagsFromEnv,
  type MapStage,
} from '../index.ts';
import { createImportWorker } from '../jobs/index.ts';

export const clock = new FixedClock(SYNTHETIC_NOW);
export const create = {
  connector: 'choirgenius',
  label: 'Synthetic',
  config: { pageSize: 1 },
};
export const password = canary('import-password');
export const person = {
  id: '1',
  name: 'Ada Example',
  email: 'ada@example.test',
};
export const current = { mode: 'initial', autoCommit: false };

export async function fixture(
  freshDb: FreshDb,
  opts: {
    attempt?: Parameters<typeof fakeJobConnector>[0]['attempt'];
    empty?: boolean;
    data?: FakeConfig;
    writers?: readonly commands.EntityWriter<unknown>[];
    mondayFetch?: () => Promise<void>;
    stages?: readonly MapStage[];
  } = {},
) {
  const migrator = await freshDb.migrator();
  await seedTaxonomy(migrator);
  if (!opts.writers) {
    await createSyntheticTables(migrator);
    await asTenant(migrator, ORG_A, () =>
      drizzle({ client: migrator }).insert(syntheticPerson).values({
        id: SYNTHETIC_ACTOR,
        displayName: person.name,
        email: person.email,
      }),
    );
  }
  const pool = freshDb.appPool();
  const objects = createMemoryObjectStore();
  const secrets = createMemorySecrets();
  const logs = captureLogs();
  const logger = createLogger({
    clock,
    policy: redactionPolicy(sensitiveColumns(schema)),
    destination: logs.destination,
  });
  const connector = fakeJobConnector({
    password,
    data: opts.data ?? { people: opts.empty ? [] : [person], things: [] },
    ...(opts.attempt ? { attempt: opts.attempt } : {}),
  });
  let flags = importFlagsFromEnv({});
  const monday = {
    ...connector,
    kind: 'monday' as const,
    records: { 'monday.person': connector.records['choirgenius.person'] },
    fetch: opts.mondayFetch ?? (() => Promise.resolve()),
  };
  const registration = {
    connectors: [connector, monday],
    stages: opts.stages ?? [fakeJobStage],
    flags: {
      connectorEnabled: (...args: Parameters<typeof flags.connectorEnabled>) =>
        flags.connectorEnabled(...args),
    },
  };
  const imports = createImportRegistry(registration);
  const ctx = {
    ...timeContext(clock, null),
    imports,
    actor: { kind: 'person', id: PERSON_LINKED },
    source: 'admin',
    orgId: ORG_A,
    requestId: uuidv7(clock),
  } as const;
  const execute = <I, O>(
    cmd: commands.CommandDefinition<string, I, O>,
    input: unknown,
    overrides: Partial<commands.CommandContext> = {},
  ) => commands.runCommand(pool, { ...ctx, ...overrides }, cmd, input);
  const http = vi.fn(() => ({
    fetch: () => Promise.reject(new Error('No network in synthetic imports')),
  }));
  // Keep job checkout faults isolated from admin commands and Graphile itself.
  const jobPool = { connect: () => pool.connect() };
  const handlers = createImportWorker({
    ...registration,
    pool: jobPool,
    clock,
    logger,
    objects,
    http,
    writers: opts.writers ?? [fakeWriter],
    secrets: secrets.reader,
  });
  const workerPool = freshDb.workerPool();
  const runner = createJobRunner({
    pool,
    clock,
    log: logger,
    taskHandlers: handlers,
    cronHandlers: [],
  });
  workerPool.on('error', () => {
    logger.error('worker pool failed');
  });
  workerPool.on('connect', (client) =>
    client.on('error', () => {
      logger.error('worker connection failed');
    }),
  );
  const drain = async () => {
    for (let step = 0; step < 8; step++) {
      await migrator.query(
        "update graphile_worker._private_jobs set run_at=now()-interval '1 second'",
      );
      await runOnce({
        ...runner.options,
        pgPool: workerPool,
        noHandleSignals: true,
      });
      if (
        !(
          await migrator.query(
            "select 1 from graphile_worker.jobs where task_identifier like 'import.%' and attempts=0",
          )
        ).rows.length
      )
        return;
    }
    throw new Error('Import queue failed to drain');
  };
  const lastAttempt = async (
    task: 'import.fetch' | 'import.map' | 'import.commit',
  ) => {
    const result = await migrator.query(
      `update graphile_worker._private_jobs j set attempts=j.max_attempts-1
       from graphile_worker.jobs v where v.id=j.id and v.task_identifier=$1`,
      [task],
    );
    expect(result.rowCount).toBe(1);
  };
  // Let Postgres finish the real write, then drop only its acknowledgement.
  // The callback can submit a concurrent admin command on another connection.
  const loseCommit = (afterCommit: () => Promise<boolean>) => {
    const lost = vi.fn();
    const connect = jobPool.connect;
    vi.spyOn(jobPool, 'connect').mockImplementation(async () => {
      const client = await connect();
      const query = client.query.bind(client);
      let command = false;
      return Object.create(client, {
        query: {
          value: (...args: unknown[]) => {
            // Read transactions and cancellation polls use repeatable read.
            if (args[0] === 'begin') command = true;
            if (!command || args[0] !== 'commit' || lost.mock.calls.length)
              return Reflect.apply(query, client, args) as unknown;
            return query('commit').then(async (result) => {
              if (await afterCommit()) {
                lost();
                throw new Error('Commit acknowledgement lost');
              }
              return result;
            });
          },
        },
      }) as typeof client;
    });
    return lost;
  };
  const query = async (sql: string) =>
    asTenant(
      migrator,
      ORG_A,
      async () => (await migrator.query<Record<string, unknown>>(sql)).rows,
    );
  const row = async (
    table: 'import_run' | 'import_source' | 'import_review_item',
  ) => (await query('select * from ' + table + ' order by id desc'))[0];
  const start = (autoCommit = false) =>
    execute(commands.startImportRunCommand, { ...current, autoCommit });
  const createSource = async (orgId: string = ORG_A) => {
    await execute(
      commands.ensureImportProfileCommand,
      { preset: 'generic' },
      { orgId },
    );
    return execute(commands.createImportSourceCommand, create, { orgId });
  };
  const credential = (
    sourceId: string,
    value = password,
    orgId: string = ORG_A,
  ) =>
    secrets.writer.put({
      orgId,
      name: 'import-' + sourceId,
      value: JSON.stringify({ password: value }),
    });
  async function ready(orgId: string = ORG_A) {
    const { sourceId } = await createSource(orgId);
    const secretRef = await credential(sourceId, password, orgId);
    await execute(
      commands.setImportSourceSecretCommand,
      {
        sourceId,
        secretRef,
      },
      { orgId },
    );
    return { sourceId, secretRef };
  }
  return {
    migrator,
    jobPool,
    lastAttempt,
    loseCommit,
    ctx,
    connector,
    handlers,
    http,
    flags: (enabled: boolean) => {
      flags = importFlagsFromEnv(
        enabled ? { TACTUS_MONDAY_IMPORT_ORGS: ORG_A } : {},
      );
    },
    logs,
    objects,
    secrets,
    execute,
    start,
    createSource,
    credential,
    ready,
    drain,
    row,
    query,
  };
}
