// Image argument from /app: apps/api/dist/bin/db-bootstrap.js
import { SystemClock } from '@tactus/clock';
import {
  bootstrapDatabase,
  checkRolePosture,
  schema,
  sensitiveColumns,
  type RoleKey,
} from '@tactus/db';
import {
  createLogger,
  redact,
  REDACTED,
  redactionPolicy,
  type Logger,
} from '@tactus/observability';
import type { Client } from 'pg';
import { databaseConnector, readDatabaseUrl } from './database.ts';

type Env = Readonly<Record<string, string | undefined>>;
interface Dependencies {
  env: Env;
  logger: Logger;
  connect: (connectionString: string) => Promise<Client>;
}

function settings(env: Env) {
  const roleUrl = (key: RoleKey) =>
    readDatabaseUrl(env, `TACTUS_${key.toUpperCase()}_DATABASE_URL`, key);
  const admin = readDatabaseUrl(env, 'DATABASE_URL');
  if ('rule' in admin) return admin;
  const app = roleUrl('app');
  if ('rule' in app) return app;
  const migrator = roleUrl('migrator');
  if ('rule' in migrator) return migrator;
  const worker = roleUrl('worker');
  if ('rule' in worker) return worker;

  // A maintenance endpoint can reach the same cluster on a different host or port.
  for (const role of [migrator, worker]) {
    if (
      role.database !== app.database ||
      role.host !== app.host ||
      role.port !== app.port
    ) {
      return {
        variable: role.variable,
        rule: 'database, host and port must match TACTUS_APP_DATABASE_URL',
      };
    }
  }
  return {
    admin,
    urls: { app, migrator, worker },
    database: app.database,
    passwords: {
      app: app.password,
      migrator: migrator.password,
      worker: worker.password,
    },
  };
}

// Even a redacted error can contain a URL in its message or stack. Keep only SQLSTATE.
function sqlState(error: unknown) {
  const safe = redact(error, redactionPolicy([]));
  if (
    safe &&
    typeof safe === 'object' &&
    'code' in safe &&
    typeof safe.code === 'string' &&
    /^[0-9A-Z]{5}$/.test(safe.code)
  ) {
    return safe.code;
  }
  return undefined;
}

export async function runDbBootstrap({
  env,
  logger,
  connect,
}: Dependencies): Promise<0 | 1> {
  const config = settings(env);
  if ('rule' in config) {
    logger.error(config, 'invalid database configuration');
    return 1;
  }

  async function withClient<T>(
    url: string,
    work: (client: Client) => Promise<T>,
  ) {
    const client = await connect(url);
    try {
      return await work(client);
    } finally {
      await client.end();
    }
  }

  const { admin, urls, database, passwords } = config;
  const secrets = [admin, ...Object.values(urls)].flatMap((url) => [
    url.password,
    url.encodedPassword,
  ]);
  function safeField(text: string) {
    // Catalog identifiers in posture messages can contain URLs of any scheme.
    if (
      text.includes(':') ||
      text.includes('//') ||
      secrets.some((secret) => secret !== '' && text.includes(secret))
    ) {
      return REDACTED;
    }
    return text;
  }

  let variable = admin.variable;
  try {
    const { createdDatabase } = await withClient(
      admin.connectionString,
      (client) => bootstrapDatabase(client, { database, passwords }),
    );
    for (const role of ['app', 'migrator', 'worker'] as const) {
      variable = urls[role].variable;
      const reported = await withClient(urls[role].connectionString, (client) =>
        checkRolePosture(client, role),
      );
      if (reported.length) {
        logger.error(
          { role, problems: reported.map(safeField) },
          'role posture check failed',
        );
        return 1;
      }
    }
    logger.info(
      { database: safeField(database), createdDatabase },
      'database bootstrapped',
    );
    return 0;
  } catch (error) {
    const code = sqlState(error);
    logger.error(
      { variable, code: code && safeField(code) },
      'database bootstrap failed',
    );
    return 1;
  }
}

async function main() {
  const logger = createLogger({
    clock: new SystemClock(),
    policy: redactionPolicy(sensitiveColumns(schema)),
  });
  process.exitCode = await runDbBootstrap({
    env: process.env,
    logger,
    connect: databaseConnector(logger),
  });
}

if (import.meta.main) await main();
