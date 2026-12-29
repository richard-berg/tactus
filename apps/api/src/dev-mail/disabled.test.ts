import { randomBytes } from 'node:crypto';
import { FixedClock } from '@tactus/clock';
import { createLogger, redactionPolicy } from '@tactus/observability';
import { dbTest } from '@tactus/test-db';
import { SYNTHETIC_NOW } from '@tactus/test-db/fixtures';
import { expect, vi } from 'vitest';
import * as api from '../app.ts';
import { startApi } from '../main.ts';
import * as server from '../server.ts';

const loaded = vi.hoisted(() => vi.fn());
vi.mock('./index.ts', () => {
  loaded();
  throw new Error('Unexpected preview module load');
});

dbTest(
  'staging and SMTP previews never load preview mail or serve its page',
  async ({ freshDb }) => {
    const clock = new FixedClock(SYNTHETIC_NOW);
    const logger = createLogger({
      clock,
      policy: redactionPolicy([]),
      destination: { write() {} },
    });
    const created = vi.spyOn(api, 'createApp');
    const listen = vi
      .spyOn(server, 'startServer')
      .mockResolvedValue({ port: 8080, close: () => Promise.resolve() });
    try {
      for (const TACTUS_ENV of ['staging', 'preview']) {
        const running = await startApi(
          {
            TACTUS_ENV,
            DATABASE_URL: freshDb.url('app'),
            TACTUS_APP_ORIGIN: 'https://app.example.test',
            TACTUS_AUTH_SECRET: randomBytes(32).toString('hex'),
            TACTUS_AUTH_MAIL_FROM: 'login@mail.example.test',
            TACTUS_MAIL_PROVIDER: 'smtp',
            TACTUS_MAIL_FROM_DOMAINS: 'mail.example.test',
            TACTUS_SMTP_HOST: 'smtp.invalid',
            TACTUS_SMTP_PORT: '587',
            TACTUS_SMTP_SECURITY: 'starttls',
          },
          clock,
          logger,
        );
        try {
          const result = created.mock.results.at(-1);
          if (!running || result?.type !== 'return')
            throw new Error('Expected a running app');
          expect((await result.value.request('/dev/mail')).status).toBe(404);
        } finally {
          await running?.close();
        }
      }
      expect(loaded).not.toHaveBeenCalled();
      expect(listen).toHaveBeenCalledTimes(2);
    } finally {
      vi.restoreAllMocks();
    }
  },
);
