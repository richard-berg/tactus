import { describe, expect, test } from 'vitest';
import { sesConfig, testDeps } from './fixtures/mail.ts';
import {
  createMailProvider,
  createSesMailProvider,
  MailConfigError,
  parseMailConfig,
} from './index.ts';

const SES = {
  TACTUS_MAIL_PROVIDER: 'ses',
  TACTUS_MAIL_FROM_DOMAINS: 'Mail.Example.Test, other.example.test',
  TACTUS_SES_REGION: 'eu-central-1',
  TACTUS_SES_ACCESS_KEY_ID: 'AKIASYNTHETIC',
  TACTUS_SES_SECRET_ACCESS_KEY: 'planted-secret-value',
  TACTUS_SES_NAME_PREFIX: 'tactus-test',
};
const SMTP = {
  TACTUS_MAIL_PROVIDER: 'smtp',
  TACTUS_MAIL_FROM_DOMAINS: 'mail.example.test',
  TACTUS_SMTP_HOST: 'planted-host.example.test',
  TACTUS_SMTP_PORT: '587',
  TACTUS_SMTP_SECURITY: 'starttls',
  TACTUS_SMTP_USER: 'planted-user',
  TACTUS_SMTP_PASSWORD: 'planted-password',
};

describe('parseMailConfig', () => {
  test('dev requires preview and valid sender domains, and reads no network credentials', () => {
    const env = {
      TACTUS_ENV: 'preview',
      TACTUS_MAIL_PROVIDER: 'dev',
      TACTUS_MAIL_FROM_DOMAINS: 'MAIL.example.test',
    };
    for (const key of [...Object.keys(SES), ...Object.keys(SMTP)]) {
      if (/^TACTUS_(SES|SMTP)_/.test(key))
        Object.defineProperty(env, key, {
          get() {
            throw new Error('unexpected transport configuration');
          },
        });
    }
    const parsed = parseMailConfig(env);
    expect(parsed).toEqual({
      provider: 'dev',
      allowedFromDomains: ['mail.example.test'],
    });
    // The worker and real-send CLI cannot fall through to SMTP.
    expect(() => createMailProvider(parsed, testDeps().deps)).toThrow(
      MailConfigError,
    );
    for (const value of [undefined, '', 'not a domain']) {
      expect(() =>
        parseMailConfig({ ...env, TACTUS_MAIL_FROM_DOMAINS: value }),
      ).toThrow(
        expect.objectContaining({
          details: { variable: 'TACTUS_MAIL_FROM_DOMAINS' },
        }) as Error,
      );
    }
  });

  test.each([
    undefined,
    '',
    'local',
    'staging',
    'production',
    'Preview',
    'preview ',
  ])('refuses dev with TACTUS_ENV=%j', (TACTUS_ENV) => {
    expect(() =>
      parseMailConfig({ TACTUS_ENV, TACTUS_MAIL_PROVIDER: 'dev' }),
    ).toThrow(
      expect.objectContaining({
        name: 'MailConfigError',
        details: { variable: 'TACTUS_MAIL_PROVIDER' },
      }) as Error,
    );
  });

  for (const env of [SES, SMTP]) {
    test(`${env.TACTUS_MAIL_PROVIDER} refuses preview, ambiguous environments and missing staging policy`, () => {
      for (const TACTUS_ENV of ['preview', 'Staging', 'staging ', '']) {
        expect(() => parseMailConfig({ ...env, TACTUS_ENV })).toThrow(
          MailConfigError,
        );
      }
      for (const TACTUS_STAGING_MAIL_POLICY_FILE of [
        undefined,
        '',
        'relative/path',
      ]) {
        expect(() =>
          parseMailConfig({
            ...env,
            TACTUS_ENV: 'staging',
            TACTUS_STAGING_MAIL_POLICY_FILE,
          }),
        ).toThrow(
          expect.objectContaining({
            details: { variable: 'TACTUS_STAGING_MAIL_POLICY_FILE' },
          }) as Error,
        );
      }
      const file = '/run/tactus/policy.json';
      expect(() =>
        parseMailConfig({ ...env, TACTUS_STAGING_MAIL_POLICY_FILE: file }),
      ).toThrow(MailConfigError);
      expect(
        parseMailConfig({
          ...env,
          TACTUS_ENV: 'staging',
          TACTUS_STAGING_MAIL_POLICY_FILE: file,
        }),
      ).toMatchObject({
        stagingPolicyFile: file,
      });
    });
  }

  test('the hosted staging SES identity cannot inherit unrestricted local defaults', () => {
    const namePrefix = 'tactus-staging';
    expect(() =>
      parseMailConfig({ ...SES, TACTUS_SES_NAME_PREFIX: namePrefix }),
    ).toThrow(MailConfigError);
    expect(() =>
      createSesMailProvider({ ...sesConfig, namePrefix }, testDeps().deps),
    ).toThrow(MailConfigError);
    expect(
      parseMailConfig({
        ...SES,
        TACTUS_SES_NAME_PREFIX: namePrefix,
        TACTUS_ENV: 'staging',
        TACTUS_STAGING_MAIL_POLICY_FILE: '/run/tactus/policy.json',
      }),
    ).toMatchObject({ namePrefix });
  });

  test('accepts a full SES set', () => {
    expect(parseMailConfig(SES)).toEqual({
      provider: 'ses',
      region: 'eu-central-1',
      accessKeyId: 'AKIASYNTHETIC',
      secretAccessKey: 'planted-secret-value',
      namePrefix: 'tactus-test',
      allowedFromDomains: ['mail.example.test', 'other.example.test'],
    });
  });

  test('accepts a full SMTP set', () => {
    expect(parseMailConfig(SMTP)).toEqual({
      provider: 'smtp',
      host: 'planted-host.example.test',
      port: 587,
      security: 'starttls',
      user: 'planted-user',
      password: 'planted-password',
      allowedFromDomains: ['mail.example.test'],
    });
  });

  test('accepts Mailpit: plaintext, no user, allowed explicitly', () => {
    expect(
      parseMailConfig({
        TACTUS_MAIL_PROVIDER: 'smtp',
        TACTUS_MAIL_FROM_DOMAINS: 'mail.example.test',
        TACTUS_SMTP_HOST: 'mailpit',
        TACTUS_SMTP_PORT: '1025',
        TACTUS_SMTP_SECURITY: 'none',
        TACTUS_SMTP_ALLOW_INSECURE: 'true',
        TACTUS_SMTP_USER: '',
      }),
    ).toEqual({
      provider: 'smtp',
      host: 'mailpit',
      port: 1025,
      security: 'none',
      allowInsecure: true,
      allowedFromDomains: ['mail.example.test'],
    });
  });

  const invalid = (
    base: Record<string, string>,
    variable: string,
    value?: string,
  ) => [variable, value, base] as const;

  test.each([
    invalid(SES, 'TACTUS_MAIL_PROVIDER'),
    invalid(SES, 'TACTUS_MAIL_PROVIDER', 'sendmail'),
    invalid(SES, 'TACTUS_MAIL_FROM_DOMAINS'),
    invalid(SES, 'TACTUS_MAIL_FROM_DOMAINS', ' , '),
    invalid(SES, 'TACTUS_MAIL_FROM_DOMAINS', 'test'),
    invalid(SES, 'TACTUS_MAIL_FROM_DOMAINS', 'a@mail.example.test'),
    invalid(SES, 'TACTUS_SES_REGION'),
    invalid(SES, 'TACTUS_SES_REGION', 'planted-region.evil.test'),
    invalid(SES, 'TACTUS_SES_ACCESS_KEY_ID'),
    invalid(SES, 'TACTUS_SES_SECRET_ACCESS_KEY'),
    invalid(SES, 'TACTUS_SES_SECRET_ACCESS_KEY', 'planted secret\n'),
    invalid(SES, 'TACTUS_SES_NAME_PREFIX'),
    invalid(SES, 'TACTUS_SES_NAME_PREFIX', 'Planted_Prefix'),
    invalid(SMTP, 'TACTUS_SMTP_HOST'),
    invalid(SMTP, 'TACTUS_SMTP_HOST', 'planted host\r\n'),
    invalid(SMTP, 'TACTUS_SMTP_PORT'),
    invalid(SMTP, 'TACTUS_SMTP_PORT', '0'),
    invalid(SMTP, 'TACTUS_SMTP_PORT', '65536'),
    invalid(SMTP, 'TACTUS_SMTP_PORT', '25abc'),
    invalid(SMTP, 'TACTUS_SMTP_SECURITY'),
    invalid(SMTP, 'TACTUS_SMTP_SECURITY', 'ssl'),
    invalid(SMTP, 'TACTUS_SMTP_USER'),
    invalid(SMTP, 'TACTUS_SMTP_PASSWORD'),
    invalid(SMTP, 'TACTUS_SMTP_ALLOW_INSECURE', 'yes'),
  ])('%s = %j is named, and no value is echoed', (variable, value, base) => {
    const env: Record<string, string | undefined> = {
      ...base,
      [variable]: value,
    };
    let error: unknown;
    try {
      parseMailConfig(env);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(MailConfigError);
    const thrown = error as MailConfigError;
    expect(thrown.message).toBe('invalid mail configuration');
    expect(thrown.details).toEqual({ variable });
    expect(thrown).not.toHaveProperty('cause');
    expect(thrown.stack).not.toContain('planted');
  });

  test('none without allowInsecure names TACTUS_SMTP_ALLOW_INSECURE', () => {
    expect(() =>
      parseMailConfig({ ...SMTP, TACTUS_SMTP_SECURITY: 'none' }),
    ).toThrow(
      expect.objectContaining({
        details: { variable: 'TACTUS_SMTP_ALLOW_INSECURE' },
      }) as Error,
    );
  });

  test('createMailProvider() returns the configured provider', () => {
    const { deps } = testDeps();
    expect(createMailProvider(parseMailConfig(SES), deps).kind).toBe('ses');
    const smtp = createMailProvider(parseMailConfig(SMTP), deps);
    expect(smtp.kind).toBe('smtp');
    smtp.close?.();
  });
});
