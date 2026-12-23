// For tests only (lint bans it elsewhere): the same client, with loopback servers reachable.
import {
  createClient,
  type GuardedClient,
  type GuardedClientOptions,
} from './client.ts';
import { systemResolve, type Resolver } from './vet.ts';

export type { Resolver } from './vet.ts';

export function createTestGuardedClient(
  options: GuardedClientOptions & {
    /** Allow `http:` (`https:` stays allowed). */
    allowHttp?: true;
    /** Treat exactly 127.0.0.1 and [::1] on these ports as public. */
    allowLoopbackPorts?: readonly number[];
    /** Replaces DNS; called exactly once per hop. */
    resolve?: Resolver;
  },
): GuardedClient {
  return createClient(options, {
    allowHttp: options.allowHttp === true,
    allowLoopbackPorts: [...(options.allowLoopbackPorts ?? [])],
    resolve: options.resolve ?? systemResolve,
  });
}
