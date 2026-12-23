// The rules every hop passes before anything connects: scheme, userinfo, host name, and addresses.
import { promises as dns } from 'node:dns';
import { isIP } from 'node:net';
import { classifyAddress } from './address.ts';
import { guardError, systemCode, type Hop } from './errors.ts';

export type Resolver = (
  hostname: string,
) => Promise<readonly { address: string; family: 4 | 6 }[]>;

/** What the testing entry point may relax. */
export interface Switches {
  allowHttp: boolean;
  allowLoopbackPorts: readonly number[];
  resolve: Resolver;
}

export const systemResolve: Resolver = async (hostname) => {
  const answers = await dns.lookup(hostname, { all: true, order: 'verbatim' });
  return answers.map(({ address }) => ({
    address,
    family: isIP(address) === 6 ? 6 : 4,
  }));
};

export const PRODUCTION: Switches = {
  allowHttp: false,
  allowLoopbackPorts: [],
  resolve: systemResolve,
};

const BLOCKED_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.home.arpa',
  '.localdomain',
];

/** `host` is lowercase, with no trailing dot and no brackets. */
function blockedName(host: string): boolean {
  return (
    host === 'localhost' ||
    BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix)) ||
    // A single label could be expanded by the DNS search domains.
    (!host.includes('.') && isIP(host) === 0)
  );
}

export function parseUrl(input: string | URL, hop: number, base?: URL): URL {
  try {
    return new URL(input, base);
  } catch {
    // The parser's error quotes the input, so it's dropped.
    throw guardError('invalid_url', { origin: undefined, hop });
  }
}

export function originOf(url: URL): string | undefined {
  return url.host === '' ? undefined : `${url.protocol}//${url.host}`;
}

/** The part of a URL's host that is resolved or classified: brackets removed. */
export function lookupName(url: URL): string {
  return url.hostname.startsWith('[')
    ? url.hostname.slice(1, -1)
    : url.hostname;
}

/**
 * Applies the URL, host name, and address rules to one hop, resolving a name exactly once. Returns
 * the vetted addresses, the only ones the hop may connect to.
 */
export async function vet(
  url: URL,
  switches: Switches,
  hop: number,
): Promise<string[]> {
  const at: Hop = { origin: originOf(url), hop };
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && switches.allowHttp)
  ) {
    throw guardError('blocked_scheme', at);
  }
  if (url.username !== '' || url.password !== '') {
    throw guardError('credentials_in_url', at);
  }
  const name = lookupName(url);
  if (blockedName(name.toLowerCase().replace(/\.+$/, ''))) {
    throw guardError('blocked_host', at);
  }

  let addresses: string[];
  if (isIP(name) !== 0) {
    addresses = [name];
  } else {
    try {
      addresses = (await switches.resolve(name)).map(({ address }) => address);
    } catch (error) {
      throw guardError('dns_failure', at, systemCode(error));
    }
  }
  if (addresses.length === 0) throw guardError('dns_failure', at);

  const port = Number(url.port || (url.protocol === 'http:' ? 80 : 443));
  const loopbackAllowed = switches.allowLoopbackPorts.includes(port);
  const allowed = (address: string) =>
    (loopbackAllowed && (address === '127.0.0.1' || address === '::1')) ||
    classifyAddress(address).kind === 'public';
  // One bad answer blocks the hop, so address selection can't pick it.
  if (!addresses.every(allowed)) throw guardError('blocked_address', at);
  return addresses;
}
