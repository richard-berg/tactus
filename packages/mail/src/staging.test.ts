import { mkdtempDisposable, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { dbTest } from '@tactus/test-db';
import { ORG_B, SYNTHETIC_NOW } from '@tactus/test-db/fixtures';
import { expect, test } from 'vitest';
import { member, operator, setupGate } from './fixtures/evaluation.ts';
import { fakeFetch, mail, sesConfig, testDeps } from './fixtures/mail.ts';
import { startSmtpServer } from './fixtures/smtp.ts';
import {
  createMailProvider,
  createSesMailProvider,
  MailSendError,
  parseMailConfig,
  platformOnly,
} from './index.ts';

const auth = { kind: 'platform', purpose: 'auth' } as const;
const rejected = { code: 'rejected', retryable: false };
const fileAt = (dir: string) => join(dir, 'policy.json');
const replace = (
  file: string,
  recipients: string[],
  sandbox: string[] | 'disabled',
) => writeFile(file, JSON.stringify({ recipients, sandbox }));

test('platform login checks the entire SMTP envelope and the current sandbox intersection before connecting', async () => {
  await using dir = await mkdtempDisposable(join(process.cwd(), '.staging-'));
  const file = fileAt(dir.path);
  const server = await startSmtpServer();
  const { deps, logs } = testDeps();
  const marker = canary('staging-recipient');
  const allowed = marker + '@example.test';
  const login = mail({
    origin: auth,
    to: [{ address: ' ' + allowed.toUpperCase() + ' ' }],
  });
  const provider = createMailProvider(
    parseMailConfig({
      TACTUS_ENV: 'staging',
      TACTUS_STAGING_MAIL_POLICY_FILE: file,
      TACTUS_MAIL_PROVIDER: 'smtp',
      TACTUS_MAIL_FROM_DOMAINS: 'mail.example.test',
      TACTUS_SMTP_HOST: '127.0.0.1',
      TACTUS_SMTP_PORT: String(server.port),
      TACTUS_SMTP_SECURITY: 'none',
      TACTUS_SMTP_ALLOW_INSECURE: 'true',
    }),
    deps,
  );
  try {
    const sender = platformOnly(provider);
    await replace(file, [allowed], [member]);
    await expect(sender.send(login)).rejects.toMatchObject(rejected);
    await replace(file, [allowed], [allowed, member]);
    for (const field of ['to', 'cc', 'bcc'] as const) {
      for (const address of [
        member,
        marker + '+tag@example.test',
        allowed + '.evil',
      ]) {
        const mixed = {
          ...login,
          [field]: [
            ...(field === 'to' ? login.to : []),
            { address, name: allowed },
          ],
        };
        await expect(sender.send(mixed)).rejects.toMatchObject(rejected);
      }
    }
    expect(server.connections()).toBe(0);
    await sender.send(login);
    await replace(file, [], 'disabled');
    await expect(sender.send(login)).rejects.toMatchObject(rejected);
    expect(server.received).toHaveLength(1);
    expectNoCanaries(logs.text(), [marker]);
  } finally {
    provider.close?.();
    await server.close();
  }
});

test('SES rechecks after a retryable failure, and never reuses a last good policy on file or parse errors', async () => {
  await using dir = await mkdtempDisposable(join(process.cwd(), '.staging-'));
  const marker = canary('staging-policy');
  const file = join(dir.path, marker);
  const { fetch, requests } = fakeFetch(
    () => new Response(null, { status: 503 }),
  );
  const { deps, logs } = testDeps(fetch);
  const sender = platformOnly(
    createSesMailProvider({ ...sesConfig, stagingPolicyFile: file }, deps),
  );
  const login = mail({ origin: auth, to: [{ address: operator }] });
  const invalid = async () => {
    const error: unknown = await sender
      .send(login)
      .catch((error: unknown) => error);
    expect(error).toBeInstanceOf(MailSendError);
    expect(error).toMatchObject({ code: 'config', retryable: false });
    expectNoCanaries(error, [marker]);
  };
  await invalid();
  await replace(file, [operator], 'disabled');
  await expect(sender.send(login)).rejects.toMatchObject({
    code: 'unavailable',
    retryable: true,
  });
  await replace(file, [member], [operator]);
  await expect(sender.send(login)).rejects.toMatchObject(rejected);
  for (const bad of [
    marker,
    JSON.stringify({ recipients: [operator] }),
    JSON.stringify({ recipients: [operator, marker], sandbox: 'disabled' }),
    JSON.stringify({ recipients: [operator], sandbox: null }),
    JSON.stringify({
      recipients: [operator],
      sandbox: 'disabled',
      extra: marker,
    }),
  ]) {
    await writeFile(file, bad);
    await invalid();
  }
  expect(requests).toHaveLength(1);
  expectNoCanaries(logs.text(), [marker, operator]);
});

dbTest(
  'staging can restrict but never widen live, evaluation or replay delivery',
  async ({ freshDb }) => {
    await using dir = await mkdtempDisposable(join(process.cwd(), '.staging-'));
    const file = fileAt(dir.path);
    const { send, allow, captured } = await setupGate(freshDb);
    const { fetch, requests } = fakeFetch();
    const provider = createSesMailProvider(
      { ...sesConfig, stagingPolicyFile: file },
      testDeps(fetch).deps,
    );
    const copies = { bcc: [{ address: operator }] };
    await allow();
    await replace(file, [member], 'disabled');
    // The org allows only the Bcc recipient. Staging allows only the To.
    await expect(send(copies, {}, provider)).rejects.toMatchObject(rejected);
    expect(await captured()).toEqual([]);
    await expect(
      send(copies, { orgId: ORG_B }, provider),
    ).rejects.toMatchObject(rejected);
    expect(requests).toHaveLength(0);
    await replace(file, [operator, member], [operator]);
    await expect(send(copies, {}, provider)).resolves.toMatchObject({
      sentTo: [operator],
      capturedTo: [member],
    });
    expect(JSON.parse(requests[0]?.body ?? '')).toMatchObject({
      Destination: {
        ToAddresses: [],
        CcAddresses: [],
        BccAddresses: [operator],
      },
    });
    await expect(send({}, { orgId: ORG_B }, provider)).rejects.toMatchObject(
      rejected,
    );
    await replace(file, [member], 'disabled');
    await expect(send({}, { orgId: ORG_B }, provider)).resolves.toMatchObject({
      sentTo: [member],
    });
    await expect(
      send({}, { orgId: ORG_B, replay: { asOf: SYNTHETIC_NOW } }, provider),
    ).resolves.toMatchObject({
      sentTo: [],
      capturedTo: [member],
    });
    expect(requests).toHaveLength(2);
  },
);
