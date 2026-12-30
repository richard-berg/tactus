import { FixedClock, Temporal, timeContext } from '@tactus/clock';
import {
  commitImportRunCommand,
  defineCommand,
  recordImportDecisionsCommand,
  resetImportDecisionsCommand,
  runCommand,
  setImportRunStatusCommand,
  updateOrgCommand,
  updateOrgPersonCommand,
  type UpdateOrgPersonInput,
  wipeOrgData,
} from '@tactus/commands';
import { systemActor } from '@tactus/commands/system';
import { schema, uuidv7, type KeptRows } from '@tactus/db';
import {
  MondayConfig,
  type ImportDecisionValue,
  type ImportRunCounts,
  type ProfilePreset,
} from '@tactus/domain';
import { createMemoryObjectStore } from '@tactus/object-store/testing';
import type { FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  seedOrgs,
  SYNTHETIC_NOW,
  SYNTHETIC_OPERATOR,
} from '@tactus/test-db/fixtures';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import {
  commitPlan,
  createSnapshotStore,
  runMapping,
  type EntityWriter,
  type MapStage,
  type MappingResult,
} from '../framework/index.ts';
import { createImportRegistry, importFlagsFromEnv } from '../jobs/tasks.ts';
import { peopleStages, peopleWriters } from './index.ts';

/** Shared by the CG tests and the disposable connector's two-source test.
 * The import engine never loads Monday, including its test renderer. */
export async function peopleFixture(
  freshDb: FreshDb,
  workspaceId?: string,
  options:
    | Temporal.Instant
    | {
        firstStartedAt?: Temporal.Instant;
        preset?: ProfilePreset;
        mondayOnly?: boolean;
        stages?: readonly MapStage[];
        writers?: readonly EntityWriter<unknown>[];
      } = {},
) {
  const {
    firstStartedAt = SYNTHETIC_NOW,
    preset = 'generic',
    mondayOnly = false,
    stages = peopleStages,
    writers = peopleWriters,
  } = options instanceof Temporal.Instant
    ? { firstStartedAt: options }
    : options;
  const clock = new FixedClock(SYNTHETIC_NOW);
  const id = () => uuidv7(clock);
  const orgId = ORG_A;
  const profileId = id();
  let runId = id();
  const requestId = id();
  const cgId = id();
  const mondayId = id();
  const config = MondayConfig.parse({ workspaceId: workspaceId ?? '1' });
  const {
    importRun,
    importProfile,
    importSource,
    importReviewItem: item,
  } = schema;
  const migrator = await freshDb.migrator();
  await seedOrgs(migrator);
  const app = await freshDb.app();
  const db = drizzle({ client: app });
  await asTenant(app, orgId, async () => {
    await db.insert(importProfile).values({ orgId, id: profileId, preset });
    const source = { orgId, profileId, connectionStatus: 'untested' } as const;
    if (!mondayOnly)
      await db.insert(importSource).values({
        ...source,
        id: cgId,
        connector: 'choirgenius',
        label: 'Synthetic CG',
        config: {
          baseUrl: 'https://example-choir.choirgenius.com',
          historyFrom: '2019-01-01',
        },
      });
    if (workspaceId)
      await db.insert(importSource).values({
        ...source,
        id: mondayId,
        connector: 'monday',
        label: 'Synthetic Monday',
        config: { workspaceId },
      });
    await seedRun(firstStartedAt);
  });
  async function seedRun(startedAt = clock.now()) {
    await db.insert(importRun).values({
      orgId,
      id: runId,
      profileId,
      startedBy: SYNTHETIC_OPERATOR,
      status: 'mapping',
      mode: 'initial',
      autoCommit: false,
      startedAt,
      progress: { phase: 'mapping', done: 0 },
      counts: { entities: {}, reviews: {} },
    });
  }
  const pool = freshDb.appPool();
  const deps = {
    pool,
    store: createMemoryObjectStore(),
    ...timeContext(clock, null),
  };
  const args = () => ({ orgId, runId, requestId, stages });
  const entityTypes = new Map(
    writers.map(({ op, entityType }) => [op, entityType]),
  );
  async function mappingPass() {
    const [run] = await asTenant(app, orgId, () =>
      db
        .select({ progress: importRun.progress })
        .from(importRun)
        .where(and(eq(importRun.orgId, orgId), eq(importRun.id, runId))),
    );
    if (!run) throw new Error('Missing synthetic import run');
    const { mappingId } = run.progress;
    return mappingId ? { mappingId } : {};
  }
  const imports = createImportRegistry({
    stages,
    flags: importFlagsFromEnv({ TACTUS_MONDAY_IMPORT_ORGS: orgId }),
  });
  const ctx = {
    ...timeContext(clock, null),
    orgId,
    imports,
    requestId,
    actor: { kind: 'person', id: SYNTHETIC_OPERATOR },
    source: 'admin',
  } as const;
  return {
    clock,
    cgId,
    mondayId,
    config,
    get snapshot() {
      return createSnapshotStore(deps.store, orgId, runId);
    },
    map: async (
      purpose: 'job.import.map' | 'job.import.commit' = 'job.import.map',
    ) =>
      runMapping(deps, {
        ...args(),
        purpose,
        entityTypes,
        ...(await mappingPass()),
      }),
    updateOrg: (name: string, timeZone: string) =>
      runCommand(pool, ctx, updateOrgCommand, { name, timeZone }),
    updatePerson: (input: UpdateOrgPersonInput) =>
      runCommand(pool, ctx, updateOrgPersonCommand, input),
    beginCommit: () => runCommand(pool, ctx, commitImportRunCommand, { runId }),
    async nextRun(counts: ImportRunCounts) {
      await runCommand(
        pool,
        { ...ctx, actor: systemActor('job.import.commit'), source: 'system' },
        setImportRunStatusCommand,
        { runId, to: 'committed', counts },
      );
      runId = id();
      await asTenant(app, orgId, seedRun);
    },
    commit: (plan: MappingResult) =>
      commitPlan(deps, {
        ...args(),
        writers,
        plan,
        batchSize: 50,
      }),
    review: async () =>
      runCommand(
        pool,
        { ...ctx, actor: systemActor('job.import.map'), source: 'system' },
        setImportRunStatusCommand,
        { runId, to: 'awaiting_review', ...(await mappingPass()) },
      ),
    items: () =>
      asTenant(app, orgId, () =>
        db
          .select()
          .from(item)
          .where(and(eq(item.orgId, orgId), eq(item.runId, runId)))
          .orderBy(item.kind, item.subjectKey),
      ),
    save: (decisions: { reviewItemId: string; value: ImportDecisionValue }[]) =>
      runCommand(pool, ctx, recordImportDecisionsCommand, { runId, decisions }),
    reset: (reviewItemIds: string[]) =>
      runCommand(pool, ctx, resetImportDecisionsCommand, {
        runId,
        reviewItemIds,
      }),
    wipe: (keepRows: KeptRows = {}) =>
      runCommand(
        pool,
        ctx,
        defineCommand({
          type: 'synthetic.wipe',
          scope: 'org',
          wipeIsolation: true,
          input: commitImportRunCommand.input,
          authorize: (tx, ctx, input) =>
            commitImportRunCommand.authorize(tx, ctx, input),
          async handler(tx) {
            await wipeOrgData(tx, orgId, { keepRows });
            await tx.emit({
              type: 'org_settings.updated',
              changed: ['help_position_id'],
            });
          },
        }),
        { runId },
      ),
  };
}
