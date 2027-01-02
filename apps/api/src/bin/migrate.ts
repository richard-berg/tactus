// Image argument from /app: apps/api/dist/bin/migrate.js
import { SystemClock, type Clock } from '@tactus/clock';
import {
  checkAuditCoverage,
  checkRlsCoverage,
  checkRolePosture,
  migrate,
  schema,
  sensitiveColumns,
} from '@tactus/db';
import {
  createLogger,
  REDACTED,
  redactionPolicy,
  type Logger,
} from '@tactus/observability';
import type { Client } from 'pg';
import { databaseConnector, readDatabaseUrl } from './database.ts';
import { readMigrationJournal } from './migration-journal.ts';

interface Dependencies {
  env: NodeJS.ProcessEnv;
  clock: Clock;
  logger: Logger;
  connect: (url: string) => Promise<Client>;
}

async function migrationCount(client: Client): Promise<number> {
  const { rows } = await client.query<{ count: number }>(
    'select count(*)::int as count from drizzle.__drizzle_migrations',
  );
  if (!rows[0]) throw new Error('missing migration count');
  return rows[0].count;
}

export async function runMigrate({
  env,
  clock,
  logger,
  connect,
}: Dependencies): Promise<0 | 1> {
  const config = readDatabaseUrl(env, 'DATABASE_URL', 'migrator');
  if ('rule' in config) {
    if (config.rule === 'required') logger.error('DATABASE_URL is required');
    else logger.error(config, 'invalid database configuration');
    return 1;
  }

  // Identifiers can themselves contain URLs or credentials. A mismatched
  // policy's actual SQL can also contain literals, so omit that detail.
  const safeProblem = (text: string) => {
    const problem = text.replace(/; got .*/s, '');
    if (
      /:\S|\/\/|[\r\n]/.test(problem) ||
      problem.includes(config.password) ||
      problem.includes(config.encodedPassword)
    ) {
      return REDACTED;
    }
    return problem;
  };

  let phase = 'connect';
  try {
    const client = await connect(config.connectionString);
    const start = performance.now();
    let applied: number;
    try {
      phase = 'posture';
      const posture = await checkRolePosture(client, 'migrator');
      if (posture.length) {
        logger.error(
          { problems: posture.map(safeProblem) },
          'migrator posture check failed',
        );
        return 1;
      }

      phase = 'migrate';
      // Drizzle creates the journal on the first run. Count committed
      // application migrations, independent of graphile-worker's own schema.
      const journal = await client.query(
        "select 1 where to_regclass('drizzle.__drizzle_migrations') is not null",
      );
      const before = journal.rowCount ? await migrationCount(client) : 0;
      await migrate(client, clock);
      applied = (await migrationCount(client)) - before;

      phase = 'coverage';
      for (const [check, verify] of [
        ['rls', checkRlsCoverage],
        ['audit', checkAuditCoverage],
      ] as const) {
        const problems = await verify(client);
        if (problems.length) {
          logger.error(
            { check, problems: problems.map(safeProblem) },
            'post-migration coverage check failed',
          );
          return 1;
        }
      }
      phase = 'disconnect';
    } finally {
      await client.end();
    }
    const durationMs = Math.round(performance.now() - start);
    logger.info({ applied, durationMs }, 'migrations applied');
    return 0;
  } catch {
    // Driver and migration exceptions can include URLs, SQL and row values.
    logger.error({ phase }, 'database migration failed');
    return 1;
  }
}

if (import.meta.main) {
  const clock = new SystemClock();
  const logger = createLogger({
    clock,
    policy: redactionPolicy(sensitiveColumns(schema)),
  });
  const connect = databaseConnector(logger);
  if (process.argv[2] === '--journal') {
    try {
      const config = readDatabaseUrl(process.env, 'DATABASE_URL', 'migrator');
      if ('rule' in config)
        throw new Error('Invalid migration journal configuration.');
      const client = await connect(config.connectionString);
      try {
        process.stdout.write(
          JSON.stringify(await readMigrationJournal(client)) + '\n',
        );
      } finally {
        await client.end();
      }
    } catch {
      logger.error('migration journal unavailable');
      process.exitCode = 1;
    }
  } else {
    process.exitCode = await runMigrate({
      env: process.env,
      clock,
      logger,
      connect,
    });
  }
}
