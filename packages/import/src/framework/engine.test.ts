import {
  defineCandidateProvider,
  identityStage,
  type IdentityResult,
} from '../identity/index.ts';
import { timeContext, FixedClock } from '@tactus/clock';
import {
  CommandForbidden,
  TimeTravelActiveError,
  commitBatchCommand,
  compileImportWriters,
  recordMappingCommand,
  runCommand,
  type CommandContext,
  type EntityWriter,
} from '@tactus/commands';
import { systemActor } from '@tactus/commands/system';
import { Deadline } from '../jobs/connector.ts';
import { dataClass, schema, uuidv7 } from '@tactus/db';
import { ExternalKey, type ImportDecisionValue } from '@tactus/domain';
import { createMemoryObjectStore } from '@tactus/object-store/testing';
import { createLogger, redactionPolicy } from '@tactus/observability';
import {
  canary,
  captureLogs,
  expectNoCanaries,
} from '@tactus/observability/testing';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  createSyntheticTables,
  ORG_A,
  ORG_B,
  seedOrgs,
  SYNTHETIC_ACTOR,
  SYNTHETIC_NOW,
  syntheticParent,
  syntheticPerson,
} from '@tactus/test-db/fixtures';
import { and, eq, inArray } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { bigint, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { describe, expect, vi } from 'vitest';
import { z } from 'zod';
import {
  canonicalJson,
  commitPlan,
  createSnapshotStore,
  defineStage,
  fingerprint,
  ImportError,
  runMapping,
  subjectKey,
  type CommitPlanArgs,
  type MappingDeps,
  type MappingResult,
  type MapStage,
  type StagedWrite,
} from './index.ts';
import {
  fakeClassification,
  fakeConnector,
  fakeIdentity,
  fakeStage,
  fakeWrite,
  fakeWriter,
  type FakeConfig,
} from './testing.ts';

const {
  importProfile,
  importSource,
  importRun,
  importDecision,
  importReviewItem,
  externalRef,
  domainEvent,
} = schema;

// Read-only projection of the existing audit table. Never passed to
// createTables(), schema registration or migration generation.
const audit = pgTable('audit_log', {
  orgId: dataClass('directory', uuid('org_id')),
  xactId: dataClass('directory', bigint('xact_id', { mode: 'bigint' })),
  tableName: dataClass('directory', text('table_name')),
  actorPurpose: dataClass('directory', text('actor_purpose')),
});

const person = {
  id: 'p1',
  name: 'Ada Example',
  email: 'ada@example.test',
};

const thing = { id: 't1', label: 'Example thing' };

function required<T>(rows: readonly T[], index = 0): T {
  const row = rows[index];
  if (row === undefined) throw new Error('Missing synthetic test row');
  return row;
}

function keyOf(write: StagedWrite): ExternalKey {
  if (write.key === null) throw new Error('Expected an external key');
  return write.key;
}

const followUp = defineStage({
  name: 'fake.follow',
  after: [fakeStage.name],
  kinds: [],

  run(input) {
    const keys = input.prior(fakeStage.name, z.array(ExternalKey));
    const first = required(keys);
    const second = required(keys, 1);

    const third = { ...first, type: 'fake.follow', id: '3' };
    const fourth = { ...third, id: '4' };
    const fifth = { ...third, id: '5' };

    return Promise.resolve({
      writes: [
        {
          ...fakeWrite(third, 'Third'),
          refs: { parent: first },
        },
        {
          ...fakeWrite(fourth, 'Fourth'),
          refs: { parent: third },
        },
        {
          ...fakeWrite(fifth, 'Fifth'),
          refs: { parent: fourth, other: second },
        },
      ],
    });
  },
});

// Deliberately supplied in reverse dependency order.
const stages: readonly MapStage[] = [followUp, fakeStage];

type Db = NodePgDatabase<typeof schema>;

async function fixture(
  freshDb: FreshDb,
  status: 'evaluation' | 'live' = 'evaluation',
) {
  const migrator = await freshDb.migrator();
  await seedOrgs(migrator);
  await createSyntheticTables(migrator);

  const clock = new FixedClock(SYNTHETIC_NOW);
  const id = () => uuidv7(clock);
  const orgId = ORG_A;
  const profileId = id();
  const sourceId = id();
  const runId = id();
  const requestId = id();

  const admin = drizzle({ client: migrator, schema });

  await asTenant(migrator, orgId, async () => {
    await admin
      .update(schema.org)
      .set({ status, wentLiveAt: status === 'live' ? clock.now() : null })
      .where(eq(schema.org.id, orgId));

    await admin.insert(syntheticPerson).values({
      id: SYNTHETIC_ACTOR,
      displayName: person.name,
      email: person.email,
    });
  });

  const app = await freshDb.app();
  const db = drizzle({ client: app, schema });

  function tenant<T>(
    work: (db: Db) => Promise<T>,
    tenantId: string = orgId,
  ): Promise<T> {
    return asTenant(app, tenantId, () => work(db));
  }

  await tenant(async (tx) => {
    await tx.insert(importProfile).values({
      orgId,
      id: profileId,
      preset: 'generic',
    });

    // A legal persisted connector supplies the source ID. The fake
    // connector is used exclusively for the in-memory snapshot.
    await tx.insert(importSource).values({
      orgId,
      id: sourceId,
      profileId,
      connector: 'choirgenius',
      label: 'Synthetic source',
      config: {},
      connectionStatus: 'untested',
    });

    await tx.insert(importRun).values({
      orgId,
      id: runId,
      profileId,
      startedBy: SYNTHETIC_ACTOR,
      status: 'mapping',
      mode: 'initial',
      autoCommit: false,
      startedAt: clock.now(),
      progress: { phase: 'mapping', done: 0 },
      counts: { entities: {}, reviews: {} },
    });
  });

  const deps: MappingDeps = {
    pool: freshDb.appPool(),
    store: createMemoryObjectStore(),
    ...timeContext(clock, null),
  };

  const logs = captureLogs();
  const log = createLogger({
    clock,
    policy: redactionPolicy([]),
    destination: logs.destination,
    level: 'trace',
  });

  async function fetchSnapshot(
    config: FakeConfig = { people: [person], things: [thing] },
  ) {
    const snapshot = createSnapshotStore(deps.store, orgId, runId);
    const out = snapshot.writer(sourceId, fakeConnector.records);

    await fakeConnector.fetch(
      {
        config: fakeConnector.configSchema.parse(config),
        credentials: {},
        clock,
        log,
        signal: new AbortController().signal,
        http: {
          fetch() {
            throw new Error('Unexpected synthetic HTTP request');
          },
        },
        sleep() {
          throw new Error('Unexpected synthetic sleep');
        },
        progress() {
          log.info('Synthetic fetch progress');
        },
      },
      out,
    );

    expect((await out.close()).counts).toEqual({
      'fake.person': config.people.length,
      'fake.thing': config.things.length,
    });
  }

  function map(
    selected: readonly MapStage[] = [fakeStage],
    purpose: 'job.import.map' | 'job.import.commit' = 'job.import.map',
  ) {
    return runMapping(deps, {
      orgId,
      runId,
      requestId,
      stages: selected,
      purpose,
    });
  }

  function reviews() {
    return tenant((tx) =>
      tx
        .select()
        .from(importReviewItem)
        .where(
          and(
            eq(importReviewItem.orgId, orgId),
            eq(importReviewItem.runId, runId),
          ),
        )
        .orderBy(importReviewItem.kind, importReviewItem.subjectKey),
    );
  }

  function decisions() {
    return tenant((tx) =>
      tx
        .select()
        .from(importDecision)
        .where(
          and(
            eq(importDecision.orgId, orgId),
            eq(importDecision.profileId, profileId),
          ),
        )
        .orderBy(importDecision.kind, importDecision.subjectKey),
    );
  }

  async function saveDecisions(value: ImportDecisionValue = true) {
    const rows = await reviews();
    expect(rows).toHaveLength(2);

    await tenant((tx) =>
      tx.insert(importDecision).values(
        rows.map((row) => ({
          orgId,
          id: id(),
          profileId,
          kind: row.kind,
          subjectKey: row.subjectKey,
          fingerprint: row.fingerprint,
          value,
        })),
      ),
    );
  }

  async function accepted() {
    await map();
    await saveDecisions();
    return map(stages, 'job.import.commit');
  }

  function commit(
    plan: MappingResult,
    options: Partial<
      Pick<CommitPlanArgs, 'writers' | 'stages' | 'batchSize'>
    > = {},
  ) {
    return commitPlan(deps, {
      orgId,
      runId,
      requestId,
      stages,
      writers: [fakeWriter],
      batchSize: 2,
      plan,
      ...options,
    });
  }

  function state() {
    return tenant(async (tx) => ({
      parents: await tx
        .select()
        .from(syntheticParent)
        .where(eq(syntheticParent.orgId, orgId))
        .orderBy(syntheticParent.id),
      refs: await tx
        .select()
        .from(externalRef)
        .where(
          and(eq(externalRef.orgId, orgId), eq(externalRef.sourceId, sourceId)),
        )
        .orderBy(externalRef.id),
    }));
  }

  function events(type: 'import.mapping_recorded' | 'import.batch_committed') {
    return tenant((tx) =>
      tx
        .select()
        .from(domainEvent)
        .where(
          and(
            eq(domainEvent.orgId, orgId),
            eq(domainEvent.requestId, requestId),
            eq(domainEvent.type, type),
          ),
        )
        .orderBy(domainEvent.xactId, domainEvent.seq),
    );
  }

  function batches() {
    return events('import.batch_committed');
  }

  function batchInput(plan: MappingResult) {
    const compile = compileImportWriters([fakeWriter]);
    const write = required(plan.writes);

    return {
      runId,
      writes: [compile(write.stage, write)],
    };
  }

  const ctx: CommandContext = {
    orgId,
    requestId,
    ...timeContext(clock, null),
    actor: systemActor('import.commit'),
    source: 'import',
  };

  await fetchSnapshot();

  return {
    orgId,
    profileId,
    sourceId,
    runId,
    requestId,
    id,
    deps,
    ctx,
    logs,
    tenant,
    fetchSnapshot,
    map,
    reviews,
    decisions,
    saveDecisions,
    accepted,
    commit,
    state,
    events,
    batches,
    batchInput,
  };
}

async function expectConflict(promise: Promise<unknown>): Promise<ImportError> {
  try {
    await promise;
  } catch (error) {
    if (!(error instanceof ImportError)) throw error;
    expect(error.code).toBe('commit_conflict');
    return error;
  }

  throw new Error('Expected an import commit conflict');
}

describe('mapping and profile replay', () => {
  dbTest(
    'missing decisions use defaults and persist both review statuses',
    async ({ freshDb }) => {
      const f = await fixture(freshDb);
      const plan = await f.map();

      expect(plan.writes.map((write) => write.key?.id)).toEqual(['p1', 't1']);

      expect(plan.counts).toEqual({
        entities: {},
        reviews: {
          [fakeIdentity.kind]: { pending: 1, decided: 0, defaulted: 0 },
          [fakeClassification.kind]: { pending: 0, decided: 0, defaulted: 1 },
        },
      });

      expect(await f.reviews()).toMatchObject([
        {
          kind: fakeClassification.kind,
          subjectKey: subjectKey(f.sourceId, 'fake.thing', thing.id),
          fingerprint: fingerprint(thing),
          proposal: { label: thing.label },
          defaultValue: true,
          blocking: false,
          status: 'defaulted',
        },
        {
          kind: fakeIdentity.kind,
          subjectKey: subjectKey(f.sourceId, 'fake.person', person.id),
          fingerprint: fingerprint(person),
          proposal: { name: person.name, email: person.email },
          defaultValue: true,
          blocking: true,
          status: 'pending',
        },
      ]);

      const runs = await f.tenant((tx) =>
        tx
          .select({ counts: importRun.counts })
          .from(importRun)
          .where(and(eq(importRun.orgId, f.orgId), eq(importRun.id, f.runId))),
      );

      expect(runs).toEqual([{ counts: plan.counts }]);

      expect(await f.events('import.mapping_recorded')).toMatchObject([
        {
          command: 'import.record_mapping',
          source: 'import',
          actorKind: 'system',
          actorPurpose: 'job.import.map',
          payload: { runId: f.runId, pending: 1, decided: 0, defaulted: 1 },
        },
      ]);
    },
  );

  dbTest(
    'the preview groups planned writes by registered type without resolving aliases or running writers',
    async ({ freshDb }) => {
      const f = await fixture(freshDb);
      const natural = defineStage({
        name: 'fake.natural',
        after: [followUp.name],
        kinds: [],
        run: () =>
          Promise.resolve({
            writes: [
              { op: 'fake.additional', key: null, input: {} },
              { op: 'fake.other', key: null, input: {} },
            ],
          }),
      });
      const entityTypes = new Map([
        [fakeWriter.op, fakeWriter.entityType],
        ['fake.additional', fakeWriter.entityType],
        ['fake.other', 'synthetic_other'],
      ]);
      const map = () =>
        runMapping(f.deps, {
          orgId: f.orgId,
          runId: f.runId,
          requestId: f.requestId,
          stages: [...stages, natural],
          entityTypes,
        });
      const plan = await map();
      expect(plan.counts.planned).toEqual({
        synthetic_parent: 6,
        synthetic_other: 1,
      });
      expect(plan.counts.entities).toEqual({});
      expect(await f.state()).toEqual({ parents: [], refs: [] });
      expect(await f.batches()).toEqual([]);

      // An unregistered operation cannot become a directory key or yield a partial preview.
      entityTypes.delete('fake.other');
      await expectConflict(map());
      expect(await f.events('import.mapping_recorded')).toHaveLength(1);
    },
  );

  dbTest(
    'a stale mapping cannot replace an earlier preview with different org settings',
    async ({ freshDb }) => {
      const f = await fixture(freshDb);
      await f.map();
      const reviews = await f.reviews();
      await expect(
        runCommand(
          f.deps.pool,
          { ...f.ctx, actor: systemActor('job.import.map') },
          recordMappingCommand,
          {
            runId: f.runId,
            org: { name: 'Another choir', timeZone: 'UTC' },
            items: [],
          },
        ),
      ).rejects.toMatchObject({ code: 'commit_conflict' });
      expect(await f.reviews()).toEqual(reviews);
      expect(await f.events('import.mapping_recorded')).toHaveLength(1);
    },
  );

  dbTest(
    'matching fingerprints replay the stored value, including false',
    async ({ freshDb }) => {
      const f = await fixture(freshDb);
      await f.map();
      await f.saveDecisions(false);

      const plan = await f.map([fakeStage], 'job.import.commit');

      expect(plan.writes).toEqual([]);
      expect((await f.reviews()).map((row) => row.status)).toEqual([
        'decided',
        'decided',
      ]);

      expect(plan.counts.reviews).toEqual({
        [fakeIdentity.kind]: { pending: 0, decided: 1, defaulted: 0 },
        [fakeClassification.kind]: { pending: 0, decided: 1, defaulted: 0 },
      });

      expect(
        required(await f.events('import.mapping_recorded'), 1),
      ).toMatchObject({
        actorPurpose: 'job.import.commit',
        payload: { runId: f.runId, pending: 0, decided: 2, defaulted: 0 },
      });
    },
  );

  dbTest(
    'changed subjects restore defaults without replacing saved decisions',
    async ({ freshDb }) => {
      const f = await fixture(freshDb);
      await f.map();
      await f.saveDecisions(false);
      const before = await f.decisions();

      await f.fetchSnapshot({
        people: [{ ...person, name: 'Ada Revised' }],
        things: [{ ...thing, label: 'Revised thing' }],
      });

      const plan = await f.map();

      expect(plan.writes).toHaveLength(2);
      expect((await f.reviews()).map((row) => row.status)).toEqual([
        'defaulted',
        'pending',
      ]);
      expect(await f.decisions()).toEqual(before);
    },
  );

  dbTest(
    'a stored value rejected by the current schema is treated as absent',
    async ({ freshDb }) => {
      const f = await fixture(freshDb);
      await f.map();
      await f.saveDecisions({ obsolete: true });

      expect((await f.map()).writes).toHaveLength(2);
      expect((await f.reviews()).map((row) => row.status)).toEqual([
        'defaulted',
        'pending',
      ]);
    },
  );

  dbTest(
    'identical mapping preserves canonical plans, review rows and IDs',
    async ({ freshDb }) => {
      const f = await fixture(freshDb);
      const first = canonicalJson(await f.map());
      const rows = canonicalJson(await f.reviews());

      expect(canonicalJson(await f.map())).toBe(first);
      expect(canonicalJson(await f.reviews())).toBe(rows);
    },
  );

  dbTest(
    'replacement removes obsolete review subjects and their counts',
    async ({ freshDb }) => {
      const f = await fixture(freshDb);
      await f.map();

      await f.fetchSnapshot({ people: [person], things: [] });
      const plan = await f.map();

      expect(await f.reviews()).toMatchObject([{ kind: fakeIdentity.kind }]);
      expect(plan.counts.reviews).toEqual({
        [fakeIdentity.kind]: { pending: 1, decided: 0, defaulted: 0 },
      });
    },
  );

  dbTest(
    'duplicate decisions reject mapping without losing the previous preview',
    async ({ freshDb }) => {
      const f = await fixture(freshDb);
      await f.map();
      const before = await f.reviews();

      await f.fetchSnapshot({ people: [person, person], things: [thing] });

      await expect(f.map()).rejects.toMatchObject({
        code: 'unexpected_response',
      });
      expect(await f.reviews()).toEqual(before);
      expect(await f.events('import.mapping_recorded')).toHaveLength(1);
    },
  );

  dbTest(
    'unknown stage dependencies and cycles fail before recording a mapping',
    async ({ freshDb }) => {
      const f = await fixture(freshDb);

      await expect(f.map([followUp])).rejects.toMatchObject({
        code: 'internal',
      });

      await expect(
        f.map([{ ...fakeStage, after: [followUp.name] }, followUp]),
      ).rejects.toMatchObject({ code: 'internal' });

      expect(await f.events('import.mapping_recorded')).toEqual([]);
    },
  );

  dbTest(
    'cancelling a blocked snapshot read discards the record and stops further reads',
    async ({ freshDb }) => {
      const f = await fixture(freshDb);
      const controller = new AbortController();
      f.deps.signal = controller.signal;
      const entered = Promise.withResolvers<undefined>();
      const resume = Promise.withResolvers<undefined>();
      const closed = vi.fn();
      async function* gated(source: AsyncIterable<Uint8Array>) {
        try {
          entered.resolve(undefined);
          await resume.promise;
          yield* source;
        } finally {
          closed();
        }
      }
      const store = f.deps.store;
      const get = vi.fn(async (key: string) => gated(await store.get(key)));
      f.deps.store = { ...store, get };
      const seen: string[] = [];
      const stage: MapStage = {
        ...fakeStage,
        async run({ snapshot }) {
          for (const kind of ['fake.person', 'fake.thing'] as const) {
            const rows = snapshot.read(f.sourceId, fakeConnector.records, kind);
            for await (const row of rows) seen.push(row.id);
          }
          return { writes: [] };
        },
      };
      const mapping = f.map([stage]);
      try {
        await Promise.race([entered.promise, mapping]);
        controller.abort(new ImportError('cancelled'));
        resume.resolve(undefined);
        await expect(mapping).rejects.toMatchObject({ code: 'cancelled' });
        expect(seen).toEqual([]);
        expect(get).toHaveBeenCalledTimes(1);
        expect(closed).toHaveBeenCalledTimes(1);
        expect(await f.reviews()).toEqual([]);
        expect(await f.events('import.mapping_recorded')).toEqual([]);
      } finally {
        resume.resolve(undefined);
        await Promise.allSettled([mapping]);
      }
    },
  );

  dbTest(
    'a timed-out stage cannot start a deferred read or publish a late result',
    async ({ freshDb }) => {
      const f = await fixture(freshDb);
      const deadline = new Deadline(f.deps.clock);
      f.deps.signal = deadline.signal;
      const get = vi.spyOn(f.deps.store, 'get');
      const writes = vi.fn(() => []);
      const stage: MapStage = {
        ...fakeStage,
        async run({ snapshot }) {
          const rows = snapshot.read(
            f.sourceId,
            fakeConnector.records,
            'fake.person',
          );
          const iterator = rows[Symbol.asyncIterator]();
          deadline.timeout();
          // A stage may handle a rejected read and still return a result.
          await Promise.allSettled([iterator.next()]);
          await iterator.return?.();
          return {
            get writes() {
              return writes();
            },
          };
        },
      };
      try {
        await expect(f.map([stage])).rejects.toMatchObject({
          code: 'timeout',
          retryable: true,
        });
        expect(get).not.toHaveBeenCalled();
        expect(writes).not.toHaveBeenCalled();
        expect(await f.events('import.mapping_recorded')).toEqual([]);
      } finally {
        deadline.close();
      }
    },
  );

  dbTest('another tenant cannot map the run', async ({ freshDb }) => {
    const f = await fixture(freshDb);

    await expect(
      runMapping(f.deps, {
        orgId: ORG_B,
        runId: f.runId,
        stages: [fakeStage],
      }),
    ).rejects.toMatchObject({ code: 'not_found' });

    expect(await f.reviews()).toEqual([]);
  });
});

describe('commit and replay', () => {
  for (const reason of ['cancelled', 'timeout'] as const) {
    dbTest(
      'a stalled writer rolls back and releases the run lock before retry on ' +
        reason,
      async ({ freshDb }) => {
        const f = await fixture(freshDb);
        const plan = await f.accepted();
        const deadline = new Deadline(f.deps.clock);
        const entered = Promise.withResolvers<undefined>();
        const resume = Promise.withResolvers<undefined>();
        const returned = Promise.withResolvers<undefined>();
        const stalled: typeof fakeWriter = {
          ...fakeWriter,
          async write(tx, ctx, args) {
            const result = await fakeWriter.write(tx, ctx, args);
            entered.resolve(undefined);
            await resume.promise;
            returned.resolve(undefined);
            return result;
          },
        };
        f.deps.signal = deadline.signal;
        const commit = f.commit(plan, { writers: [stalled] });
        try {
          await Promise.race([entered.promise, commit]);
          if (reason === 'timeout') {
            await expect(deadline.sleep(30 * 60 * 1000)).rejects.toMatchObject({
              code: reason,
            });
          } else {
            deadline.controller.abort(new ImportError(reason));
          }
          await expect(commit).rejects.toMatchObject({ code: reason });
          expect(await f.state()).toEqual({ parents: [], refs: [] });
          expect(await f.batches()).toEqual([]);
          // The retry takes the same run lock before the old writer returns.
          delete f.deps.signal;
          await f.commit(plan);
          const after = await f.state();
          expect(after.parents).toHaveLength(plan.writes.length);
          resume.resolve(undefined);
          await returned.promise;
          expect(await f.state()).toEqual(after);
          expect(await f.batches()).toHaveLength(3);
        } finally {
          resume.resolve(undefined);
          deadline.close();
          await Promise.allSettled([commit]);
        }
      },
    );
  }

  dbTest(
    'five writes execute in stage order across three audited batches',
    async ({ freshDb }) => {
      const f = await fixture(freshDb);
      const plan = await f.accepted();

      expect(plan.writes.map((write) => write.stage)).toEqual([
        fakeStage.name,
        fakeStage.name,
        followUp.name,
        followUp.name,
        followUp.name,
      ]);

      const write = vi.fn<typeof fakeWriter.write>((tx, ctx, args) =>
        fakeWriter.write(tx, ctx, args),
      );

      const counts = await f.commit(plan, {
        writers: [{ ...fakeWriter, write }],
      });

      expect(counts).toEqual({
        entities: {
          synthetic_parent: { created: 5, updated: 0, unchanged: 0 },
        },
        reviews: plan.counts.reviews,
      });

      expect(write.mock.calls.map(([, , args]) => args.input.label)).toEqual([
        'Synthetic person',
        'Synthetic thing',
        'Third',
        'Fourth',
        'Fifth',
      ]);

      const { refs } = await f.state();

      function target(index: number) {
        const key = keyOf(required(plan.writes, index));
        const ref = refs.find(
          (row) =>
            row.sourceId === key.sourceId &&
            row.externalType === key.type &&
            row.externalId === key.id,
        );

        if (ref === undefined) throw new Error('Missing committed reference');
        return ref.entityId;
      }

      expect(required(write.mock.calls, 2)[2].refs).toEqual({
        parent: target(0),
      });
      expect(required(write.mock.calls, 3)[2].refs).toEqual({
        parent: target(2),
      });
      expect(required(write.mock.calls, 4)[2].refs).toEqual({
        parent: target(3),
        other: target(1),
      });

      const events = await f.batches();

      expect(events).toHaveLength(3);
      expect(new Set(events.map((event) => event.xactId)).size).toBe(3);

      const audits = await f.tenant((tx) =>
        tx
          .select({ xactId: audit.xactId, tableName: audit.tableName })
          .from(audit)
          .where(
            and(
              eq(audit.orgId, f.orgId),
              eq(audit.actorPurpose, 'import.commit'),
              inArray(audit.tableName, ['synthetic_parent', 'external_ref']),
            ),
          ),
      );

      expect(audits).toHaveLength(15);

      for (const [index, event] of events.entries()) {
        const created = index === 2 ? 1 : 2;

        expect(event).toMatchObject({
          type: 'import.batch_committed',
          command: 'import.commit_batch',
          source: 'import',
          actorKind: 'system',
          actorId: null,
          actorPurpose: 'import.commit',
          requestId: f.requestId,
          seq: 1,
        });

        expect(event.payload).toEqual({
          runId: f.runId,
          stage: index === 0 ? fakeStage.name : followUp.name,
          created,
          updated: 0,
          unchanged: 0,
        });

        const rows = audits.filter(
          (row) => String(row.xactId) === String(event.xactId),
        );

        expect(
          rows.filter((row) => row.tableName === 'synthetic_parent'),
        ).toHaveLength(created);
        expect(
          rows.filter((row) => row.tableName === 'external_ref'),
        ).toHaveLength(created * 2);
      }
    },
  );

  dbTest(
    'invariant NEW-51-1: replay preserves every entity, key and alias',
    async ({ freshDb }) => {
      const f = await fixture(freshDb);
      const plan = await f.accepted();

      await f.commit(plan);
      const before = await f.state();

      expect(before.parents).toHaveLength(5);
      expect(before.refs).toHaveLength(10);
      expect(new Set(before.refs.map((row) => row.entityId)).size).toBe(5);

      for (const write of plan.writes) {
        const keys = [keyOf(write), ...(write.aliases ?? [])];
        const targets = keys.map((key) => {
          const matches = before.refs.filter(
            (row) =>
              row.sourceId === key.sourceId &&
              row.externalType === key.type &&
              row.externalId === key.id,
          );

          expect(matches).toHaveLength(1);
          const ref = required(matches);
          expect(ref.entityType).toBe('synthetic_parent');
          expect(before.parents.some((row) => row.id === ref.entityId)).toBe(
            true,
          );
          return ref.entityId;
        });

        expect(new Set(targets).size).toBe(1);
      }

      const replay = await f.commit(plan);

      expect(replay.entities).toEqual({
        synthetic_parent: { created: 0, updated: 0, unchanged: 5 },
      });
      expect(await f.state()).toEqual(before);

      const ref = required(before.refs);

      await expect(
        f.tenant((tx) =>
          tx.insert(externalRef).values({
            ...ref,
            id: f.id(),
            entityId: f.id(),
          }),
        ),
      ).rejects.toMatchObject({
        cause: { code: '23505', constraint: 'external_ref_key_idx' },
      });
    },
  );

  dbTest(
    'changed input supplies existingId and updates the original entity',
    async ({ freshDb }) => {
      const f = await fixture(freshDb);
      const plan = await f.accepted();
      await f.commit(plan);

      const before = await f.state();
      const first = required(plan.writes);
      const key = keyOf(first);

      const original = required(
        before.refs.filter(
          (row) => row.externalType === key.type && row.externalId === key.id,
        ),
      );

      const write = vi.fn<typeof fakeWriter.write>((tx, ctx, args) =>
        fakeWriter.write(tx, ctx, args),
      );

      const counts = await f.commit(
        {
          ...plan,
          writes: [{ ...first, input: { label: 'Revised parent' } }],
        },
        { writers: [{ ...fakeWriter, write }] },
      );

      expect(required(write.mock.calls)[2].existingId).toBe(original.entityId);
      expect(counts.entities).toEqual({
        synthetic_parent: { created: 0, updated: 1, unchanged: 0 },
      });

      const after = await f.state();
      expect(after.parents).toHaveLength(5);
      expect(after.refs).toEqual(before.refs);
      expect(after.parents).toContainEqual({
        orgId: f.orgId,
        id: original.entityId,
        personId: SYNTHETIC_ACTOR,
        label: 'Revised parent',
      });
    },
  );

  dbTest(
    'each write resolves ordered, repeated keys and new aliases under share locks',
    async ({ freshDb }) => {
      const f = await fixture(freshDb);
      const plan = await f.accepted();
      const first = required(plan.writes);
      const second = required(plan.writes, 1);
      const child = required(plan.writes, 2);
      // Equal IDs in different namespaces must remain distinct, including
      // punctuation that has a special meaning inside PostgreSQL arrays.
      const id = 'synthetic,{"quoted"}';
      const a = { ...keyOf(first), id };
      const b = { ...keyOf(second), id };
      const alias = { ...a, type: 'fake.alias' };
      const parents = [
        { ...first, key: a, aliases: [alias] },
        { ...second, key: b },
      ];
      const refs = { second: b, alias, first: a, again: b };
      const missing = { ...a, sourceId: f.id() };
      await expectConflict(
        f.commit(
          {
            ...plan,
            writes: [...parents, { ...child, refs: { ...refs, missing } }],
          },
          { batchSize: 3 },
        ),
      );
      expect(await f.state()).toEqual({ parents: [], refs: [] });

      const write = vi.fn<typeof fakeWriter.write>((tx, ctx, args) =>
        fakeWriter.write(tx, ctx, args),
      );
      await f.commit(
        { ...plan, writes: [...parents, { ...child, refs }] },
        { batchSize: 3, writers: [{ ...fakeWriter, write }] },
      );
      const state = await f.state();
      const target = (type: string) =>
        required(state.refs.filter((r) => r.externalType === type)).entityId;
      expect(target(a.type)).not.toBe(target(b.type));
      expect(required(write.mock.calls, 2)[2].refs).toEqual({
        second: target(b.type),
        alias: target(a.type),
        first: target(a.type),
        again: target(b.type),
      });
      // A new command reads the persisted bindings again. A competing
      // transaction cannot change either key while its writer is active.
      const checkLocks: typeof fakeWriter = {
        ...fakeWriter,
        async write(tx, ctx, args) {
          for (const type of [a.type, b.type, alias.type]) {
            await expect(
              f.tenant((other) =>
                other
                  .select({ id: externalRef.id })
                  .from(externalRef)
                  .where(
                    and(
                      eq(externalRef.orgId, f.orgId),
                      eq(externalRef.externalType, type),
                    ),
                  )
                  .for('update', { noWait: true }),
              ),
            ).rejects.toMatchObject({ cause: { code: '55P03' } });
          }
          return fakeWriter.write(tx, ctx, args);
        },
      };
      await f.commit(
        { ...plan, writes: [{ ...child, refs }] },
        { writers: [checkLocks] },
      );
    },
  );

  dbTest(
    'consecutive grid writes reuse locked IDs until a writer can change an alias',
    async ({ freshDb }) => {
      const f = await fixture(freshDb);
      const plan = await f.accepted();
      const parent = required(plan.writes);
      const key = keyOf(parent);
      const alias = required(parent.aliases ?? []);
      const seen: { refs: Record<string, string>; queries: number }[] = [];
      const grid: EntityWriter<unknown> = {
        ...fakeWriter,
        op: 'fake.grid',
        natural: true,
        preservesExternalRefs: true,
        write(tx, _ctx, { refs }) {
          // Count reference queries after the first cell has locked its key.
          const queries = vi.spyOn(tx, 'execute').mock.calls.length;
          seen.push({ refs, queries });
          return Promise.resolve({ id: f.id(), outcome: 'unchanged' });
        },
      };
      const cell = {
        stage: parent.stage,
        op: grid.op,
        input: parent.input,
        key: null,
        refs: { parent: key },
      };
      const mixed = { ...cell, refs: { alias, parent: key, again: alias } };
      await f.commit(
        { ...plan, writes: [parent, cell, mixed, mixed] },
        { writers: [fakeWriter, grid], batchSize: 4 },
      );
      const state = await f.state();
      const { id } = required(state.parents);
      expect(seen).toEqual([
        { refs: { parent: id }, queries: 0 },
        { refs: { alias: id, parent: id, again: id }, queries: 1 },
        { refs: { alias: id, parent: id, again: id }, queries: 1 },
      ]);

      const remove: EntityWriter<unknown> = {
        ...fakeWriter,
        op: 'fake.remove',
        natural: true,
        async write(tx) {
          await tx
            .delete(externalRef)
            .where(
              and(
                eq(externalRef.orgId, f.orgId),
                eq(externalRef.sourceId, alias.sourceId),
                eq(externalRef.externalType, alias.type),
                eq(externalRef.externalId, alias.id),
              ),
            );
          return { id, outcome: 'updated' };
        },
      };
      await expectConflict(
        f.commit(
          { ...plan, writes: [mixed, { ...cell, op: remove.op }, mixed] },
          { writers: [grid, remove], batchSize: 3 },
        ),
      );
      expect(await f.state()).toEqual(state);
      expect(await f.batches()).toHaveLength(1);
    },
  );

  dbTest(
    'a missing reference rolls back its entire batch and permits resume',
    async ({ freshDb }) => {
      const f = await fixture(freshDb);
      const plan = await f.accepted();
      const future = keyOf(required(plan.writes, 4));

      // Write three succeeds inside batch two. Write four refers to write
      // five, so the transaction must roll back write three as well.
      const broken = {
        ...plan,
        writes: plan.writes.map((write, index) =>
          index === 3 ? { ...write, refs: { parent: future } } : write,
        ),
      };

      await expectConflict(f.commit(broken));

      const partial = await f.state();
      expect(partial.parents).toHaveLength(2);
      expect(partial.refs).toHaveLength(4);
      expect(await f.batches()).toHaveLength(1);
      expect(partial.parents.map((row) => row.label).sort()).toEqual([
        'Synthetic person',
        'Synthetic thing',
      ]);

      const resumed = await f.commit(plan);

      expect(resumed.entities).toEqual({
        synthetic_parent: { created: 3, updated: 0, unchanged: 2 },
      });

      const complete = await f.state();
      expect(complete.parents).toHaveLength(5);
      expect(complete.refs).toHaveLength(10);
      expect(complete.parents).toEqual(expect.arrayContaining(partial.parents));
      expect(complete.refs).toEqual(expect.arrayContaining(partial.refs));
      expect(await f.batches()).toHaveLength(4);
    },
  );

  dbTest(
    'a known alias binds a new primary key to the original entity',
    async ({ freshDb }) => {
      const f = await fixture(freshDb);
      const plan = await f.accepted();
      await f.commit(plan);

      const before = await f.state();
      const first = required(plan.writes);
      const oldKey = keyOf(first);

      const result = await f.commit({
        ...plan,
        writes: [
          {
            ...first,
            key: { ...oldKey, id: 'replacement' },
            aliases: [oldKey],
          },
        ],
      });

      expect(result.entities).toEqual({
        synthetic_parent: { created: 0, updated: 0, unchanged: 1 },
      });

      const after = await f.state();
      expect(after.parents).toEqual(before.parents);
      expect(after.refs).toHaveLength(11);

      const bindings = after.refs.filter(
        (row) =>
          row.externalType === oldKey.type &&
          [oldKey.id, 'replacement'].includes(row.externalId),
      );

      expect(bindings).toHaveLength(2);
      expect(new Set(bindings.map((row) => row.entityId)).size).toBe(1);
    },
  );

  dbTest(
    'a key and alias bound to different entities reject the batch',
    async ({ freshDb }) => {
      const f = await fixture(freshDb);
      const plan = await f.accepted();
      await f.commit(plan);

      const before = await f.state();
      const first = required(plan.writes);
      const other = keyOf(required(plan.writes, 1));

      await expectConflict(
        f.commit({
          ...plan,
          writes: [{ ...first, aliases: [other] }],
        }),
      );

      expect(await f.state()).toEqual(before);
      expect(await f.batches()).toHaveLength(3);
    },
  );

  dbTest(
    'pending reviews block the plan and the batch command independently',
    async ({ freshDb }) => {
      const f = await fixture(freshDb);
      const pending = await f.map();

      await expectConflict(f.commit(pending));

      // A caller cannot bypass stored pending items by changing plan counts.
      await expectConflict(
        f.commit({
          ...pending,
          counts: { entities: {}, reviews: {} },
        }),
      );

      await expect(
        runCommand(
          f.deps.pool,
          f.ctx,
          commitBatchCommand,
          f.batchInput(pending),
        ),
      ).rejects.toMatchObject({ code: 'commit_conflict' });

      expect(await f.state()).toEqual({ parents: [], refs: [] });
      expect(await f.batches()).toEqual([]);
    },
  );

  dbTest(
    'invalid writer input rolls back earlier writes in the same batch',
    async ({ freshDb }) => {
      const f = await fixture(freshDb);
      const plan = await f.accepted();

      await expectConflict(
        f.commit({
          ...plan,
          writes: plan.writes.map((write, index) =>
            index === 1 ? { ...write, input: { label: 42 } } : write,
          ),
        }),
      );

      expect(await f.state()).toEqual({ parents: [], refs: [] });
      expect(await f.batches()).toEqual([]);
    },
  );

  dbTest(
    'natural writers reject external keys and aliases before execution',
    async ({ freshDb }) => {
      const f = await fixture(freshDb);
      const plan = await f.accepted();
      const first = required(plan.writes);

      const write = vi.fn<typeof fakeWriter.write>((tx, ctx, args) =>
        fakeWriter.write(tx, ctx, args),
      );

      const natural: EntityWriter<unknown> = {
        ...fakeWriter,
        natural: true,
        write,
      };

      for (const invalid of [first, { ...first, key: null }]) {
        await expectConflict(
          f.commit({ ...plan, writes: [invalid] }, { writers: [natural] }),
        );
      }

      expect(write).not.toHaveBeenCalled();
      expect(await f.batches()).toEqual([]);
    },
  );
});

describe('command authorization and privacy', () => {
  dbTest(
    'both import commands refuse a person with CommandForbidden',
    async ({ freshDb }) => {
      const f = await fixture(freshDb);
      const plan = await f.accepted();
      const before = await f.reviews();

      const ctx: CommandContext = {
        ...f.ctx,
        actor: { kind: 'person', id: SYNTHETIC_ACTOR },
      };

      const mapping = runCommand(f.deps.pool, ctx, recordMappingCommand, {
        runId: f.runId,
        items: [],
      });

      await expect(mapping).rejects.toBeInstanceOf(CommandForbidden);
      await expect(mapping).rejects.toMatchObject({ code: 'forbidden' });

      const batch = runCommand(
        f.deps.pool,
        ctx,
        commitBatchCommand,
        f.batchInput(plan),
      );

      await expect(batch).rejects.toBeInstanceOf(CommandForbidden);
      await expect(batch).rejects.toMatchObject({ code: 'forbidden' });

      expect(await f.reviews()).toEqual(before);
      expect(await f.state()).toEqual({ parents: [], refs: [] });
      expect(await f.batches()).toEqual([]);
    },
  );

  dbTest(
    'commit_batch refuses a live org before invoking its writer',
    async ({ freshDb }) => {
      const f = await fixture(freshDb, 'live');
      const plan = await f.accepted();

      await expect(
        runCommand(f.deps.pool, f.ctx, commitBatchCommand, f.batchInput(plan)),
      ).rejects.toMatchObject({ code: 'org_not_in_evaluation' });

      await expect(f.commit(plan)).rejects.toMatchObject({
        code: 'org_not_in_evaluation',
      });

      expect(await f.state()).toEqual({ parents: [], refs: [] });
      expect(await f.batches()).toEqual([]);
    },
  );

  dbTest(
    'invariant 16: commit_batch refuses time travel through runCommand',
    async ({ freshDb }) => {
      const f = await fixture(freshDb);
      const plan = await f.accepted();

      const result = runCommand(
        f.deps.pool,
        { ...f.ctx, timeTravel: { instant: SYNTHETIC_NOW } },
        commitBatchCommand,
        f.batchInput(plan),
      );

      await expect(result).rejects.toBeInstanceOf(TimeTravelActiveError);
      await expect(result).rejects.toMatchObject({
        code: 'time_travel_active',
      });

      expect(await f.state()).toEqual({ parents: [], refs: [] });
      expect(await f.batches()).toEqual([]);
    },
  );

  dbTest(
    'invariant 10: snapshot and proposal canaries never reach logs, events or batch errors',
    async ({ freshDb }) => {
      const f = await fixture(freshDb);
      const name = canary('person-name');
      const label = canary('thing-label');
      const values = [name, label];

      await f.fetchSnapshot({
        people: [{ ...person, name }],
        things: [{ ...thing, label }],
      });

      const plan = await f.accepted();

      // Establish that both canaries actually crossed the snapshot boundary.
      expect(await f.reviews()).toMatchObject([
        { proposal: { label } },
        { proposal: { name, email: person.email } },
      ]);

      const failure = await expectConflict(
        f.commit({
          ...plan,
          writes: plan.writes.map((write, index) =>
            index === 1 ? { ...write, input: { label: [name, label] } } : write,
          ),
        }),
      );

      expect(await f.state()).toEqual({ parents: [], refs: [] });
      expect(await f.batches()).toEqual([]);

      await f.commit(plan);

      // Confirm that the captured destination received actual log records.
      expect(f.logs.records().length).toBeGreaterThan(0);

      expectNoCanaries(
        [
          f.logs.text(),
          f.logs.records(),
          failure,
          await f.events('import.mapping_recorded'),
          await f.batches(),
        ],
        values,
      );
    },
  );
});

dbTest(
  'a new decision invalidates the plan even before an equal-count remap',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    await f.map();
    await f.saveDecisions();
    const plan = await f.map();
    await f.tenant((tx) =>
      tx
        .update(importDecision)
        .set({ value: false })
        .where(
          and(
            eq(importDecision.orgId, f.orgId),
            eq(importDecision.profileId, f.profileId),
            eq(importDecision.kind, fakeIdentity.kind),
          ),
        ),
    );
    await expectConflict(f.commit(plan));
    const mapped = await f.map([fakeStage], 'job.import.commit');
    expect(mapped.counts).toEqual(plan.counts);
    expect(mapped.reviewRevision).not.toEqual(plan.reviewRevision);
    await expectConflict(f.commit(plan));
    expect(await f.state()).toEqual({ parents: [], refs: [] });
  },
);

dbTest(
  'no-op plans still require the same saved decisions',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    await f.map();
    await f.saveDecisions(false);
    const empty = await f.map();
    expect(empty.writes).toEqual([]);
    await f.commit(empty, { stages: [fakeStage] });
    await f.tenant((tx) =>
      tx
        .update(importDecision)
        .set({ value: true })
        .where(
          and(
            eq(importDecision.orgId, f.orgId),
            eq(importDecision.profileId, f.profileId),
          ),
        ),
    );
    await expectConflict(f.commit(empty, { stages: [fakeStage] }));
    expect(await f.batches()).toEqual([]);
  },
);

dbTest(
  'identity preview replays saved links and keeps personal fields out of logs (invariant 10)',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const name = canary('person-name');
    const address = canary('person-email') + '@example.test';
    await f.fetchSnapshot({
      people: [
        { id: 'a', name, email: address },
        { id: 'b', name, email: address },
        { id: 'c', name: 'Another Singer', email: person.email },
        { id: 'd', name: 'Another Singer', email: person.email },
      ],
      things: [],
    });
    const provider = defineCandidateProvider({
      sourceKind: 'choirgenius',
      recordKind: 'fake.person',
      toCandidate(record, source) {
        const {
          id,
          name: displayName,
          email,
        } = fakeConnector.records['fake.person'].parse(record);
        return {
          key: { sourceId: source.id, type: 'fake.person', id },
          displayName,
          emails: email === address ? [email] : [],
          precedence: 1,
          context: source.label,
        };
      },
    });
    const consumer = defineStage({
      name: 'test.preview',
      after: ['identity'],
      kinds: [],
      run(input) {
        const result = input.prior<IdentityResult>('identity');
        const get = (id: string) =>
          result.clusterOf({ sourceId: f.sourceId, type: 'fake.person', id });
        expect(result.clusters).toHaveLength(2);
        expect(get('a')).toBe(get('b'));
        expect(get('c')).toBe(get('d'));
        expect(get('a')).not.toBe(get('c'));
        return Promise.resolve({ writes: [] });
      },
    });
    const selected = [consumer, identityStage([provider])];
    const initial = await f.map(selected);
    expect(initial.counts.reviews['identity.link']?.pending).toBe(1);
    expect(await f.reviews()).toMatchObject([
      {
        kind: 'identity.email_match',
        proposal: { left: { displayName: name, emails: [address] } },
      },
      { kind: 'identity.link', proposal: { reason: 'name' } },
    ]);
    await f.saveDecisions('same');
    const replay = await f.map(selected);
    expect(replay.counts.reviews['identity.link']).toMatchObject({
      pending: 0,
      decided: 1,
    });
    expect((await f.map(selected)).reviewRevision).toBe(replay.reviewRevision);
    expect(f.logs.records().length).toBeGreaterThan(0);
    expectNoCanaries(
      [
        f.logs.text(),
        f.logs.records(),
        await f.events('import.mapping_recorded'),
      ],
      [name, address],
    );
  },
);
