// The composition root: the only place the real clock and logger are created (ADR-014, ADR-018).
// Run with `--import ./dist/instrument.js`, which starts Sentry first.
import * as Sentry from '@sentry/node';
import { SystemClock, type Clock } from '@tactus/clock';
import { checkRolePosture, schema, sensitiveColumns } from '@tactus/db';
import { createGuardedClient } from '@tactus/http-guard';
import {
  defaultImportRegistration,
  importFlagsFromEnv,
} from '@tactus/import/api';
import {
  createMailProvider,
  createOrgMailer,
  platformOnly,
} from '@tactus/mail';
import { redactionPolicy, type Logger } from '@tactus/observability';
import { createSentryReporter } from '@tactus/observability/sentry';
import { secretWriterFromEnv, type SecretManagerWriter } from '@tactus/secrets';
import { Pool } from 'pg';
import { hostedSecrets, type ImportTarget } from './import-storage.ts';
import { productReports } from './reports.ts';
import { createApp } from './app.ts';
import { ConfigError, parseAppConfig } from './config.ts';
import { createAppLogger } from './logging.ts';
import {
  PORT_MESSAGE,
  parsePort,
  startServer,
  type RunningServer,
} from './server.ts';

type Env = Record<string, string | undefined>;

interface HostedApiImports {
  target: ImportTarget;
  client: SecretManagerWriter;
}

export function createApiImports(env: Env, hosted?: HostedApiImports) {
  let imports;
  try {
    imports = defaultImportRegistration(importFlagsFromEnv(env));
  } catch {
    throw new ConfigError('TACTUS_MONDAY_IMPORT_ORGS');
  }
  try {
    if (hosted) {
      if (
        'accessSecretVersion' in hosted.client ||
        env.TACTUS_S3_BUCKET_IMPORTS !== undefined ||
        env.TACTUS_S3_IMPORTS_BUCKET !== undefined
      )
        throw new ConfigError('TACTUS_SECRET_STORE');
      const config = hostedSecrets(env, hosted.target);
      return {
        imports,
        secretWriter: secretWriterFromEnv(config, hosted.client),
      };
    }
    if (env.TACTUS_SECRET_STORE === undefined) return { imports };
    if (env.TACTUS_ENV === 'staging' || env.TACTUS_ENV === 'production')
      throw new ConfigError('TACTUS_SECRET_STORE');
    return { imports, secretWriter: secretWriterFromEnv(env) };
  } catch {
    throw new ConfigError('TACTUS_SECRET_STORE');
  }
}

function openPool(
  connectionString: string,
  logger: Logger,
  max?: number,
): Pool {
  const pool = new Pool({
    connectionString,
    ...(max === undefined ? {} : { max }),
  });
  pool.on('connect', (client) => {
    client.on('error', () => {
      logger.error('database connection failed');
    });
  });
  // The client listener above also handles idle connection errors.
  pool.on('error', () => undefined);
  return pool;
}

export async function startApi(
  env: Env,
  clock: Clock,
  logger: Logger,
  hostedImports?: HostedApiImports,
): Promise<RunningServer | undefined> {
  let port: number;
  try {
    port = parsePort(env['PORT']);
  } catch {
    logger.fatal(PORT_MESSAGE);
    return undefined;
  }

  let pool: Pool | undefined;
  let capturePool: Pool | undefined;
  let mail: ReturnType<typeof createMailProvider> | undefined;

  async function dispose(): Promise<void> {
    try {
      mail?.close?.();
    } finally {
      await Promise.all([pool?.end(), capturePool?.end()]);
    }
  }

  let listening = false;
  try {
    const config = parseAppConfig(env);
    const imports = createApiImports(env, hostedImports);
    pool = openPool(config.databaseUrl, logger);

    const client = await pool.connect();
    try {
      const findings = await checkRolePosture(client, 'app');
      if (findings.length !== 0) {
        logger.fatal({ findings }, 'database role posture check failed');
        return undefined;
      }
    } finally {
      client.release();
    }

    let preview: typeof import('./dev-mail/index.ts') | undefined;
    if (config.mail.provider === 'dev') {
      if (config.env !== 'preview')
        throw new ConfigError('TACTUS_MAIL_PROVIDER');
      preview = await import('./dev-mail/index.ts');
      try {
        await preview.checkDevMail(
          { config, pool },
          config.auth.mailFrom.address,
        );
      } catch {
        logger.fatal('Preview mail safety check failed');
        return undefined;
      }
      // Each sign-in holds an auth connection while awaiting its send. Keep
      // one independent writer so concurrent requests cannot exhaust the pool.
      capturePool = openPool(config.databaseUrl, logger, 1);
      mail = preview.createDevMailProvider({
        config,
        pool: capturePool,
        clock,
        logger,
      });
    } else {
      const guarded = createGuardedClient({
        timeoutMs: 15000,
        maxResponseBytes: 1048576,
        maxRedirects: 0,
        userAgent: 'Tactus Mail',
      });
      mail = createMailProvider(config.mail, {
        clock,
        logger,
        fetch: (request) => guarded.fetch(request),
      });
    }

    const app = createApp({
      reports: productReports(),
      clock,
      logger,
      pool,
      mail: platformOnly(mail),
      orgMailer: createOrgMailer({ provider: mail, logger }),
      appOrigin: config.appOrigin,
      notifyMailDomain: config.notifyMailDomain,
      auth: config.auth,
      ...imports,
      ...(Sentry.isInitialized()
        ? { errorReporter: createSentryReporter() }
        : {}),
    });

    preview?.registerDevMail(app, { config, pool });
    const server = await startServer(app, { port });
    listening = true;

    return {
      port: server.port,
      async close() {
        try {
          await server.close();
        } finally {
          await dispose();
        }
      },
    };
  } catch (error) {
    if (error instanceof ConfigError) {
      logger.fatal({ ...error.details }, 'invalid configuration');
    } else {
      logger.fatal('startup failed');
    }
    return undefined;
  } finally {
    if (!listening) {
      try {
        await dispose();
      } catch {
        logger.error('startup cleanup failed');
      }
    }
  }
}

async function main(): Promise<void> {
  const env = process.env;
  const clock = new SystemClock();
  const logger = createAppLogger(env, {
    clock,
    policy: redactionPolicy(sensitiveColumns(schema)),
  });

  const server = await startApi(env, clock, logger);
  if (server === undefined) {
    process.exitCode = 1;
    return;
  }

  logger.info({ port: server.port }, 'listening');

  let stopping = false;
  const stop = (): void => {
    if (stopping) return;
    stopping = true;
    logger.info('shutting down');
    void server.close().then(
      () => {
        process.exitCode = 0;
      },
      () => {
        logger.error('shutdown failed');
        process.exitCode = 1;
      },
    );
  };

  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

if (import.meta.main) await main();
