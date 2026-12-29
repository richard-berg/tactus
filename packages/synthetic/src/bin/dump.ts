import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { link, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { syntheticOrgsOnly } from '@tactus/db';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Client, type Pool } from 'pg';
import { z } from 'zod';
import { checkDatabase, SeedRefused } from './guard.ts';
import type { SeedOptions } from './options.ts';

// The whole tiny plan, pinned by participation.test.ts. Update together.
export const GENERATOR_VERSION =
  '5b577b96ea6dc06f9bc78e4eedfce846f06594f2330f6f6430ec6709cc6190cc';

export type ExportArchive = (
  env: Record<string, string>,
  args: string[],
  file: string,
) => Promise<void>;

const exportArchive: ExportArchive = async (env, args, file) => {
  const child = spawn('pg_dump', args, {
    env: {
      PATH: process.env['PATH'],
      SystemRoot: process.env['SystemRoot'],
      ...env,
    },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const exited = new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error('Archive failed'));
    });
  });
  try {
    await Promise.all([
      exited,
      pipeline(
        child.stdout,
        createWriteStream(file, { flags: 'wx', mode: 0o600 }),
      ),
    ]);
  } finally {
    if (child.exitCode === null) child.kill();
  }
};

const identity = z.object({ pid: z.number(), token: z.uuid() });
const permission = z.object({ allowed: z.literal(true) });
const metadata = z.object({
  snapshot: z.string().regex(/^[A-F0-9]+-[A-F0-9]+-[0-9]+$/i),
  head: z.string().regex(/^[a-f0-9]{64}$/),
});

/** Compare two live sessions, not just their URL strings. The tag is local to the app transaction. */
async function withAdmin<T>(
  pool: Pool,
  admin: URL,
  work: (client: Client) => Promise<T>,
): Promise<T> {
  const client = new Client({
    connectionString: admin.href,
    connectionTimeoutMillis: 10000,
  });
  client.on('error', () => undefined);
  try {
    await client.connect();
    return await drizzle(pool).transaction(async (app) => {
      await checkDatabase(app);
      const marker = identity.parse(
        (
          await app.execute(sql`
        select pg_backend_pid() as pid, set_config('application_name', gen_random_uuid()::text, true) as token
      `)
        ).rows[0],
      );
      await client.query('begin isolation level repeatable read, read only');
      const db = drizzle({ client });
      const check = await db.execute(sql`
        select current_setting('is_superuser')='on'
          and exists(select 1 from pg_stat_activity where pid=${marker.pid}
            and application_name=${marker.token} and datname=current_database() and usename='tactus_app')
          and ${syntheticOrgsOnly()} as allowed
      `);
      if (!permission.safeParse(check.rows[0]).success) throw new SeedRefused();
      return work(client);
    });
  } finally {
    // Closing the read-only transaction also releases any exported snapshot.
    await client.end();
  }
}

/** Export only the exact repeatable-read snapshot that passed the guard. */
export async function archiveTarget(
  pool: Pool,
  app: URL,
  raw: string | undefined,
  file: string,
  exporter: ExportArchive = exportArchive,
) {
  if (!raw) throw new SeedRefused();
  const admin = new URL(raw);
  if (!admin.port) admin.port = '5432';
  if (
    admin.protocol !== app.protocol ||
    admin.host !== app.host ||
    admin.pathname !== app.pathname ||
    !admin.username ||
    !admin.password ||
    admin.search ||
    admin.hash
  )
    throw new SeedRefused();
  // The archive includes every public table. Require an empty migrated
  // target even when existing rows look synthetic.
  await withAdmin(pool, admin, async (client) => {
    const db = drizzle({ client });
    const tables = await db.execute<{ tablename: string }>(
      sql`select tablename from pg_tables where schemaname='public'`,
    );
    for (const { tablename } of tables.rows) {
      const sample = await db.execute(
        sql`select 1 from public.${sql.identifier(tablename)} limit 1`,
      );
      if (sample.rows.length !== 0) throw new SeedRefused();
    }
  });
  const connection = {
    PGHOST: admin.hostname.replace(/^\[|\]$/g, ''),
    PGPORT: admin.port || '5432',
    PGUSER: decodeURIComponent(admin.username),
    PGPASSWORD: decodeURIComponent(admin.password),
    PGDATABASE: decodeURIComponent(admin.pathname.slice(1)),
    PGCONNECT_TIMEOUT: '10',
  };
  return async (
    options: SeedOptions,
    orgIds: readonly string[],
    personIds: ReadonlySet<string>,
    writers: ReadonlySet<string>,
  ) => {
    const temp = await mkdtemp(join(dirname(file), '.tactus-seed-'));
    try {
      const archive = join(temp, 'data');
      const sidecar = join(temp, 'metadata');
      await withAdmin(pool, admin, async (client) => {
        const db = drizzle({ client });
        // Only transactions of this invocation may supply rows to the archive.
        // A concurrent write even to a previously checked person is foreign.
        if (writers.size !== options.count) throw new SeedRefused();
        const tables = await db.execute<{ tablename: string }>(
          sql`select tablename from pg_tables where schemaname='public'`,
        );
        for (const { tablename } of tables.rows) {
          const origins = await db.execute<{ id: string }>(
            sql`select distinct xmin::text as id from public.${sql.identifier(tablename)}`,
          );
          if (origins.rows.some((row) => !writers.has(row.id)))
            throw new SeedRefused();
        }
        const ids = await db.execute<{ id: string }>(
          sql`select id from public.org`,
        );
        const actual = new Set(ids.rows.map((row) => row.id));
        const people = await db.execute<{ id: string }>(
          sql`select id from public.person`,
        );
        if (
          actual.size !== options.count ||
          orgIds.length !== options.count ||
          !orgIds.every((id) => actual.has(id)) ||
          people.rows.length !== personIds.size ||
          !people.rows.every((row) => personIds.has(row.id))
        )
          throw new SeedRefused();
        const row = metadata.parse(
          (
            await drizzle({ client }).execute(sql`
          select pg_export_snapshot() as snapshot, hash as head
          from drizzle.__drizzle_migrations order by created_at desc,id desc limit 1
        `)
          ).rows[0],
        );
        await exporter(
          connection,
          [
            '-Fc',
            '--data-only',
            '--schema=public',
            '--no-password',
            '--snapshot=' + row.snapshot,
          ],
          archive,
        );
        const details = {
          generatorVersion: GENERATOR_VERSION,
          seed: options.seed,
          preset: options.preset,
          orgCount: options.count,
          anchor: options.anchor.toString(),
          migrationHead: row.head,
        };
        await writeFile(sidecar, JSON.stringify(details) + '\n', {
          flag: 'wx',
          mode: 0o600,
        });
      });
      // Both links refuse to replace a file which already exists.
      await link(sidecar, file + '.json');
      try {
        await link(archive, file);
      } catch (error) {
        await rm(file + '.json');
        throw error;
      }
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  };
}
