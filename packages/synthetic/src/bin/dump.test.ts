import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { FixedClock, Temporal } from '@tactus/clock';
import { checkAuditCoverage } from '@tactus/db';
import { dbTest } from '@tactus/test-db';
import { Client } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import { expect } from 'vitest';
import { GENERATOR_VERSION } from './dump.ts';
import { main } from './seed.ts';

const clock = new FixedClock(Temporal.Instant.from('2026-12-27T00:00:00Z'));
async function counts(client: Client) {
  const tables = await client.query<{ tablename: string }>(
    "select tablename from pg_tables where schemaname='public' order by tablename",
  );
  const result = new Map<string, string>();
  for (const { tablename } of tables.rows) {
    const rows = await drizzle({ client }).execute<{ n: string }>(
      sql`select count(*) as n from public.${sql.identifier(tablename)}`,
    );
    result.set(tablename, String(rows.rows[0]?.n));
  }
  return result;
}

dbTest(
  'a guarded synthetic dump restores into a second migrated database',
  async ({ freshDb, tactusTestDb: config }) => {
    const id = config.containerId;
    if (!id || !/^[a-f0-9]{64}$/.test(id))
      throw new Error('Missing test container');
    const user = config.superuser.user;
    const url = new URL(freshDb.url('app'));
    url.username = user;
    url.password = config.superuser.password;
    const env = {
      DATABASE_URL: freshDb.url('app'),
      ADMIN_DATABASE_URL: url.href,
    };
    const dir = await mkdtemp(join(tmpdir(), 'synthetic-dump-'));
    const output = join(dir, 'seed.dump');
    const source = new Client({ connectionString: url.href });
    const targetName = freshDb.name + '_restored';
    const target = new Client({
      host: config.host,
      port: config.port,
      user,
      password: config.superuser.password,
      database: targetName,
    });
    try {
      const code = await main(
        ['--seed', 'restore', '--orgs', '2', '--dump', output],
        env,
        clock,
        undefined,
        async (_env, args, file) => {
          const { stdout } = await promisify(execFile)(
            'docker',
            ['exec', id, 'pg_dump', '-U', user, '-d', freshDb.name, ...args],
            { encoding: 'buffer', maxBuffer: 32 * 1024 * 1024 },
          );
          await writeFile(file, stdout, { flag: 'wx', mode: 0o600 });
        },
      );
      expect(code).toBe(0);
      await source.connect();
      const head = await source.query<{ hash: string }>(
        'select hash from drizzle.__drizzle_migrations order by created_at desc,id desc limit 1',
      );
      expect(head.rows[0]?.hash).toMatch(/^[a-f0-9]{64}$/);
      expect(JSON.parse(await readFile(output + '.json', 'utf8'))).toEqual({
        seed: 'restore',
        orgCount: 2,
        preset: 'tiny',
        generatorVersion: GENERATOR_VERSION,
        anchor: '2027-01-20T00:00:00Z',
        migrationHead: head.rows[0]?.hash,
      });
      const memberships = async (client: Client) =>
        (
          await client.query<{ person_id: string; linked_org_id: string }>(
            'select person_id,linked_org_id from person_org_link order by person_id,linked_org_id',
          )
        ).rows;
      const before = await memberships(source);
      expect(before.length).toBeGreaterThan(0);
      const expected = await counts(source);
      expect(expected.get('org')).toBe('2');
      expect(
        await main(
          ['--seed', 'another', '--orgs', '1', '--dump', output + '.other'],
          env,
          clock,
        ),
      ).toBe(2);
      expect(await counts(source)).toEqual(expected);
      await expect(readFile(output + '.other')).rejects.toMatchObject({
        code: 'ENOENT',
      });
      const admin = drizzle({ client: source });
      await admin.execute(
        sql`create database ${sql.identifier(targetName)} template tactus_template owner ${sql.identifier(config.migrator.user)}`,
      );
      try {
        await new Promise<void>((resolve, reject) => {
          const child = execFile(
            'docker',
            [
              'exec',
              '-i',
              id,
              'pg_restore',
              '--exit-on-error',
              '--single-transaction',
              '--data-only',
              '--disable-triggers',
              '-U',
              user,
              '-d',
              targetName,
            ],
            (err) => {
              if (err) reject(new Error('Test restore failed', { cause: err }));
              else resolve();
            },
          );
          child.stdin?.on('error', reject);
          void readFile(output).then((data) => child.stdin?.end(data), reject);
        });
        await target.connect();
        expect(await counts(target)).toEqual(expected);
        expect(await memberships(target)).toEqual(before);
        expect(await checkAuditCoverage(target)).toEqual([]);
      } finally {
        await target.end();
        await admin.execute(sql`drop database ${sql.identifier(targetName)}`);
      }
    } finally {
      await source.end();
      await rm(dir, { recursive: true, force: true });
    }
  },
  120000,
);
