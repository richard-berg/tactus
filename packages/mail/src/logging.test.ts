import { describe, expect, test } from 'vitest';
import {
  fakeFetch,
  mail,
  NOW,
  ORG_ID,
  sesConfig,
  testDeps,
} from './fixtures/mail.ts';
import { createSesMailProvider } from './index.ts';

const everyone = {
  cc: [{ address: 'cc@example.test', name: 'Carbon' }],
  bcc: [{ address: 'bcc@example.test' }],
  replyTo: [{ address: 'reply@example.test' }],
  tags: { kind: 'digest' },
};
const ADDRESSES = [
  'notify@mail.example.test',
  'member@example.test',
  'cc@example.test',
  'bcc@example.test',
  'reply@example.test',
];
const none = (text: string) => {
  for (const value of [...ADDRESSES, 'Synthetic', 'Rehearsal', 'digest']) {
    expect(text).not.toContain(value);
  }
};

describe('logging', () => {
  test('one success logs one info record', async () => {
    const { deps, logs } = testDeps(fakeFetch().fetch);
    await createSesMailProvider(sesConfig, deps).send(mail(everyone));
    expect(logs.records()).toEqual([
      {
        level: 'info',
        time: NOW,
        msg: 'mail sent',
        provider: 'ses',
        origin: 'org',
        orgId: ORG_ID,
        stream: 'transactional',
        recipients: 3,
        providerMessageId: 'ses-message-1',
      },
    ]);
    none(logs.text());
  });

  test('one failure logs one warn record', async () => {
    const { deps, logs } = testDeps(
      fakeFetch(() => new Response('', { status: 429 })).fetch,
    );
    await expect(
      createSesMailProvider(sesConfig, deps).send(mail(everyone)),
    ).rejects.toThrow();
    expect(logs.records()).toEqual([
      {
        level: 'warn',
        time: NOW,
        msg: 'mail send failed',
        provider: 'ses',
        origin: 'org',
        orgId: ORG_ID,
        code: 'throttled',
        retryable: true,
        status: 429,
      },
    ]);
    none(logs.text());
  });

  test('an invalid message logs one warn record, with no unvalidated value', async () => {
    const { deps, logs } = testDeps();
    await expect(
      createSesMailProvider(sesConfig, deps).send(
        mail({ origin: { kind: 'org', orgId: 'member@example.test' } }),
      ),
    ).rejects.toThrow();
    expect(logs.records()).toEqual([
      {
        level: 'warn',
        time: NOW,
        msg: 'mail send failed',
        provider: 'ses',
        code: 'invalid_message',
        retryable: false,
      },
    ]);
  });

  test('a platform message has no orgId', async () => {
    const { deps, logs } = testDeps(fakeFetch().fetch);
    await createSesMailProvider(sesConfig, deps).send(
      mail({ origin: { kind: 'platform', purpose: 'auth' } }),
    );
    expect(logs.records()).toEqual([
      expect.objectContaining({ origin: 'platform' }),
    ]);
    expect(logs.records()[0]).not.toHaveProperty('orgId');
  });
});
