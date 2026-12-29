// Image argument from /app: apps/api/dist/bin/verify-restore.js [--schema-only]
import { isDeepStrictEqual } from 'node:util';
import { SystemClock, type Clock } from '@tactus/clock';
import {
  AUDIT_TABLES,
  checkAuditCoverage,
  checkRlsCoverage,
  checkRolePosture,
  ORG_ID,
  schema,
  sensitiveColumns,
  setSessionContext,
  tableKind,
  uuidv7,
} from '@tactus/db';
import {
  createLogger,
  REDACTED,
  redactionPolicy,
  type Logger,
} from '@tactus/observability';
import { getTableName } from 'drizzle-orm';
import { escapeIdentifier, type Client, type ClientBase } from 'pg';
import { z } from 'zod';
import { databaseConnector, readDatabaseUrl } from './database.ts';

interface Verification {
  source: ClientBase;
  restored: ClientBase;
  logger: Logger;
  schemaOnly: boolean;
  clock?: Clock;
}

// A catalog identifier or coverage diagnostic can contain arbitrary data. Only
// print names from the application schema or the fixed migration journal.
const knownTables = new Map<string, boolean>(
  Object.values(schema).map((table) => [
    getTableName(table),
    tableKind(table) === 'tenant',
  ]),
);

interface Table {
  name: string;
  tenant: boolean;
  rls: boolean;
  unsupported: boolean;
}

// ONLY counts one physical table. A child outside public could otherwise
// disappear from the comparison. The journal must also stand alone.
const ordinaryTable = `c.relkind = 'r' and not c.relispartition and not exists (
  select from pg_inherits i where i.inhparent = c.oid or i.inhrelid = c.oid
)`;

async function inventory(client: ClientBase) {
  // Match checkRlsCoverage's org_id convention, including on older schemas.
  // A restrictive policy can hide rows even with the correct tenant policy.
  // Compare audit counts last so an audited deletion reports the affected table.
  const { rows } = await client.query<Table>(
    `select c.relname as name, c.relrowsecurity or c.relforcerowsecurity as rls,
       exists (select from pg_attribute a where a.attrelid = c.oid
               and a.attname = $1 and a.attnum > 0 and not a.attisdropped) as tenant,
       not (${ordinaryTable}) or exists (
         select from pg_policy p where p.polrelid = c.oid
           and not p.polpermissive and p.polcmd in ('*', 'r')
       ) as unsupported
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and (c.relkind in ('r', 'p', 'f') or c.relname = 'org')
     order by c.relname = any($2::name[]), c.relname collate "C"`,
    [ORG_ID, Object.values(AUDIT_TABLES)],
  );
  return rows;
}

async function journal(client: ClientBase) {
  // checkRlsCoverage only inspects public tenant tables. Validate visibility
  // before reading the journal, including in schema-only mode.
  const visible = await client.query(
    `select 1 from pg_class c
     where c.oid = to_regclass('drizzle.__drizzle_migrations')
       and ${ordinaryTable} and not c.relrowsecurity and not c.relforcerowsecurity`,
  );
  if (!visible.rowCount) return undefined;
  return (
    await client.query<{ hash: string; created_at: string }>(
      'select hash, created_at from drizzle.__drizzle_migrations order by created_at, hash collate "C"',
    )
  ).rows;
}

async function orgIds(client: ClientBase) {
  const { rows } = await client.query<{ id: string }>(
    'select id from public.org order by id',
  );
  return rows.map(({ id }) => id);
}

async function count(client: ClientBase, table: string, orgId: string | null) {
  const sql = `select count(*) from only public.${escapeIdentifier(table)}`;
  const { rows } = await client.query<{ count: string }>(
    orgId === null ? sql : `${sql} where org_id = $1`,
    orgId === null ? [] : [orgId],
  );
  const value = Number(rows[0]?.count);
  if (!Number.isSafeInteger(value)) throw new Error('invalid row count');
  return value;
}

async function snapshot<T>(client: ClientBase, read: () => Promise<T>) {
  // A nested BEGIN would leave the caller's isolation and write access in
  // effect, and our ROLLBACK would discard their work.
  if (client.getTransactionStatus() !== 'I')
    throw new Error('restore client is not idle');
  await client.query('begin isolation level repeatable read read only');
  try {
    await client.query('set local search_path = pg_catalog, public');
    return await read();
  } finally {
    await client.query('rollback');
  }
}

async function database(client: ClientBase) {
  const { rows } = await client.query<{ name: string }>(
    'select current_database() as name where session_user = current_user',
  );
  if (!rows[0]) throw new Error('unexpected login');
  return rows[0].name;
}

function mismatch(name: string, source: number, restored: number) {
  const table =
    knownTables.has(name) || name === 'drizzle.__drizzle_migrations'
      ? name
      : REDACTED;
  return {
    failure: 'restore mismatch' as const,
    fields: { table, source, restored },
  };
}

async function compare(
  { source, restored, schemaOnly }: Verification,
  clock: Clock,
) {
  if ((await database(source)) === (await database(restored)))
    throw new Error('identical restore databases');

  const posture = (client: ClientBase) => checkRolePosture(client, 'migrator');
  for (const [check, failure] of [
    [posture, 'restore migrator posture failed'],
    [checkRlsCoverage, 'restore RLS coverage failed'],
    [checkAuditCoverage, 'restore audit coverage failed'],
  ] as const) {
    const left = await check(source);
    const right = await check(restored);
    if (left.length || right.length)
      return {
        failure,
        fields: { source: left.length, restored: right.length },
      };
  }

  const before = await journal(source);
  const after = await journal(restored);
  if (!before || !after)
    return {
      failure: 'restore migration journal check failed' as const,
      fields: { source: before ? 0 : 1, restored: after ? 0 : 1 },
    };
  if (!isDeepStrictEqual(before, after))
    return mismatch(
      'drizzle.__drizzle_migrations',
      before.length,
      after.length,
    );

  const tables = await inventory(source);
  const copies = await inventory(restored);
  if (
    !isDeepStrictEqual(tables, copies) ||
    tables.some(
      (table) =>
        table.unsupported ||
        table.tenant !== table.rls ||
        (knownTables.has(table.name) &&
          knownTables.get(table.name) !== table.tenant),
    )
  ) {
    return {
      failure: 'restore table inventory failed' as const,
      fields: { source: tables.length, restored: copies.length },
    };
  }
  if (schemaOnly) return { tables: 0, rows: 0, skipped: tables.length };

  const hasOrg = tables.some(({ name }) => name === 'org');
  const ids = hasOrg ? await orgIds(source) : [];
  const otherIds = hasOrg ? await orgIds(restored) : [];
  if (!isDeepStrictEqual(ids, otherIds))
    return mismatch('org', ids.length, otherIds.length);
  // An existing but empty root gives us no tenant context in which to
  // verify any rows. Only databases predating org can skip these counts.
  if (
    hasOrg &&
    (!z.array(z.uuid()).min(1).safeParse(ids).success ||
      new Set(ids).size !== ids.length)
  )
    return {
      failure: 'restore org enumeration failed' as const,
      fields: { source: ids.length, restored: otherIds.length },
    };

  const requestId = uuidv7(clock);
  let rows = 0;
  for (const orgId of [null, ...ids]) {
    if (orgId !== null) {
      for (const client of [source, restored]) {
        // Read-only verification has no command authority or system actor.
        await setSessionContext(client, {
          orgId,
          actor: { kind: 'anonymous' },
          requestId,
          now: clock.now(),
        });
        const tenant = await client.query(
          'select 1 where public.tactus_org_id() = $1',
          [orgId],
        );
        if (!tenant.rowCount) throw new Error('invalid tenant context');
      }
    }
    for (const table of tables) {
      if (table.tenant !== (orgId !== null)) continue;
      const left = await count(source, table.name, orgId);
      const right = await count(restored, table.name, orgId);
      if (left !== right) return mismatch(table.name, left, right);
      rows += left;
      if (!Number.isSafeInteger(rows)) throw new Error('invalid row total');
    }
  }
  const skipped = hasOrg ? 0 : tables.filter((table) => table.tenant).length;
  return { tables: tables.length - skipped, rows, skipped };
}

/** Takes two idle, dedicated migrator clients. The caller owns both connections. */
export async function runVerifyRestore(deps: Verification): Promise<0 | 1> {
  const { source, restored, logger, clock = new SystemClock() } = deps;
  try {
    if (source === restored) throw new Error('identical restore clients');
    const result = await snapshot(source, () =>
      snapshot(restored, () => compare(deps, clock)),
    );
    if (result.failure) {
      logger.error(result.fields, result.failure);
      return 1;
    }
    logger.info(result, 'restore verified');
    return 0;
  } catch {
    logger.error('restore verification failed');
    return 1;
  }
}

interface Cli {
  env: NodeJS.ProcessEnv;
  args: readonly string[];
  logger: Logger;
  clock: Clock;
  connect: (url: string) => Promise<Client>;
}

export async function runVerifyRestoreCli({
  env,
  args,
  logger,
  clock,
  connect,
}: Cli): Promise<0 | 1> {
  const source = readDatabaseUrl(env, 'SOURCE_DATABASE_URL', 'migrator');
  const restored = readDatabaseUrl(env, 'DATABASE_URL', 'migrator');
  // Until a hosted staging drill has an independently authorized allowlist,
  // restrict both URLs to a single loopback server and pin one exact target.
  const local = (value: string) => {
    const url = new URL(value);
    return url.hostname === '127.0.0.1' && !url.search;
  };
  if (
    (args.length > 0 && (args.length !== 1 || args[0] !== '--schema-only')) ||
    Object.keys(env).some((key) => key.startsWith('PG')) ||
    'rule' in source ||
    'rule' in restored ||
    !local(source.connectionString) ||
    !local(restored.connectionString) ||
    source.port !== restored.port ||
    source.database === restored.database ||
    env['RESTORE_DRILL_TARGET'] !==
      `127.0.0.1:${restored.port}/${restored.database}`
  ) {
    logger.error('invalid restore configuration');
    return 1;
  }

  try {
    const left = await connect(source.connectionString);
    try {
      const right = await connect(restored.connectionString);
      try {
        return await runVerifyRestore({
          source: left,
          restored: right,
          logger,
          clock,
          schemaOnly: args.length === 1,
        });
      } finally {
        await right.end();
      }
    } finally {
      await left.end();
    }
  } catch {
    logger.error('restore connection failed');
    return 1;
  }
}

if (import.meta.main) {
  const clock = new SystemClock();
  const logger = createLogger({
    clock,
    policy: redactionPolicy(sensitiveColumns(schema)),
  });
  process.exitCode = await runVerifyRestoreCli({
    env: process.env,
    args: process.argv.slice(2),
    clock,
    logger,
    connect: databaseConnector(logger),
  });
}
