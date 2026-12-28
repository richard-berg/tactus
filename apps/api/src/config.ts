import { Buffer } from 'node:buffer';
import {
  MailConfigError,
  parseMailConfig,
  type MailAddress,
  type MailConfig,
} from '@tactus/mail';
import { AppError } from '@tactus/observability';
import { z } from 'zod';

type Env = Record<string, string | undefined>;

export interface AppConfig {
  readonly databaseUrl: string;
  readonly appOrigin: string;
  readonly mail: MailConfig;
  readonly auth: {
    readonly secret: string;
    readonly clientIpHeader?: string;
    readonly mailFrom: MailAddress;
  };
}

export class ConfigError extends AppError<'invalid configuration'> {
  constructor(variable: string) {
    super('invalid configuration', { details: { variable } });
  }
}

function read<T>(env: Env, variable: string, schema: z.ZodType<T>): T {
  const result = schema.safeParse(env[variable]);
  if (!result.success) throw new ConfigError(variable);
  return result.data;
}

const databaseUrl = z.string().refine((value) => {
  if (
    !/^postgres(?:ql)?:\/\/tactus_app(?::[^@/?#\s\\]*)?@[^@/?#\s\\]+\/[^/?#\s\\]+(?:\?[^#\s\\]+)?$/.test(
      value,
    )
  ) {
    return false;
  }

  try {
    const url = new URL(value);
    if (
      url.username !== 'tactus_app' ||
      !url.hostname ||
      url.port === '0' ||
      url.pathname === '/'
    ) {
      return false;
    }
    // pg accepts connection parameters that can override the URL's user.
    // Admit only the explicitly supported transport setting.
    for (const [key, setting] of url.searchParams) {
      if (
        key !== 'sslmode' ||
        !/^(disable|allow|prefer|require|verify-ca|verify-full)$/.test(setting)
      ) {
        return false;
      }
    }
    return url.searchParams.getAll('sslmode').length <= 1;
  } catch {
    return false;
  }
});

const appOrigin = z.string().transform((value, ctx) => {
  const match =
    /^(https?):\/\/(\[[0-9a-f:]+\]|[a-z0-9.-]+)(?::([0-9]{1,5}))?\/?$/i.exec(
      value,
    );

  const invalid = () => {
    ctx.addIssue({ code: 'custom' });
    return z.NEVER;
  };

  const host = match?.[2]?.toLowerCase();
  if (!host || !URL.canParse(value)) return invalid();

  const url = new URL(value);
  if (
    url.hostname !== host ||
    url.port === '0' ||
    (!host.startsWith('[') && !z.hostname().safeParse(host).success)
  ) {
    return invalid();
  }

  if (
    url.protocol !== 'https:' &&
    host !== 'localhost' &&
    host !== '127.0.0.1'
  ) {
    return invalid();
  }

  return url.origin;
});

const authSecret = z.string().refine((value) => {
  // Hex takes precedence where the alphabets overlap.
  if (/^[0-9a-f]+$/i.test(value)) {
    return value.length >= 64 && value.length % 2 === 0;
  }

  // The Compose initializer encodes 48 random bytes as unpadded Base64URL.
  if (/^[A-Za-z0-9_-]{64}$/.test(value)) {
    return Buffer.from(value, 'base64url').toString('base64url') === value;
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
  const bytes = Buffer.from(value, 'base64');

  // Buffer.from alone accepts malformed encodings and ignores some input.
  return bytes.length >= 32 && bytes.toString('base64') === value;
});

const address = z.email().max(254);

function parseFrom(value: string, domains: readonly string[]): MailAddress {
  const invalid = () => new ConfigError('TACTUS_AUTH_MAIL_FROM');

  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value) || value !== value.trim()) {
    throw invalid();
  }

  // One bare mailbox or one unquoted display name and angle address.
  const named = /^([^<>,;:"()[\]\\@]+) <([^<>]+)>$/u.exec(value);
  const name = named?.[1];
  const parsed = address.safeParse(named?.[2] ?? value);

  if (!parsed.success || (name !== undefined && name.trim() !== name)) {
    throw invalid();
  }

  const domain = parsed.data.slice(parsed.data.lastIndexOf('@') + 1);
  if (!domains.includes(domain.toLowerCase())) throw invalid();

  return {
    address: parsed.data,
    ...(name === undefined ? {} : { name }),
  };
}

const mailVariable = z.enum([
  'TACTUS_MAIL_PROVIDER',
  'TACTUS_MAIL_FROM_DOMAINS',
  'TACTUS_SES_REGION',
  'TACTUS_SES_ACCESS_KEY_ID',
  'TACTUS_SES_SECRET_ACCESS_KEY',
  'TACTUS_SES_NAME_PREFIX',
  'TACTUS_SMTP_HOST',
  'TACTUS_SMTP_PORT',
  'TACTUS_SMTP_SECURITY',
  'TACTUS_SMTP_USER',
  'TACTUS_SMTP_PASSWORD',
  'TACTUS_SMTP_ALLOW_INSECURE',
]);

function readMail(env: Env): MailConfig {
  try {
    return parseMailConfig(env);
  } catch (error) {
    if (error instanceof MailConfigError) {
      const variable = mailVariable.safeParse(error.details['variable']);
      if (variable.success) throw new ConfigError(variable.data);
    }
    throw new ConfigError('TACTUS_MAIL_PROVIDER');
  }
}

export function parseAppConfig(env: Env): AppConfig {
  const database = read(env, 'DATABASE_URL', databaseUrl);
  const origin = read(env, 'TACTUS_APP_ORIGIN', appOrigin);
  const secret = read(env, 'TACTUS_AUTH_SECRET', authSecret);
  const clientIpHeader = read(
    env,
    'TACTUS_CLIENT_IP_HEADER',
    z
      .string()
      .regex(/^[!#$%&'*+.^_`|~0-9a-z-]+$/i)
      .toLowerCase()
      .optional(),
  );
  const mail = readMail(env);
  const from = read(env, 'TACTUS_AUTH_MAIL_FROM', z.string().min(1));

  return {
    databaseUrl: database,
    appOrigin: origin,
    mail,
    auth: {
      secret,
      ...(clientIpHeader === undefined ? {} : { clientIpHeader }),
      mailFrom: parseFrom(from, mail.allowedFromDomains),
    },
  };
}
