// The transports' settings, checked by parseMailConfig() and again by each factory, so a config
// built in code can't skip a rule. An error names the environment variable, never its value.
import { z } from 'zod';
import { MailConfigError } from './types.ts';

export interface SesConfig {
  /** Such as `us-east-1`. */
  region: string;
  /** A static key limited to `ses:SendEmail` (W1). */
  accessKeyId: string;
  secretAccessKey: string;
  /** Per environment, such as `tactus-production`; `/^[a-z0-9-]{1,20}$/`. */
  namePrefix: string;
  allowedFromDomains: string[];
}

export interface SmtpConfig {
  host: string;
  port: number;
  security: 'tls' | 'starttls' | 'none';
  user?: string;
  password?: string;
  /** Required for `none` (Mailpit, a local relay). */
  allowInsecure?: boolean;
  allowedFromDomains: string[];
}

export type MailConfig =
  | ({ provider: 'ses' } & SesConfig)
  | ({ provider: 'smtp' } & SmtpConfig)
  | { provider: 'dev'; allowedFromDomains: string[] };

const domain = z
  .string()
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/i)
  .toLowerCase();
const domains = z.array(domain).min(1);
/** Printable ASCII without spaces, as keys and host names are. */
const word = z.string().regex(/^[\x21-\x7e]+$/);

const sesSchema = z.object({
  region: z.string().regex(/^[a-z]{2}-[a-z]+-\d$/),
  accessKeyId: word,
  secretAccessKey: word,
  namePrefix: z.string().regex(/^[a-z0-9-]{1,20}$/),
  allowedFromDomains: domains,
});

const smtpSchema = z
  .object({
    host: word,
    port: z.int().min(1).max(65_535),
    security: z.enum(['tls', 'starttls', 'none']),
    user: z.exactOptional(z.string().min(1)),
    password: z.exactOptional(z.string().min(1)),
    allowInsecure: z.exactOptional(z.boolean()),
    allowedFromDomains: domains,
  })
  .superRefine((config, context) => {
    const fail = (path: string) => {
      context.addIssue({ code: 'custom', path: [path] });
    };
    if (config.security === 'none' && config.allowInsecure !== true) {
      fail('allowInsecure');
    }
    if (config.user === undefined && config.password !== undefined) {
      fail('user');
    }
    if (config.password === undefined && config.user !== undefined) {
      fail('password');
    }
  });

const VARIABLES: Record<string, string> = {
  region: 'TACTUS_SES_REGION',
  accessKeyId: 'TACTUS_SES_ACCESS_KEY_ID',
  secretAccessKey: 'TACTUS_SES_SECRET_ACCESS_KEY',
  namePrefix: 'TACTUS_SES_NAME_PREFIX',
  host: 'TACTUS_SMTP_HOST',
  port: 'TACTUS_SMTP_PORT',
  security: 'TACTUS_SMTP_SECURITY',
  user: 'TACTUS_SMTP_USER',
  password: 'TACTUS_SMTP_PASSWORD',
  allowInsecure: 'TACTUS_SMTP_ALLOW_INSECURE',
  allowedFromDomains: 'TACTUS_MAIL_FROM_DOMAINS',
};

function check<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const field = String(result.error.issues[0]?.path[0]);
  throw new MailConfigError(VARIABLES[field] ?? 'TACTUS_MAIL_PROVIDER');
}

export const checkSesConfig = (config: unknown): SesConfig =>
  check(sesSchema, config);

export const checkSmtpConfig = (config: unknown): SmtpConfig =>
  check(smtpSchema, config);

/** The composition root's single entry point. An empty variable counts as unset. */
export function parseMailConfig(
  env: Record<string, string | undefined>,
): MailConfig {
  const read = (name: string) => (env[name] === '' ? undefined : env[name]);
  const optional = <K extends string, V>(key: K, value: V | undefined) =>
    (value === undefined ? {} : { [key]: value }) as Partial<Record<K, V>>;

  const provider = read('TACTUS_MAIL_PROVIDER');
  if (
    provider !== 'ses' &&
    provider !== 'smtp' &&
    !(provider === 'dev' && read('TACTUS_ENV') === 'preview')
  ) {
    throw new MailConfigError('TACTUS_MAIL_PROVIDER');
  }
  const allowedFromDomains = (read('TACTUS_MAIL_FROM_DOMAINS') ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '');

  if (provider === 'dev') {
    return {
      provider,
      ...check(z.object({ allowedFromDomains: domains }), {
        allowedFromDomains,
      }),
    };
  }

  if (provider === 'ses') {
    const config = checkSesConfig({
      region: read('TACTUS_SES_REGION'),
      accessKeyId: read('TACTUS_SES_ACCESS_KEY_ID'),
      secretAccessKey: read('TACTUS_SES_SECRET_ACCESS_KEY'),
      namePrefix: read('TACTUS_SES_NAME_PREFIX'),
      allowedFromDomains,
    });
    return { provider, ...config };
  }

  const port = read('TACTUS_SMTP_PORT') ?? '';
  const insecure = read('TACTUS_SMTP_ALLOW_INSECURE');
  const config = checkSmtpConfig({
    host: read('TACTUS_SMTP_HOST'),
    port: /^\d{1,5}$/.test(port) ? Number(port) : undefined,
    security: read('TACTUS_SMTP_SECURITY'),
    ...optional('user', read('TACTUS_SMTP_USER')),
    ...optional('password', read('TACTUS_SMTP_PASSWORD')),
    ...optional(
      'allowInsecure',
      insecure === 'true' ? true : insecure === 'false' ? false : insecure,
    ),
    allowedFromDomains,
  });
  return { provider, ...config };
}
