// Exercise the real Sentry transport locally, in a child with only test configuration.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { expect, test } from 'vitest';

async function worker(env: Record<string, string>, script = './worker.ts') {
  const child = spawn(
    process.execPath,
    [
      '--disable-warning=DEP0205',
      '--conditions=@tactus/source',
      fileURLToPath(new URL(script, import.meta.url)),
      '--once',
    ],
    { env, timeout: 25_000 },
  );
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout += String(chunk);
  });
  child.stderr.on('data', (chunk) => {
    stderr += String(chunk);
  });
  await once(child, 'close');
  return { code: child.exitCode, stdout, stderr };
}

test('Sentry initialization fails with a fixed diagnostic if the proxy URL is malformed', async () => {
  const secret = canary('proxy-password');
  const result = await worker({
    SENTRY_DSN: 'https://public@127.0.0.1:1/0',
    https_proxy: `http://user:${secret}@[invalid`,
  });
  expectNoCanaries(result, [secret]);
  expect(result.code).toBe(1);
  expect(result.stderr).toBe('');
  expect(JSON.parse(result.stdout)).toMatchObject({
    level: 'fatal',
    msg: 'Sentry initialization failed',
  });
});

test('a streaming Sentry response cannot keep a finished worker alive or change its exit code', async () => {
  let received = false;
  const server = createServer((request, response) => {
    received = true;
    request.resume();
    // The SDK resolves flush on headers, while the socket remains active.
    response.write('streaming');
    const write = setInterval(() => {
      response.write('.');
    }, 250);
    response.once('close', () => {
      clearInterval(write);
    });
  });
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('missing port');
    const result = await worker({
      SENTRY_DSN: `http://public@127.0.0.1:${String(address.port)}/0`,
    });
    expect(received).toBe(true);
    expect(result.code).toBe(1);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toMatchObject({
      level: 'fatal',
      msg: 'DATABASE_URL_WORKER must be a postgres:// connection string',
    });
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

test('a crash while a successful worker is flushing reports exits with failure', async () => {
  let received = 0;
  const server = createServer((request) => {
    received++;
    request.resume();
    // Neither flush can finish before the original worker deadline.
  });
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('missing port');
    const result = await worker(
      {
        SENTRY_DSN: `http://public@127.0.0.1:${String(address.port)}/0`,
      },
      './fixtures/worker-flush-child.ts',
    );
    expect(received).toBeGreaterThanOrEqual(2);
    expect(result.code).toBe(1);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toMatchObject({
      level: 'fatal',
      msg: 'uncaught exception',
    });
  } finally {
    server.close();
    server.closeAllConnections();
  }
});
