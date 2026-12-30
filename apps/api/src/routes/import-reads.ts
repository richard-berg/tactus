import { CommandNotFound, type ImportRegistry } from '@tactus/commands';
import {
  importReviewRevision,
  importRunRequiresWipe,
  schema,
  type DbExecutor,
} from '@tactus/db';
import type {
  ImportReviewClustersQuery,
  ImportReviewQuery,
  ImportRunsQuery,
} from '@tactus/domain';
import { and, desc, eq, gt, inArray, lt, or, sql } from 'drizzle-orm';
import type { z } from 'zod';

const {
  importProfile: profile,
  importSource: source,
  importRun: run,
  importDecision: decision,
  importReviewItem: item,
  importReviewCluster: cluster,
} = schema;

export function firstRow<T>(rows: readonly T[]) {
  const [row] = rows;
  if (!row) throw new CommandNotFound();
  return row;
}

export async function readProfile(db: DbExecutor, orgId: string) {
  return firstRow(
    await db
      .select({ id: profile.id, preset: profile.preset })
      .from(profile)
      .where(eq(profile.orgId, orgId)),
  );
}

const sourceTarget = (orgId: string, sourceId: string) =>
  and(eq(source.orgId, orgId), eq(source.id, sourceId));

export async function sourceConnector(
  db: DbExecutor,
  orgId: string,
  sourceId: string,
) {
  return firstRow(
    await db
      .select({ connector: source.connector })
      .from(source)
      .where(sourceTarget(orgId, sourceId)),
  ).connector;
}

export async function credentialTarget(
  db: DbExecutor,
  orgId: string,
  sourceId: string,
) {
  return firstRow(
    await db
      .select({
        connector: source.connector,
        config: source.config,
        secretRef: source.secretRef,
      })
      .from(source)
      .where(sourceTarget(orgId, sourceId)),
  );
}

export async function lockCurrentSecretRef(
  db: DbExecutor,
  orgId: string,
  sourceId: string,
) {
  const [row] = await db
    .select({ secretRef: source.secretRef })
    .from(source)
    .where(sourceTarget(orgId, sourceId))
    .for('update');
  // A concurrent deletion also detaches the secret.
  return row?.secretRef ?? null;
}

export async function readSources(
  db: DbExecutor,
  orgId: string,
  registry: ImportRegistry,
  sourceId?: string,
) {
  // Only Postgres needs the ref to answer this query.
  const rows = await db
    .select({
      id: source.id,
      connector: source.connector,
      label: source.label,
      config: source.config,
      hasCredentials: sql<boolean>`${source.secretRef} IS NOT NULL`,
      connectionStatus: source.connectionStatus,
      connectionCheckedAt: source.connectionCheckedAt,
      lastFetchedAt: source.lastFetchedAt,
    })
    .from(source)
    .where(
      and(
        eq(source.orgId, orgId),
        sourceId ? eq(source.id, sourceId) : undefined,
      ),
    )
    .orderBy(source.connector);
  return rows.map((row) => ({
    ...row,
    connectionCheckedAt: row.connectionCheckedAt?.toString() ?? null,
    lastFetchedAt: row.lastFetchedAt?.toString() ?? null,
    connectorEnabled: registry.connectorEnabled(orgId, row.connector),
  }));
}

const summary = {
  id: run.id,
  status: run.status,
  mode: run.mode,
  autoCommit: run.autoCommit,
  wipe: run.wipe,
  wipedAt: run.wipedAt,
  startedAt: run.startedAt,
  finishedAt: run.finishedAt,
  errorCode: run.errorCode,
};

function timestamps<
  T extends Pick<
    typeof run.$inferSelect,
    'startedAt' | 'finishedAt' | 'wipedAt'
  >,
>({ startedAt, finishedAt, wipedAt, ...fields }: T) {
  return {
    ...fields,
    startedAt: startedAt.toString(),
    finishedAt: finishedAt?.toString() ?? null,
    wipedAt: wipedAt?.toString() ?? null,
  };
}

const runTarget = (orgId: string, runId: string) =>
  and(eq(run.orgId, orgId), eq(run.id, runId));

export async function readRun(db: DbExecutor, orgId: string, runId: string) {
  const rows = await db
    .select({
      ...summary,
      progress: run.progress,
      counts: run.counts,
      requiresWipe: importRunRequiresWipe(db),
    })
    .from(run)
    .where(runTarget(orgId, runId));
  return timestamps(firstRow(rows));
}

function page<T extends { id: string }>(rows: T[], limit: number) {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return { items, nextCursor: rows.length > limit && last ? last.id : null };
}

export async function readRuns(
  db: DbExecutor,
  orgId: string,
  { cursor, limit }: z.output<typeof ImportRunsQuery>,
) {
  // UUIDv7 has random low bits. Use the exact stored start time first, including microseconds.
  const anchor =
    cursor &&
    firstRow(
      await db
        .select({ startedAt: run.startedAt })
        .from(run)
        .where(runTarget(orgId, cursor)),
    );
  const rows = await db
    .select({ ...summary, requiresWipe: importRunRequiresWipe(db) })
    .from(run)
    .where(
      and(
        eq(run.orgId, orgId),
        cursor && anchor
          ? or(
              lt(run.startedAt, anchor.startedAt),
              and(eq(run.startedAt, anchor.startedAt), lt(run.id, cursor)),
            )
          : undefined,
      ),
    )
    .orderBy(desc(run.startedAt), desc(run.id))
    .limit(limit + 1);
  return page(rows.map(timestamps), limit);
}

const itemsFor = (orgId: string, runId: string) =>
  and(eq(item.orgId, orgId), eq(item.runId, runId));

// Resolve body references before the command can disclose the run's state.
// The command rechecks the IDs under its lock to cover a concurrent remap.
export async function checkReviewIds(
  db: DbExecutor,
  orgId: string,
  runId: string,
  ids: string[],
  sourceIds: string[] = [],
) {
  const rows = await db
    .select({ id: item.id })
    .from(item)
    .where(and(itemsFor(orgId, runId), inArray(item.id, ids)));
  if (rows.length !== new Set(ids).size) throw new CommandNotFound();
  if (sourceIds.length) {
    const unique = new Set(sourceIds.map((id) => id.toLowerCase()));
    const sources = await db
      .select({ id: source.id })
      .from(source)
      .where(and(eq(source.orgId, orgId), inArray(source.id, [...unique])));
    if (sources.length !== unique.size) throw new CommandNotFound();
  }
}

export async function readReviewClusters(
  db: DbExecutor,
  orgId: string,
  runId: string,
  { cursor, limit }: z.output<typeof ImportReviewClustersQuery>,
) {
  const scope = and(eq(cluster.orgId, orgId), eq(cluster.runId, runId));
  if (cursor) {
    firstRow(
      await db
        .select({ id: cluster.id })
        .from(cluster)
        .where(and(scope, eq(cluster.id, cursor))),
    );
  } else {
    firstRow(
      await db.select({ id: run.id }).from(run).where(runTarget(orgId, runId)),
    );
  }
  const rows = await db
    .select({
      id: cluster.id,
      clusterRevision: cluster.clusterRevision,
      preview: cluster.preview,
    })
    .from(cluster)
    .where(and(scope, cursor ? gt(cluster.id, cursor) : undefined))
    .orderBy(cluster.id)
    .limit(limit + 1);
  return page(
    rows.map(({ id, clusterRevision, preview }) => ({
      ...preview,
      id,
      clusterRevision,
    })),
    limit,
  );
}

export async function readReviews(
  db: DbExecutor,
  orgId: string,
  runId: string,
  { cursor, limit, kind, status }: z.output<typeof ImportReviewQuery>,
) {
  const { profileId, runStatus } = firstRow(
    await db
      .select({ profileId: run.profileId, runStatus: run.status })
      .from(run)
      .where(runTarget(orgId, runId)),
  );
  const scope = itemsFor(orgId, runId);
  const anchor =
    cursor &&
    firstRow(
      await db
        .select({ sortKey: item.sortKey })
        .from(item)
        .where(and(scope, eq(item.id, cursor))),
    );
  const rows = await db
    .select({
      id: item.id,
      kind: item.kind,
      blocking: item.blocking,
      status: item.status,
      proposal: item.proposal,
      defaultValue: item.defaultValue,
      decidedValue: decision.value,
      hasDecision: sql<boolean>`${decision.id} IS NOT NULL`,
      changedSinceDecision: sql<boolean>`COALESCE(${decision.fingerprint} <> ${item.fingerprint}, false)`,
    })
    .from(item)
    .leftJoin(
      decision,
      and(
        eq(decision.orgId, orgId),
        eq(decision.profileId, profileId),
        eq(decision.kind, item.kind),
        eq(decision.subjectKey, item.subjectKey),
      ),
    )
    .where(
      and(
        scope,
        kind ? eq(item.kind, kind) : undefined,
        status ? eq(item.status, status) : undefined,
        cursor && anchor
          ? or(
              gt(item.sortKey, anchor.sortKey),
              and(eq(item.sortKey, anchor.sortKey), gt(item.id, cursor)),
            )
          : undefined,
      ),
    )
    .orderBy(item.sortKey, item.id)
    .limit(limit + 1);
  const result = page(
    rows.map(
      ({ hasDecision, decidedValue, proposal, defaultValue, ...row }) => ({
        ...row,
        proposal: { kind: row.kind, value: proposal },
        defaultValue: { kind: row.kind, value: defaultValue },
        ...(row.status === 'decided' && hasDecision && !row.changedSinceDecision
          ? { decidedValue: { kind: row.kind, value: decidedValue } }
          : {}),
      }),
    ),
    limit,
  );
  // orgRead takes one repeatable-read snapshot for the items and their pass.
  return {
    ...result,
    reviewRevision:
      runStatus === 'awaiting_review'
        ? await importReviewRevision(db, orgId, runId)
        : null,
  };
}
