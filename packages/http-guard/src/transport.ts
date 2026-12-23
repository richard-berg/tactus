// The only module that imports undici, and the only one exempt from tactus/no-raw-http. It connects
// only to addresses the caller has vetted and pinned. It reads no proxy variables.
import { isIP, type LookupFunction } from 'node:net';
import { Agent, fetch } from 'undici';

export function dispatcherOptions(
  connectTimeoutMs: number,
  lookup: LookupFunction,
): Agent.Options {
  return {
    connect: { lookup, timeout: connectTimeoutMs },
    allowH2: false,
    // The client's own total timeout covers slow headers and slow bodies.
    headersTimeout: 0,
    bodyTimeout: 0,
  };
}

export interface Dispatcher {
  /** Answers the socket's DNS lookup from the pins, never from DNS. */
  lookup: LookupFunction;
  /** Lets `hostname` resolve to these addresses until the returned function is called. */
  pin(hostname: string, addresses: readonly string[]): () => void;
  /** One request, with redirects returned as they are. */
  send(
    url: URL,
    init: {
      method: string;
      headers: [string, string][];
      body: Uint8Array | null;
      signal: AbortSignal;
    },
  ): Promise<{
    status: number;
    statusText: string;
    headers: [string, string][];
    body: ReadableStream<Uint8Array> | null;
  }>;
}

export function createDispatcher(connectTimeoutMs: number): Dispatcher {
  // Entries live only while a request to that name is in flight.
  const pins = new Map<
    string,
    { addresses: readonly string[]; holders: number }
  >();

  const lookup: LookupFunction = (hostname, options, callback) => {
    const answers = (pins.get(hostname)?.addresses ?? []).map((address) => ({
      address,
      family: isIP(address),
    }));
    const [first] = answers;
    if (!first) {
      const error = Object.assign(new Error('no vetted address for the host'), {
        code: 'ENOTFOUND',
      });
      callback(error, '');
    } else if (options.all) {
      callback(null, answers);
    } else {
      callback(null, first.address, first.family);
    }
  };

  const agent = new Agent(dispatcherOptions(connectTimeoutMs, lookup));

  return {
    lookup,
    pin(hostname, addresses) {
      const holders = (pins.get(hostname)?.holders ?? 0) + 1;
      pins.set(hostname, { addresses, holders });
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        const entry = pins.get(hostname);
        if (!entry) return;
        entry.holders -= 1;
        if (entry.holders === 0) pins.delete(hostname);
      };
    },
    async send(url, init) {
      const response = await fetch(url.href, {
        ...init,
        redirect: 'manual',
        dispatcher: agent,
      });
      return {
        status: response.status,
        statusText: response.statusText,
        headers: [...response.headers],
        body: response.body as ReadableStream<Uint8Array> | null,
      };
    },
  };
}
