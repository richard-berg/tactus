import { SystemClock, type Clock } from '@tactus/clock';
import {
  createLogger,
  redactionPolicy,
  type Logger,
} from '@tactus/observability';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { generateOrgs } from '../generate-orgs.ts';
import { seedGuarded } from '../seed/command.ts';
import { checkDatabase, SeedRefused } from './guard.ts';
import { generationOptions, parseSeedOptions } from './options.ts';
import { archiveTarget, type ExportArchive } from './dump.ts';

type Environment = Readonly<Record<string, string | undefined>>;

/** The command accepts only an explicit app URL. No ambient database defaults. */
export async function main(
  argv: readonly string[],
  env: Environment,
  clock: Clock,
  log: Logger = createLogger({ clock, policy: redactionPolicy([]) }),
  exporter?: ExportArchive,
): Promise<0 | 1 | 2> {
  const start = clock.now();
  try {
    const options = parseSeedOptions(argv, clock);
    const connectionString = env['DATABASE_URL'];
    if (!connectionString) throw new SeedRefused();
    const url = new URL(connectionString);
    if (
      !['postgresql:', 'postgres:'].includes(url.protocol) ||
      url.username !== 'tactus_app' ||
      !url.hostname ||
      !url.password ||
      !/^\/[a-zA-Z0-9_-]+$/.test(url.pathname) ||
      url.search ||
      url.hash
    )
      throw new SeedRefused();
    if (!url.port) url.port = '5432';
    const pool = new Pool({
      connectionString: url.href,
      max: options.concurrency,
      connectionTimeoutMillis: 10000,
    });
    pool.on('error', () => {
      log.error('Seed connection failed');
    });
    try {
      await checkDatabase(drizzle(pool));
      const archive =
        options.dump === undefined
          ? undefined
          : await archiveTarget(
              pool,
              url,
              env['ADMIN_DATABASE_URL'],
              options.dump,
              exporter,
            );
      const writers = new Set<string>();
      const orgs = await seedGuarded(
        pool,
        generateOrgs(generationOptions(options)),
        options.concurrency,
        archive ? writers : undefined,
      );
      if (archive)
        await archive(
          options,
          orgs.map((org) => org.orgId),
          new Set(
            orgs.flatMap((org) =>
              org.rows.orgPerson.flatMap((row) =>
                row.personId === null ? [] : [row.personId],
              ),
            ),
          ),
          writers,
        );
      log.info(
        {
          orgsWritten: orgs.length,
          members: orgs.reduce(
            (sum, org) => sum + org.rows.orgPerson.length,
            0,
          ),
          events: orgs.reduce((sum, org) => sum + org.rows.event.length, 0),
          elapsedMs: clock.now().epochMilliseconds - start.epochMilliseconds,
        },
        'Synthetic seeding completed',
      );
      return 0;
    } finally {
      await pool.end();
    }
  } catch (error) {
    // Do not attach driver exceptions, CLI input or connection details.
    if (error instanceof SeedRefused) {
      log.error('Synthetic seeding refused by database safety guard');
      return 2;
    }
    log.error('Synthetic seeding failed');
    return 1;
  }
}

if (import.meta.main)
  process.exitCode = await main(
    process.argv.slice(2),
    process.env,
    new SystemClock(),
  );
