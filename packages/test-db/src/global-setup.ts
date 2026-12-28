import { randomBytes } from 'node:crypto';
import { FixedClock, Temporal } from '@tactus/clock';
import { bootstrapRoles, migrate, ROLES } from '@tactus/db';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import { escapeIdentifier } from 'pg';
import type { TestProject } from 'vitest/node';
import {
  connect,
  SHARED_DATABASE,
  TEMPLATE_DATABASE,
  type TestDbConfig,
} from './config.ts';

// The supported floor (ADR-004), so PG18-only features fail here. Renovate bumps the digest only.
export const POSTGRES_IMAGE =
  'postgres:17-alpine@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73';

export const DOCKER_REQUIRED =
  'Database tests need Docker (Testcontainers). Start Docker Desktop, or set DOCKER_HOST to a running Docker or Podman engine, then rerun.';

const randomSecret = () => randomBytes(18).toString('hex');

/** The instant the template's migrations run at, for any rows they audit. */
const MIGRATED_AT = Temporal.Instant.from('2026-10-31T00:00:00Z');

export async function startPostgres(
  start: () => Promise<StartedPostgreSqlContainer> = () =>
    new PostgreSqlContainer(POSTGRES_IMAGE)
      .withPassword(randomSecret())
      // The cluster lives only as long as the test run, so keep it in memory.
      .withTmpFs({ '/var/lib/postgresql/data': 'rw' })
      .withCommand([
        'postgres',
        ...['fsync', 'synchronous_commit', 'full_page_writes'].flatMap(
          (setting) => ['-c', `${setting}=off`],
        ),
      ])
      .start(),
): Promise<StartedPostgreSqlContainer> {
  try {
    return await start();
  } catch (cause) {
    if (
      cause instanceof Error &&
      /container runtime strategy/i.test(cause.message)
    ) {
      throw new Error(DOCKER_REQUIRED, { cause });
    }
    throw cause;
  }
}

async function bootstrap(
  container: StartedPostgreSqlContainer,
): Promise<TestDbConfig> {
  const config: TestDbConfig = {
    containerId: container.getId(),
    host: container.getHost(),
    port: container.getPort(),
    superuser: {
      user: container.getUsername(),
      password: container.getPassword(),
      database: container.getDatabase(),
    },
    app: { user: ROLES.app, password: randomSecret() },
    migrator: { user: ROLES.migrator, password: randomSecret() },
    worker: { user: ROLES.worker, password: randomSecret() },
  };
  const template = escapeIdentifier(TEMPLATE_DATABASE);
  const migrator = escapeIdentifier(ROLES.migrator);

  const admin = await connect(
    config,
    config.superuser,
    config.superuser.database,
  );
  try {
    await bootstrapRoles(admin, {
      app: config.app.password,
      migrator: config.migrator.password,
      worker: config.worker.password,
    });
    // The migrator owns the databases, so it owns `public` too.
    await admin.query(`create database ${template} owner ${migrator}`);

    const client = await connect(config, config.migrator, TEMPLATE_DATABASE);
    try {
      await migrate(client, new FixedClock(MIGRATED_AT));
    } finally {
      await client.end();
    }

    // Cloning fails while anyone is connected to the template, so lock it.
    await admin.query(
      `alter database ${template} is_template true allow_connections false`,
    );
    await admin.query(
      `create database ${escapeIdentifier(SHARED_DATABASE)} template ${template} owner ${migrator}`,
    );
  } finally {
    await admin.end();
  }
  return config;
}

export async function startCluster() {
  const container = await startPostgres();
  try {
    return {
      config: await bootstrap(container),
      stop: async () => {
        await container.stop();
      },
    };
  } catch (error) {
    await container.stop();
    throw error;
  }
}

export default async function setup(
  project: TestProject,
): Promise<() => Promise<void>> {
  const { config, stop } = await startCluster();
  try {
    project.provide('tactusTestDb', config);
    return stop;
  } catch (error) {
    await stop();
    throw error;
  }
}
