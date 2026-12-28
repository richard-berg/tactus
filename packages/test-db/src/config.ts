import { Client } from 'pg';

export const TEMPLATE_DATABASE = 'tactus_template';
export const SHARED_DATABASE = 'tactus_test';

export interface Credentials {
  user: string;
  password: string;
}

/** Provided by the global setup to every test as `inject('tactusTestDb')`. */
export interface TestDbConfig {
  /** ID for running PostgreSQL client tools in this disposable database container. */
  containerId?: string;
  host: string;
  port: number;
  superuser: Credentials & { database: string };
  app: Credentials;
  migrator: Credentials;
  worker: Credentials;
}

declare module 'vitest' {
  interface ProvidedContext {
    tactusTestDb: TestDbConfig;
  }
}

export async function connect(
  config: TestDbConfig,
  credentials: Credentials,
  database: string,
): Promise<Client> {
  const client = new Client({
    host: config.host,
    port: config.port,
    user: credentials.user,
    password: credentials.password,
    database,
  });
  await client.connect();
  return client;
}
