import { describe, expect, test } from 'vitest';
import { testDeps } from './fixtures/mail.ts';
import { startSmtpServer } from './fixtures/smtp.ts';
import { sendTest } from './send-test.ts';
import { decodeMime } from './testing.ts';

const env = (port: number) => ({
  TACTUS_MAIL_PROVIDER: 'smtp',
  TACTUS_MAIL_FROM_DOMAINS: 'mail.example.test',
  TACTUS_SMTP_HOST: '127.0.0.1',
  TACTUS_SMTP_PORT: String(port),
  TACTUS_SMTP_SECURITY: 'none',
  TACTUS_SMTP_ALLOW_INSECURE: 'true',
});

describe('send-test', () => {
  test('sends one platform message and reports its IDs', async () => {
    const server = await startSmtpServer();
    try {
      const { deps, logs } = testDeps();
      const result = await sendTest(
        env(server.port),
        ['--to', 'operator@example.test'],
        deps,
      );
      expect(server.received).toMatchObject([
        { from: 'notify@mail.example.test', to: ['operator@example.test'] },
      ]);
      const decoded = await decodeMime(server.received[0]?.data ?? '');
      expect(decoded.headers['subject']).toBe('Tactus test message');
      expect(logs.records()).toContainEqual(
        expect.objectContaining({
          msg: 'test message sent',
          providerMessageId: result.providerMessageId,
          messageId: result.messageId,
        }),
      );
      expect(logs.records()).toContainEqual(
        expect.objectContaining({ msg: 'mail sent', origin: 'platform' }),
      );
      expect(logs.text()).not.toContain('operator@example.test');
    } finally {
      await server.close();
    }
  });

  test('--from overrides the sender', async () => {
    const server = await startSmtpServer();
    try {
      await sendTest(
        env(server.port),
        ['--to', 'operator@example.test', '--from', 'me@sub.mail.example.test'],
        testDeps().deps,
      );
      expect(server.received).toMatchObject([
        { from: 'me@sub.mail.example.test' },
      ]);
    } finally {
      await server.close();
    }
  });

  test('without --to it fails and sends nothing', async () => {
    await expect(sendTest(env(25), [], testDeps().deps)).rejects.toThrow(
      'usage',
    );
  });
});
