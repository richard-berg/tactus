import { expect, test } from 'vitest';
import { mail, smtpConfig, testDeps } from './fixtures/mail.ts';
import { startSmtpServer } from './fixtures/smtp.ts';
import { createSmtpMailProvider, MailSendError } from './index.ts';

test.each([530, 534, 535, 538])(
  'SMTP reply %i is a non-retryable authentication failure',
  async (status) => {
    const server = await startSmtpServer({
      reply: { code: status, text: () => 'remote text' },
    });

    try {
      const provider = createSmtpMailProvider(
        smtpConfig(server.port),
        testDeps().deps,
      );
      try {
        const error: unknown = await provider
          .send(mail())
          .catch((reason: unknown) => reason);

        expect(error).toBeInstanceOf(MailSendError);
        expect(error).toMatchObject({
          code: 'auth_failed',
          retryable: false,
          status,
        });
        expect(error).not.toHaveProperty('cause');
        expect(server.received).toHaveLength(1);
      } finally {
        provider.close();
      }
    } finally {
      await server.close();
    }
  },
);
