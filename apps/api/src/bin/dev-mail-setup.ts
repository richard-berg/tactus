// The preview admin runs this separately after migrations, before seeding.
import { SystemClock } from '@tactus/clock';
import { ROLES, schema, sensitiveColumns, type DbExecutor } from '@tactus/db';
import { previewMailTableIsReady } from '@tactus/db/preview';
import {
  createLogger,
  redactionPolicy,
  type Logger,
} from '@tactus/observability';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client } from 'pg';
import { withSafePreviewTarget, PreviewRefused } from '../dev-mail/storage.ts';
import { databaseConnector, readDatabaseUrl } from './database.ts';

interface Dependencies {
  env: Readonly<Record<string, string | undefined>>;
  logger: Logger;
  connect: (connectionString: string) => Promise<Client>;
}

function adminUrl(env: Dependencies['env']): string | undefined {
  const target = readDatabaseUrl(env, 'DATABASE_URL');
  if ('rule' in target || !target.password || !target.database) return;
  const url = new URL(target.connectionString);
  const user = decodeURIComponent(url.username);
  if (!user || Object.values(ROLES).some((role) => role === user)) return;
  for (const [key, value] of url.searchParams) {
    if (url.searchParams.getAll(key).length !== 1) return;
    if (key === 'sslmode' && /^(require|verify-ca|verify-full)$/.test(value))
      continue;
    if (key === 'channel_binding' && value === 'require') continue;
    return;
  }
  return target.connectionString;
}

async function setup(db: DbExecutor): Promise<void> {
  const { rows } = await db.execute(sql`
    select to_regclass('tactus_dev.dev_mail_message') is null as missing`);
  if (rows[0]?.['missing'] === true) {
    await db.execute(sql`create schema if not exists tactus_dev`);
    await db.execute(sql`
      create table tactus_dev.dev_mail_message (
        id uuid primary key,
        received_at timestamptz not null,
        origin text not null check (origin in ('platform', 'org')),
        to_addresses text[] not null,
        subject text not null,
        text_body text not null
      )`);
    // Outside the product schema and the audit stream. Bodies contain synthetic credentials.
    await db.execute(sql`
      comment on column tactus_dev.dev_mail_message.id is 'directory';
      comment on column tactus_dev.dev_mail_message.received_at is 'directory';
      comment on column tactus_dev.dev_mail_message.origin is 'directory';
      comment on column tactus_dev.dev_mail_message.to_addresses is 'personal';
      comment on column tactus_dev.dev_mail_message.subject is 'sensitive';
      comment on column tactus_dev.dev_mail_message.text_body is 'sensitive';
      revoke all on schema tactus_dev from public;
      revoke all on table tactus_dev.dev_mail_message from public;
      grant usage on schema tactus_dev to tactus_app;
      grant select, insert, delete on table tactus_dev.dev_mail_message to tactus_app`);
  }
  // Refuse an existing foreign or malformed object without granting anything on it.
  if (!(await previewMailTableIsReady(db, true))) throw new PreviewRefused();
}

export async function runDevMailSetup({
  env,
  logger,
  connect,
}: Dependencies): Promise<0 | 1 | 2> {
  if (
    env['TACTUS_ENV'] !== 'preview' ||
    (env['TACTUS_MAIL_PROVIDER'] !== undefined &&
      env['TACTUS_MAIL_PROVIDER'] !== 'dev')
  ) {
    logger.error('Preview mail setup requires a preview');
    return 2;
  }
  try {
    const url = adminUrl(env);
    if (!url) throw new PreviewRefused();
    const client = await connect(url);
    try {
      await drizzle(client).transaction(
        async (db) => {
          await db.execute(sql`set local search_path = pg_catalog`);
          return withSafePreviewTarget(db, setup);
        },
        {
          isolationLevel: 'read committed',
        },
      );
    } finally {
      await client.end();
    }
    logger.info('Preview mail storage ready');
    return 0;
  } catch (error) {
    if (error instanceof PreviewRefused) {
      logger.error('Preview mail setup refused');
      return 2;
    }
    logger.error('Preview mail setup failed');
    return 1;
  }
}

if (import.meta.main) {
  const logger = createLogger({
    clock: new SystemClock(),
    policy: redactionPolicy(sensitiveColumns(schema)),
  });
  process.exitCode = await runDevMailSetup({
    env: process.env,
    logger,
    connect: databaseConnector(logger),
  });
}
