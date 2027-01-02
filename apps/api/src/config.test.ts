import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import { AppError } from '@tactus/observability';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { describe, expect, test } from 'vitest';
import { ConfigError, parseAppConfig } from './config.ts';

function validEnv(): Record<string, string | undefined> {
  return {
    DATABASE_URL: 'postgresql://tactus_app:synthetic@localhost:5432/tactus',
    TACTUS_APP_ORIGIN: 'https://app.example.test',
    TACTUS_AUTH_SECRET: randomBytes(32).toString('hex'),
    TACTUS_AUTH_MAIL_FROM: 'Tactus <login@mail.example.test>',
    TACTUS_MAIL_PROVIDER: 'smtp',
    TACTUS_MAIL_FROM_DOMAINS: 'mail.example.test,other.example.test',
    TACTUS_SMTP_HOST: 'localhost',
    TACTUS_SMTP_PORT: '1025',
    TACTUS_SMTP_SECURITY: 'none',
    TACTUS_SMTP_ALLOW_INSECURE: 'true',
  };
}

function rejected(variable: string, value: string | undefined): ConfigError {
  try {
    parseAppConfig({ ...validEnv(), [variable]: value });
  } catch (error) {
    if (!(error instanceof ConfigError)) {
      throw error;
    }

    expect(error).toBeInstanceOf(AppError);
    expect(error.message).toBe('invalid configuration');
    expect(error.details).toEqual({ variable });
    expect(error.cause).toBeUndefined();
    return error;
  }
  throw new Error('expected configuration rejection');
}

const hosted =
  'postgresql://tactus_app:synthetic@db.example.test/tactus?sslmode=verify-full';

describe('parseAppConfig', () => {
  test.each(['staging', 'production'])(
    '%s rejects unverified database URLs before mail setup',
    (env) => {
      for (const value of [
        validEnv()['DATABASE_URL'],
        hosted.replace('verify-full', 'require'),
        hosted.replace('synthetic', ''),
        hosted + '&ssl=false',
      ]) {
        expect(() =>
          parseAppConfig({
            ...validEnv(),
            TACTUS_ENV: env,
            DATABASE_URL: value,
          }),
        ).toThrow(
          expect.objectContaining({
            details: { variable: 'DATABASE_URL' },
          }) as Error,
        );
      }
    },
  );

  test('existing callers default to local and only explicit preview permits dev mail', () => {
    expect(parseAppConfig(validEnv()).env).toBe('local');
    rejected('TACTUS_MAIL_PROVIDER', 'dev');
    for (const value of ['', 'unknown', 'Preview', 'preview '])
      rejected('TACTUS_ENV', value);
    expect(parseAppConfig({ ...validEnv(), TACTUS_ENV: 'local' }).env).toBe(
      'local',
    );
    expect(
      parseAppConfig({
        ...validEnv(),
        TACTUS_ENV: 'production',
        DATABASE_URL: hosted,
      }).env,
    ).toBe('production');
    expect(
      parseAppConfig({
        ...validEnv(),
        TACTUS_ENV: 'preview',
        TACTUS_MAIL_PROVIDER: 'dev',
      }),
    ).toMatchObject({
      env: 'preview',
      mail: { provider: 'dev' },
    });
  });

  test('preview refuses network delivery and staging requires a policy path', () => {
    expect(() =>
      parseAppConfig({ ...validEnv(), TACTUS_ENV: 'preview' }),
    ).toThrow(
      expect.objectContaining({
        details: { variable: 'TACTUS_MAIL_PROVIDER' },
      }) as Error,
    );
    const staging = {
      ...validEnv(),
      TACTUS_ENV: 'staging',
      DATABASE_URL: hosted,
    };
    expect(() => parseAppConfig(staging)).toThrow(
      expect.objectContaining({
        details: { variable: 'TACTUS_STAGING_MAIL_POLICY_FILE' },
      }) as Error,
    );
    const file = '/run/tactus/staging.json';
    expect(
      parseAppConfig({ ...staging, TACTUS_STAGING_MAIL_POLICY_FILE: file }),
    ).toMatchObject({
      env: 'staging',
      mail: { provider: 'smtp', stagingPolicyFile: file },
    });
  });

  test('returns typed application and mail settings', () => {
    const env = validEnv();
    const config = parseAppConfig(env);

    expect(config.databaseUrl).toBe(env['DATABASE_URL']);
    expect(config.appOrigin).toBe('https://app.example.test');
    expect(config.auth.secret).toBe(env['TACTUS_AUTH_SECRET']);
    expect(config.auth.edgeSecret).toBeUndefined();
    expect(config.auth.mailFrom).toEqual({
      name: 'Tactus',
      address: 'login@mail.example.test',
    });
    expect(config.mail).toMatchObject({
      provider: 'smtp',
      port: 1025,
      allowedFromDomains: ['mail.example.test', 'other.example.test'],
    });
  });

  test('accepts a separate notification domain and leaves it unset without configuration', () => {
    expect(parseAppConfig(validEnv()).notifyMailDomain).toBeUndefined();
    const config = parseAppConfig({
      ...validEnv(),
      TACTUS_NOTIFY_MAIL_DOMAIN: 'notify.example.test',
      TACTUS_MAIL_FROM_DOMAINS: 'mail.example.test,org-a.notify.example.test',
    });
    expect(config.notifyMailDomain).toBe('notify.example.test');
    expect(config.auth.mailFrom.address).toBe('login@mail.example.test');
  });

  test.each(['', 'https://notify.example.test', 'notify..example.test'])(
    'rejects an invalid notification domain',
    (value) => {
      rejected('TACTUS_NOTIFY_MAIL_DOMAIN', value);
    },
  );

  test('does not read the worker bootstrap list', () => {
    const env = validEnv();
    Object.defineProperty(env, 'TACTUS_BOOTSTRAP_EMAILS', {
      get() {
        throw new Error('worker configuration accessed');
      },
    });
    expect(() => parseAppConfig(env)).not.toThrow();
  });

  test.each([
    'DATABASE_URL',
    'TACTUS_APP_ORIGIN',
    'TACTUS_AUTH_SECRET',
    'TACTUS_AUTH_MAIL_FROM',
    'TACTUS_MAIL_PROVIDER',
    'TACTUS_MAIL_FROM_DOMAINS',
    'TACTUS_SMTP_HOST',
    'TACTUS_SMTP_PORT',
    'TACTUS_SMTP_SECURITY',
  ])('rejects missing %s', (variable) => {
    rejected(variable, undefined);
  });

  test.each([
    'postgres://tactus_app@localhost/tactus',
    'postgresql://tactus_app:p%40ss@db.example.test/tactus?sslmode=require',
  ])('accepts an application connection string', (value) => {
    expect(
      parseAppConfig({ ...validEnv(), DATABASE_URL: value }).databaseUrl,
    ).toBe(value);
  });

  test.each([
    '',
    'invalid',
    'https://tactus_app@localhost/tactus',
    'postgres://localhost/tactus',
    'postgres://postgres@localhost/tactus',
    'postgres://tactus_worker@localhost/tactus',
    'postgres://tactus_app@localhost/',
    'postgres://tactus_app@localhost:99999/tactus',
    'postgres://tactus_app@localhost/tactus?user=postgres',
    'postgres://tactus_app@localhost/tactus?%75ser=postgres',
    'postgres://tactus_app@localhost/tactus?options=-crole%3Dpostgres',
    'postgres://tactus_app@localhost/tactus#fragment',
    'postgres://tactus_app@localhost/..',
    'postgres://tactus_app@localhost/%2e',
  ])('rejects a malformed or non-app connection string', (value) => {
    rejected('DATABASE_URL', value);
  });

  test.each([
    ['https://app.example.test', 'https://app.example.test'],
    ['https://APP.example.test:443/', 'https://app.example.test'],
    ['https://app.example.test:8443', 'https://app.example.test:8443'],
    ['http://localhost:3000', 'http://localhost:3000'],
    ['http://127.0.0.1:8080', 'http://127.0.0.1:8080'],
  ])('normalizes the origin %s', (value, expected) => {
    const config = parseAppConfig({ ...validEnv(), TACTUS_APP_ORIGIN: value });
    expect(config.appOrigin).toBe(expected);
  });

  test.each([
    '',
    'http://example.test',
    'http://localhost.example.test',
    'http://localhost.',
    'http://127.0.0.2',
    'http://127.1',
    'http://2130706433',
    'http://[::1]',
    'ftp://localhost',
    'https://',
    'https://user:password@app.example.test',
    'https://@app.example.test',
    'https://app.example.test/path',
    'https://app.example.test/../',
    'https://app.example.test/%2e',
    'https://app.example.test?',
    'https://app.example.test#',
    'https://app.example.test:0',
    'https://app.example.test:65536',
    'https://app.example.test:',
    'https://app..example.test',
    'https://app.example.test\\path',
    ' https://app.example.test',
    'https://app.example.test\n',
  ])('rejects an invalid origin', (value) => {
    rejected('TACTUS_APP_ORIGIN', value);
  });

  test.each([
    Buffer.alloc(32, 0xab).toString('hex'),
    Buffer.alloc(32, 0xab).toString('hex').toUpperCase(),
    Buffer.alloc(32, 0xff).toString('base64'),
    Buffer.alloc(33, 0xff).toString('base64'),
    Buffer.alloc(64, 0xff).toString('base64'),
    Buffer.alloc(48, 0xff).toString('base64url'),
  ])('preserves a valid encoded secret', (value) => {
    const config = parseAppConfig({ ...validEnv(), TACTUS_AUTH_SECRET: value });
    expect(config.auth.secret).toBe(value);
  });

  test.each([
    '',
    'ab'.repeat(16),
    'ab'.repeat(31),
    'a'.repeat(63),
    'a'.repeat(65),
    Buffer.alloc(16, 0xff).toString('base64'),
    Buffer.alloc(31, 0xff).toString('base64'),
    '/'.repeat(42) + '9=',
    '/'.repeat(43),
    '/'.repeat(43) + '==',
    '/'.repeat(44) + '!',
    '/'.repeat(22) + ' ' + '/'.repeat(22),
    '_'.repeat(44),
    'ab'.repeat(32) + '\n',
  ])('rejects a short or malformed encoded secret', (value) => {
    rejected('TACTUS_AUTH_SECRET', value);
  });

  test.each([
    'x'.repeat(32),
    Buffer.alloc(48, 0xfb).toString('base64'),
    Buffer.alloc(48, 0xfb).toString('base64url'),
  ])(
    'preserves the edge header value without enabling IP header trust',
    (value) => {
      const { auth } = parseAppConfig({
        ...validEnv(),
        TACTUS_EDGE_SECRET: value,
      });
      expect(auth.edgeSecret).toBe(value);
      expect(auth.clientIpHeader).toBeUndefined();
    },
  );

  test.each([
    '',
    'x'.repeat(31),
    ' '.repeat(32),
    'é'.repeat(32),
    ...[' ', '\t', '\r', '\n', '\0', ','].map((char) => 'x'.repeat(32) + char),
  ])('rejects a short or ambiguous edge header value', (value) => {
    rejected('TACTUS_EDGE_SECRET', value);
  });

  test('invariant 10: an invalid edge secret discloses only the variable name', () => {
    const marker = canary('edge');
    expectNoCanaries(rejected('TACTUS_EDGE_SECRET', marker), [marker]);
  });

  test('accepts a bare address and matches domains case-insensitively', () => {
    const config = parseAppConfig({
      ...validEnv(),
      TACTUS_AUTH_MAIL_FROM: 'login@MAIL.example.test',
    });
    expect(config.auth.mailFrom).toEqual({
      address: 'login@MAIL.example.test',
    });
  });

  test.each([
    '',
    'login@example.test',
    'login@sub.mail.example.test',
    'login@evilmail.example.test',
    'login@mail.example.test.evil.test',
    'Tactus <>',
    '<login@mail.example.test>',
    'Tactus <invalid>',
    'Tactus <login@mail.example.test> trailing',
    ' Tactus <login@mail.example.test>',
    'Tactus <login@mail.example.test>\r\nBcc: other@example.test',
    'Tactus\nName <login@mail.example.test>',
    'Tactus\u0000Name <login@mail.example.test>',
    'one@mail.example.test, two@mail.example.test',
    'One <one@mail.example.test>, Two <two@mail.example.test>',
  ])('rejects invalid or unauthorized From headers', (value) => {
    rejected('TACTUS_AUTH_MAIL_FROM', value);
  });

  test('translates mail configuration errors to ConfigError', () => {
    rejected('TACTUS_SMTP_PORT', 'invalid');
    rejected('TACTUS_SMTP_ALLOW_INSECURE', 'false');
    rejected('TACTUS_MAIL_PROVIDER', 'unknown');
  });

  test.each([
    'DATABASE_URL',
    'TACTUS_APP_ORIGIN',
    'TACTUS_AUTH_SECRET',
    'TACTUS_CLIENT_IP_HEADER',
    'TACTUS_AUTH_MAIL_FROM',
    'TACTUS_NOTIFY_MAIL_DOMAIN',
    'TACTUS_SMTP_PORT',
    'TACTUS_MAIL_PROVIDER',
  ])('invariant 10: %s errors disclose no supplied value', (variable) => {
    const marker = canary('configuration');
    const value = `invalid:${marker}`;
    const error = rejected(variable, value);

    expect(error.message).not.toContain(marker);
    expect(error.stack).not.toContain(marker);
    expect(JSON.stringify(error)).not.toContain(marker);
    expect(JSON.stringify(error.details)).not.toContain(marker);
  });
});

test('the trusted IP header is an explicit, single HTTP field name', () => {
  expect(parseAppConfig(validEnv()).auth.clientIpHeader).toBeUndefined();
  expect(
    parseAppConfig({
      ...validEnv(),
      TACTUS_CLIENT_IP_HEADER: 'CF-Connecting-IP',
    }).auth.clientIpHeader,
  ).toBe('cf-connecting-ip');
  for (const value of ['', 'x-a,x-b', 'x-a: b', 'x-a\nx-b'])
    rejected('TACTUS_CLIENT_IP_HEADER', value);
});
