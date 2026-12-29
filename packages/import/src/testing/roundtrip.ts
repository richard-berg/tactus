import { FixedClock, timeContext } from '@tactus/clock';
import {
  commitImportRunCommand,
  createImportSourceCommand,
  createOrgCommand,
  createOrgPersonCommand,
  ensureImportProfileCommand,
  grantRoleCommand,
  linkOrgPersonCommand,
  recordImportDecisionsCommand,
  runCommand,
  setImportSourceSecretCommand,
  startImportRunCommand,
} from '@tactus/commands';
import {
  type AnyTenantTable,
  countedAttendance,
  schema,
  sensitiveColumns,
  uuidv7,
} from '@tactus/db';
import type { RecordImportDecisionsInput } from '@tactus/domain';
import { createMemoryObjectStore } from '@tactus/object-store/testing';
import { createLogger, redactionPolicy } from '@tactus/observability';
import { captureLogs } from '@tactus/observability/testing';
import { createMemorySecrets } from '@tactus/secrets/testing';
import type { SyntheticOrg } from '@tactus/synthetic';
import type { FreshDb } from '@tactus/test-db';
import {
  asTenant,
  PERSON_LINKED,
  seedOrgs,
  SYNTHETIC_OPERATOR,
} from '@tactus/test-db/fixtures';
import { and, count, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import {
  createImportRegistry,
  importFlagsFromEnv,
  importMapping,
  type GuardedHttp,
} from '../index.ts';
import { createImportWorker } from '../jobs/index.ts';
import type { RegisteredConnector } from '../jobs/tasks.ts';
import { importJobDrain } from './jobs.ts';

export type ReviewItem = typeof schema.importReviewItem.$inferSelect;
export type DecisionInput = RecordImportDecisionsInput['decisions'][number];

interface FakeSource {
  connector: RegisteredConnector;
  config: unknown;
  credentials: unknown;
  http: GuardedHttp;
  origin: string;
}

/** The disposable connector's tests supply the two fake HTTP sites. The worker
 * runs every registered stage, using the actual queue, commands and writers. */
export async function roundTripFixture(
  freshDb: FreshDb,
  org: SyntheticOrg,
  sources: FakeSource[],
) {
  const migrator = await freshDb.migrator();
  await seedOrgs(migrator);
  const pool = freshDb.appPool();
  const app = await freshDb.app();
  const clock = new FixedClock(org.anchor);
  const logs = captureLogs();
  const logger = createLogger({
    clock,
    policy: redactionPolicy(sensitiveColumns(schema)),
    destination: logs.destination,
  });
  const objects = createMemoryObjectStore();
  const secrets = createMemorySecrets();
  const { orgId } = org;
  const registration = {
    ...importMapping,
    connectors: sources.map((source) => source.connector),
    flags: importFlagsFromEnv({ TACTUS_MONDAY_IMPORT_ORGS: orgId }),
  };
  const ctx = {
    ...timeContext(clock, null),
    orgId,
    imports: createImportRegistry(registration),
    actor: { kind: 'person', id: SYNTHETIC_OPERATOR },
    source: 'admin',
    requestId: uuidv7(clock),
  } as const;
  const [tenant] = org.rows.org;
  if (!tenant) throw new Error('Missing synthetic tenant');
  await runCommand(pool, { ...ctx, orgId: null }, createOrgCommand, tenant);
  // Keep a login independent of both import sources through the replay wipe.
  const { orgPersonId } = await runCommand(pool, ctx, createOrgPersonCommand, {
    givenName: 'Synthetic admin',
  });
  await runCommand(pool, ctx, linkOrgPersonCommand, {
    orgPersonId,
    personId: PERSON_LINKED,
    sharedFields: [],
  });
  const { roleAssignmentId } = await runCommand(pool, ctx, grantRoleCommand, {
    orgPersonId,
    role: 'org_admin',
  });
  if (!roleAssignmentId) throw new Error('Missing synthetic admin grant');
  await runCommand(pool, ctx, ensureImportProfileCommand, {
    preset: 'cantori',
  });
  for (const { connector, config, credentials } of sources) {
    const { sourceId } = await runCommand(
      pool,
      ctx,
      createImportSourceCommand,
      {
        connector: connector.kind,
        label: connector.kind,
        config,
      },
    );
    const secretRef = await secrets.writer.put({
      orgId,
      name: 'import-' + sourceId,
      value: JSON.stringify(credentials),
    });
    await runCommand(pool, ctx, setImportSourceSecretCommand, {
      sourceId,
      secretRef,
    });
  }
  const handlers = createImportWorker({
    ...registration,
    pool,
    clock,
    logger,
    objects,
    secrets: secrets.reader,
    http: () => ({
      fetch(url, init) {
        if (url instanceof Request || !init?.signal)
          throw new Error('Unexpected synthetic request');
        const origin = new URL(url).origin;
        const source = sources.find((s) => s.origin === origin);
        if (!source) throw new Error('Unexpected synthetic origin');
        return source.http.fetch(url, { ...init, signal: init.signal });
      },
    }),
  });
  const drain = importJobDrain(freshDb, migrator, {
    pool,
    clock,
    log: logger,
    taskHandlers: handlers,
    cronHandlers: [],
  });
  const db = drizzle({ client: app });
  await drain(); // Connection checks enqueued by setImportSourceSecret.
  const { importRun, importReviewItem: item, domainEvent } = schema;
  async function result(runId: string) {
    await drain();
    return asTenant(
      app,
      orgId,
      async () => {
        const [run] = await db
          .select()
          .from(importRun)
          .where(and(eq(importRun.orgId, orgId), eq(importRun.id, runId)));
        if (!run) throw new Error('Missing synthetic run');
        const items = await db
          .select()
          .from(item)
          .where(and(eq(item.orgId, orgId), eq(item.runId, runId)));
        const events = await db
          .select({ type: domainEvent.type, n: count() })
          .from(domainEvent)
          .where(
            and(
              eq(domainEvent.orgId, orgId),
              eq(domainEvent.source, 'import'),
              eq(domainEvent.actorKind, 'system'),
            ),
          )
          .groupBy(domainEvent.type);
        return {
          run,
          items,
          events: Object.fromEntries(events.map(({ type, n }) => [type, n])),
        };
      },
      org.anchor,
    );
  }
  return {
    pool,
    admin: { orgPersonId, roleAssignmentId },
    logs,
    objects,
    retry: result,
    async start(replay = false) {
      const { runId } = await runCommand(
        pool,
        ctx,
        startImportRunCommand,
        replay
          ? {
              mode: 'replay',
              autoCommit: true,
              confirmSlug: tenant.slug,
              wipe: true,
            }
          : { mode: 'initial', autoCommit: false },
      );
      return result(runId);
    },
    async decide(runId: string, decisions: DecisionInput[]) {
      await runCommand(pool, ctx, recordImportDecisionsCommand, {
        runId,
        decisions,
      });
      return result(runId);
    },
    async commit(runId: string) {
      await runCommand(pool, ctx, commitImportRunCommand, { runId });
      return result(runId);
    },
  };
}

// Read each tenant table once. The actual score comes from the production SQL
// builder, independently of the JS absencePoints calculation in the test.
export async function importedRows(
  pool: ReturnType<FreshDb['appPool']>,
  orgId: string,
) {
  const client = await pool.connect();
  try {
    const db = drizzle({ client });
    return await asTenant(client, orgId, async () => {
      function read<T extends AnyTenantTable>(
        table: T,
      ): Promise<T['$inferSelect'][]>;
      async function read(table: AnyTenantTable) {
        return await db.select().from(table).where(eq(table.orgId, orgId));
      }
      const { importSource, externalRef, rsvp, attendance } = schema;
      const { rows: scores } = await db.execute<{
        person: string;
        production: string;
        points: string;
      }>(sql`
        select a.org_person_id as person, e.production_id as production, sum(a.absence_points)::text as points
        from ${countedAttendance({ orgId: sql`${orgId}` })} a
        join ${schema.event} e on e.org_id=${orgId} and e.id=a.event_id
        group by a.org_person_id,e.production_id
      `);
      return {
        scores,
        // The shared calendar and ensemble use the first source in the
        // mapping pass's ID order. Never read source configuration or secrets.
        sources: await db
          .select({ id: importSource.id, connector: importSource.connector })
          .from(importSource)
          .where(eq(importSource.orgId, orgId))
          .orderBy(importSource.id),
        refs: await db
          .select({
            sourceId: externalRef.sourceId,
            externalType: externalRef.externalType,
            externalId: externalRef.externalId,
            entityType: externalRef.entityType,
            entityId: externalRef.entityId,
          })
          .from(externalRef)
          .where(eq(externalRef.orgId, orgId)),
        people: await read(schema.orgPerson),
        roles: await read(schema.roleAssignment),
        ensembles: await read(schema.ensemble),
        seasons: await read(schema.season),
        sections: await read(schema.section),
        assignments: await read(schema.sectionAssignment),
        groups: await read(schema.personGroup),
        memberships: await read(schema.groupMembership),
        positions: await read(schema.position),
        holders: await read(schema.positionHolder),
        productions: await read(schema.production),
        events: await read(schema.event),
        types: await read(schema.eventType),
        roster: await read(schema.rosterEntry),
        overrides: await read(schema.rosterEventOverride),
        states: await read(schema.rosterStateDef),
        answers: await db
          .select({
            orgPersonId: rsvp.orgPersonId,
            eventId: rsvp.eventId,
            value: rsvp.value,
            source: rsvp.source,
          })
          .from(rsvp)
          .where(eq(rsvp.orgId, orgId)),
        marks: await db
          .select({
            orgPersonId: attendance.orgPersonId,
            eventId: attendance.eventId,
            attendanceValueDefId: attendance.attendanceValueDefId,
            source: attendance.source,
          })
          .from(attendance)
          .where(eq(attendance.orgId, orgId)),
        values: await read(schema.attendanceValueDef),
        auditions: await read(schema.audition),
        stages: await read(schema.auditionStageDef),
        settings: await read(schema.orgSettings),
      };
    });
  } finally {
    client.release();
  }
}
