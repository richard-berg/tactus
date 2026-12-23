import {
  createClient,
  type GuardedClient,
  type GuardedClientOptions,
} from './client.ts';
import { parseUrl, PRODUCTION, vet } from './vet.ts';

export { classifyAddress, type AddressVerdict } from './address.ts';
export type { GuardedClient, GuardedClientOptions } from './client.ts';
export { GuardError, type GuardErrorCode } from './errors.ts';
export type { GuardedRequestInit } from './request.ts';

export function createGuardedClient(
  options: GuardedClientOptions,
): GuardedClient {
  return createClient(options, PRODUCTION);
}

/**
 * Subscribe-time validation (ADR-028): the scheme, URL, host name, DNS, and address rules, without
 * connecting. Throws `GuardError`. Delivery must still go through a guarded client.
 */
export async function checkUrl(url: string | URL): Promise<void> {
  await vet(parseUrl(url, 0), PRODUCTION, 0);
}
