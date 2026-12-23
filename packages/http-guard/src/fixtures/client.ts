// The test client, without Vitest, so a child process can use it too.
import type { GuardedClientOptions } from '../index.ts';
import { createTestGuardedClient, type Resolver } from '../testing.ts';

export const OPTIONS: GuardedClientOptions = {
  timeoutMs: 5_000,
  maxResponseBytes: 1024 * 1024,
  maxRedirects: 3,
  userAgent: 'tactus-test/1.0',
};

export const loopback: Resolver = () =>
  Promise.resolve([{ address: '127.0.0.1', family: 4 }]);

/** A test client that may reach exactly these loopback ports over http. */
export function testClient(
  ports: number[],
  overrides: Partial<GuardedClientOptions> = {},
  resolve: Resolver = loopback,
) {
  return createTestGuardedClient({
    ...OPTIONS,
    ...overrides,
    allowHttp: true,
    allowLoopbackPorts: ports,
    resolve,
  });
}
