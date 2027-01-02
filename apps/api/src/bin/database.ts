// Hosted connections share the same role and transport checks before pg
// can read options from the URL or open a socket.
import { isIP } from 'node:net';
import { ROLES, type RoleKey } from '@tactus/db';
import type { Logger } from '@tactus/observability';
import { Client } from 'pg';
import { z } from 'zod';

const ConnectionString = z.string().regex(/^postgres(?:ql)?:\/\/[^\s#]+$/i);
const Password = z.string().regex(/^[\x20-\x7e]+$/);
const Database = z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/);

type Env = Readonly<Record<string, string | undefined>>;

export function requiresVerifiedDatabase(env: Env) {
  const stage = env['TACTUS_ENV'];
  return stage !== undefined && stage !== 'local' && stage !== 'preview';
}

export function readDatabaseUrl(env: Env, variable: string, key?: RoleKey) {
  const invalid = (rule: string) => ({ variable, rule });
  const value = env[variable];
  if (!value) return invalid('required');
  const parsed = ConnectionString.safeParse(value);
  const url = parsed.success ? URL.parse(parsed.data) : null;
  if (!url?.hostname || url.port === '0' || /%(?![\da-f]{2})/i.test(value)) {
    return invalid('must be a PostgreSQL URL with a host and valid port');
  }
  if (requiresVerifiedDatabase(env)) {
    // Accept only this transport option. In particular, do not pass along
    // alternate hosts, local socket paths, TLS overrides or certificate files.
    // A postgres: URL preserves short and hexadecimal IPv4 spellings.
    // Reparse only the hostname with DNS and IP normalization.
    const host = URL.parse('https://' + url.hostname);
    const stage = env['TACTUS_ENV'];
    if (
      (stage !== 'staging' && stage !== 'production') ||
      env['NODE_TLS_REJECT_UNAUTHORIZED'] === '0' ||
      url.search !== '?sslmode=verify-full' ||
      !z.hostname().safeParse(url.hostname).success ||
      !host ||
      isIP(host.hostname) !== 0 ||
      !url.username ||
      !url.password ||
      !Database.safeParse(url.pathname.slice(1)).success
    )
      return invalid(
        'expected a role URL with a DNS host and sslmode=verify-full',
      );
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
