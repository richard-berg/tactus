// Connection settings shared by the bootstrap and migration jobs.
import { ROLES, type RoleKey } from '@tactus/db';
import type { Logger } from '@tactus/observability';
import { Client } from 'pg';
import { z } from 'zod';

const ConnectionString = z.string().regex(/^postgres(?:ql)?:\/\/[^\s#]+$/i);
const Password = z.string().regex(/^[\x20-\x7e]+$/);
const Database = z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/);

export function readDatabaseUrl(
  env: Readonly<Record<string, string | undefined>>,
  variable: string,
  key?: RoleKey,
) {
  const invalid = (rule: string) => ({ variable, rule });
  const value = env[variable];
  if (!value) return invalid('required');
  const parsed = ConnectionString.safeParse(value);
  const url = parsed.success ? URL.parse(parsed.data) : null;
  if (!url?.hostname || url.port === '0' || /%(?![\da-f]{2})/i.test(value)) {
    return invalid('must be a PostgreSQL URL with a host and valid port');
  }
  // pg takes several fields from the query in preference to the URL authority.
  for (const param of url.searchParams.keys()) {
    if (
      /^(user|password|host|port|database|dbname|connectionString|options)$/i.test(
        param,
      )
    ) {
      return invalid(
        'connection identity and target must not be set in the query',
      );
    }
  }
  try {
    const user = decodeURIComponent(url.username);
    const password = decodeURIComponent(url.password);
    const database = decodeURIComponent(url.pathname.slice(1));
    const host = decodeURIComponent(url.hostname);
    if (key !== undefined) {
      if (user !== ROLES[key]) return invalid('user must match the role');
      if (!Password.safeParse(password).success)
        return invalid('password must be non-empty printable ASCII');
      if (!Database.safeParse(database).success)
        return invalid('invalid database name');
    }
    return {
      variable,
      connectionString: value,
      encodedPassword: url.password,
      host,
      port: url.port || '5432',
      database,
      password,
    };
  } catch {
    return invalid('invalid URL encoding');
  }
}

export function databaseConnector(logger: Logger) {
  return async (connectionString: string) => {
    const url = new URL(connectionString);
    if (!url.port) url.port = '5432';
    const client = new Client({ connectionString: url.href });
    client.on('error', () => {
      logger.error({}, 'database connection failed');
    });
    try {
      return await client.connect();
    } catch (error) {
      await client.end();
      throw error;
    }
  };
}
