import createClient, { type Client } from 'openapi-fetch';
import type { components, paths } from './generated/schema.ts';

export type { components, paths };

/** An RFC 9457 problem. Localize from `type` and `errors[].code`, never `title` or `detail`. */
export type Problem = components['schemas']['Problem'];

export interface ApiClientOptions {
  /** The origin only, such as `https://jointactus.com`: spec paths already start with `/api/v1`. */
  baseUrl: string;
  /** Defaults to the global `fetch`. */
  fetch?: (request: Request) => Promise<Response>;
  /** Sent with every request. */
  headers?: Record<string, string>;
}

/** A typed client for the Tactus API, generated from its OpenAPI spec. */
export function createApiClient(options: ApiClientOptions): Client<paths> {
  return createClient<paths>({
    baseUrl: options.baseUrl,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.headers === undefined ? {} : { headers: options.headers }),
  });
}
