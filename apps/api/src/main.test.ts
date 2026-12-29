import { FixedClock, Temporal } from '@tactus/clock';
import { createLogger, redactionPolicy } from '@tactus/observability';
import { canary, captureLogs } from '@tactus/observability/testing';
import { randomBytes } from 'node:crypto';
import * as database from '@tactus/db';
import { MondayConfig } from '@tactus/domain';
import { dbTest } from '@tactus/test-db';
import { expect, test, vi } from 'vitest';
import { FIXED_INSTANT } from './fixtures/app.ts';
import { createApiImports, startApi } from './main.ts';
import { ORG_A, ORG_B } from '@tactus/test-db/fixtures';

test('the API configures import flags and exposes only the local credential writer', () => {
  expect(createApiImports({})).not.toHaveProperty('secretWriter');
  const { imports, secretWriter } = createApiImports({
    TACTUS_MONDAY_IMPORT_ORGS: ORG_A,
    TACTUS_SECRET_STORE: 'file',
    TACTUS_SECRETS_DIR: 'unused-synthetic-secrets',
    TACTUS_SECRETS_KEY: randomBytes(32).toString('base64url'),
  });
  expect(imports.flags.connectorEnabled(ORG_A, 'monday')).toBe(true);
  expect(imports.flags.connectorEnabled(ORG_B, 'monday')).toBe(false);
  expect(
    imports.connectors?.find((c) => c.kind === 'monday')?.configSchema,
  ).toBe(MondayConfig);
  expect(Object.keys(secretWriter ?? {}).sort()).toEqual(['destroy', 'put']);
  for (const key of ['TACTUS_MONDAY_IMPORT_ORGS', 'TACTUS_SECRET_STORE']) {
    const value = canary('invalid-setting');
    expect(() => createApiImports({ [key]: value })).toThrow(
      'invalid configuration',
    );
  }
});

test('invalid configuration logs one safe fatal record before listening', async () => {
  const clock = new FixedClock(Temporal.Instant.from(FIXED_INSTANT));
  const logs = captureLogs();
  const logger = createLogger({
    clock,
    policy: redactionPolicy([]),
    destination: logs.destination,
  });
  const marker = canary('database_password');

  const server = await startApi(
    {
      DATABASE_URL: `postgres://postgres:${marker}@localhost/tactus`,
    },
    clock,
    logger,
  );

  expect(server).toBeUndefined();
  expect(logs.records()).toEqual([
    {
      level: 'fatal',
      time: FIXED_INSTANT,
      msg: 'invalid configuration',
      variable: 'DATABASE_URL',
    },
  ]);
  expect(logs.text()).not.toContain(marker);
});

dbTest('a role finding stops startup before listening', async ({ freshDb }) => {
  const clock = new FixedClock(Temporal.Instant.from(FIXED_INSTANT));
  const logs = captureLogs();
  const logger = createLogger({
    clock,
    policy: redactionPolicy([]),
    destination: logs.destination,
  });
  const findings = ['synthetic posture finding'];
  const posture = vi
    .spyOn(database, 'checkRolePosture')
    .mockResolvedValue(findings);
  try {
    const server = await startApi(
      {
        DATABASE_URL: freshDb.url('app'),
        TACTUS_APP_ORIGIN: 'https://app.example.test',
        TACTUS_AUTH_SECRET: randomBytes(32).toString('hex'),
        TACTUS_AUTH_MAIL_FROM: 'Tactus <login@mail.example.test>',
        TACTUS_MAIL_PROVIDER: 'smtp',
        TACTUS_MAIL_FROM_DOMAINS: 'mail.example.test',
        TACTUS_SMTP_HOST: 'localhost',
        TACTUS_SMTP_PORT: '1025',
        TACTUS_SMTP_SECURITY: 'none',
        TACTUS_SMTP_ALLOW_INSECURE: 'true',
      },
      clock,
      logger,
    );
    await server?.close();
    expect(server).toBeUndefined();
    expect(posture).toHaveBeenCalledTimes(1);
    expect(posture.mock.calls[0]?.[1]).toBe('app');
    expect(logs.records()).toEqual([
      {
        level: 'fatal',
        time: FIXED_INSTANT,
        msg: 'database role posture check failed',
        findings,
      },
    ]);
  } finally {
    posture.mockRestore();
  }
});
