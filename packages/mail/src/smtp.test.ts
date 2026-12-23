import { createServer, type AddressInfo, type Socket } from 'node:net';
import tls from 'node:tls';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from 'vitest';
import { mail, smtpConfig, testDeps } from './fixtures/mail.ts';
import {
  certificate,
  startSmtpServer,
  type TestServer,
  type TestServerOptions,
} from './fixtures/smtp.ts';
import {
  createSmtpMailProvider,
  MailSendError,
  type SmtpConfig,
} from './index.ts';

const built = vi.hoisted(() => [] as { raw: Uint8Array; messageId: string }[]);
vi.mock('./mime.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('./mime.ts')>();
  return {
    ...original,
    buildMime: async (...args: Parameters<typeof original.buildMime>) => {
      const result = await original.buildMime(...args);
      built.push(result);
      return result;
    },
  };
});

const open: { close(): unknown }[] = [];
afterEach(async () => {
  for (const item of open.splice(0).reverse()) await item.close();
});

async function server(options?: TestServerOptions): Promise<TestServer> {
  const started = await startSmtpServer(options);
  open.push(started);
  return started;
}

function provider(port: number, config: Partial<SmtpConfig> = {}) {
  const made = createSmtpMailProvider(
    { ...smtpConfig(port), ...config },
    testDeps().deps,
  );
  open.push(made);
  return made;
}

const failure = (
  port: number,
  config: Partial<SmtpConfig> = {},
): Promise<unknown> =>
  provider(port, config)
    .send(mail())
    .catch((e: unknown) => e);

/** Trusts the test certificate, as a CA the operator installed would be. */
const defaults = tls.getCACertificates('default');
const trust = () => {
  tls.setDefaultCACertificates([...defaults, certificate.cert]);
};
afterAll(() => {
  tls.setDefaultCACertificates(defaults);
});

describe('untrusted certificate', () => {
  test.each(['tls', 'starttls'] as const)(
    '%s fails as unavailable and sends nothing',
    async (security) => {
      const { port, received } = await server({ secure: security === 'tls' });
      const error = await failure(port, { security, allowInsecure: false });
      expect(error).toBeInstanceOf(MailSendError);
      expect(error).toMatchObject({ code: 'unavailable', retryable: true });
      expect(received).toHaveLength(0);
    },
  );
});

describe('SMTP', () => {
  beforeAll(trust);

  test.each(['tls', 'starttls'] as const)(
    '%s sends over an encrypted session',
    async (security) => {
      const { port, received } = await server({ secure: security === 'tls' });
      await provider(port, { security, allowInsecure: false }).send(mail());
      expect(received).toMatchObject([{ secure: true }]);
    },
  );

  test('starttls against a server without STARTTLS is unavailable, and no DATA is sent', async () => {
    const { port, received } = await server({ offerStartTls: false });
    const error = await failure(port, { security: 'starttls' });
    expect(error).toMatchObject({ code: 'unavailable', retryable: true });
    expect(received).toHaveLength(0);
  });

  test('none sends in plaintext, even to a server that offers STARTTLS', async () => {
    const { port, received } = await server();
    await provider(port).send(mail());
    expect(received).toMatchObject([{ secure: false }]);
  });

  test('none without allowInsecure is a config error', () => {
    expect(() => provider(25, { allowInsecure: false })).toThrow(
      expect.objectContaining({
        name: 'MailConfigError',
        details: { variable: 'TACTUS_SMTP_ALLOW_INSECURE' },
      }) as Error,
    );
  });

  test("the server receives exactly buildMime()'s bytes, with To, Cc, and Bcc in the envelope", async () => {
    const { port, received } = await server();
    const result = await provider(port).send(
      mail({
        cc: [{ address: 'cc@example.test' }],
        bcc: [{ address: 'bcc@example.test' }],
        text: 'café\n.a line starting with a dot\n..and two',
        html: '<p>café</p>',
      }),
    );
    expect(received).toHaveLength(1);
    expect(received[0]?.from).toBe('notify@mail.example.test');
    expect(received[0]?.to).toEqual([
      'member@example.test',
      'cc@example.test',
      'bcc@example.test',
    ]);
    expect(received[0]?.data?.equals(built.at(-1)?.raw ?? Buffer.of())).toBe(
      true,
    );
    expect(result).toEqual({
      providerMessageId: built.at(-1)?.messageId,
      messageId: built.at(-1)?.messageId,
    });
  });

  test('a configured user authenticates', async () => {
    const auth = { user: 'mailer', password: 'synthetic-password' };
    const { port, received } = await server({ auth });
    await provider(port, auth).send(mail());
    expect(received).toHaveLength(1);
  });

  test('535 is auth_failed', async () => {
    const { port } = await server({
      auth: { user: 'mailer', password: 'right' },
    });
    const error = await failure(port, { user: 'mailer', password: 'wrong' });
    expect(error).toMatchObject({
      code: 'auth_failed',
      retryable: false,
      status: 535,
    });
  });

  test.each([
    [421, 'throttled', true],
    [450, 'throttled', true],
    [451, 'throttled', true],
    [452, 'throttled', true],
    [454, 'unavailable', true],
    [550, 'rejected', false],
    [554, 'rejected', false],
  ] as const)('a %i reply is %s', async (status, code, retryable) => {
    const smtpServer = await server({
      reply: { code: status, text: () => 'remote text' },
    });
    const error = await failure(smtpServer.port);
    expect(error).toMatchObject({ code, retryable, status });
    expect(error).not.toHaveProperty('cause');
    expect(smtpServer.received).toHaveLength(1); // no retry
  });

  test('every recipient refused is mapped by the reply', async () => {
    const { port } = await server({ refuse: () => 550 });
    expect(await failure(port)).toMatchObject({
      code: 'rejected',
      status: 550,
    });
  });

  test('a dropped connection is unavailable, and is not retried', async () => {
    const smtpServer = await server({ drop: true });
    const error = await failure(smtpServer.port);
    expect(error).toMatchObject({ code: 'unavailable', retryable: true });
    expect(smtpServer.connections()).toBe(1);
    expect(smtpServer.received).toHaveLength(1);
  });

  test('a reused connection that drops is not retried on another one', async () => {
    const smtpServer = await server({ dropSecond: true });
    const made = provider(smtpServer.port);
    await made.send(mail());
    await expect(made.send(mail())).rejects.toMatchObject({
      code: 'unavailable',
      retryable: true,
    });
    expect(smtpServer.connections()).toBe(1);
  });

  test('nothing listening is unavailable', async () => {
    const started = await startSmtpServer();
    await started.close();
    expect(await failure(started.port)).toMatchObject({
      code: 'unavailable',
      retryable: true,
    });
  });

  test('a server that never greets times out after 10 s as unavailable', async () => {
    const sockets: Socket[] = [];
    const silent = createServer((socket) => sockets.push(socket));
    await new Promise<void>((resolve) =>
      silent.listen(0, '127.0.0.1', resolve),
    );
    open.push({
      close: () => {
        for (const socket of sockets) socket.destroy();
        silent.close();
      },
    });
    const started = performance.now();
    const error = await failure((silent.address() as AddressInfo).port);
    expect(error).toMatchObject({ code: 'unavailable', retryable: true });
    expect(performance.now() - started).toBeGreaterThan(9_000);
    expect(performance.now() - started).toBeLessThan(15_000);
  }, 30_000);

  test('a send after close() fails instead of hanging', async () => {
    const { port } = await server();
    const made = provider(port);
    await made.send(mail());
    made.close();
    await expect(made.send(mail())).rejects.toMatchObject({
      code: 'unavailable',
      retryable: true,
    });
  });
});
