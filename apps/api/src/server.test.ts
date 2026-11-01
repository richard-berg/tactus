import { afterEach, describe, expect, test } from 'vitest';
import { setup } from './fixtures/app.ts';
import {
  DEFAULT_PORT,
  parsePort,
  PORT_MESSAGE,
  startServer,
  type RunningServer,
} from './server.ts';

describe('parsePort', () => {
  test('unset is 8080', () => {
    expect(parsePort(undefined)).toBe(DEFAULT_PORT);
    expect(DEFAULT_PORT).toBe(8080);
  });

  test.each([
    ['3000', 3000],
    ['1', 1],
    ['65535', 65535],
  ])('%j is %i', (value, port) => {
    expect(parsePort(value)).toBe(port);
  });

  test.each(['0', '65536', 'abc', '', ' 80', '80.5', '-1', '0x50', '1e3'])(
    '%j is rejected with a clear message',
    (value) => {
      expect(() => parsePort(value)).toThrow(PORT_MESSAGE);
    },
  );
});

describe('startServer', () => {
  let server: RunningServer | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  test('listens on an ephemeral port, reports it, and closes', async () => {
    const { app } = setup();
    server = await startServer(app, { port: 0, hostname: '127.0.0.1' });
    expect(server.port).toBeGreaterThan(0);
    const running = server;
    server = undefined;
    await expect(running.close()).resolves.toBeUndefined();
  });

  test('rejects when the port is taken', async () => {
    const { app } = setup();
    server = await startServer(app, { port: 0, hostname: '127.0.0.1' });
    await expect(
      startServer(app, { port: server.port, hostname: '127.0.0.1' }),
    ).rejects.toThrow(/EADDRINUSE/);
  });
});
