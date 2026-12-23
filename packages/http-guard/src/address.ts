// The address rules (ADR-021; domain-model invariant 28). IPv4 is a blocklist; IPv6 is an allowlist
// of global unicast, minus special ranges. Embedded IPv4 addresses are never unwrapped.
import { isIP, isIPv4 } from 'node:net';

export type AddressVerdict =
  { kind: 'public' } | { kind: 'blocked'; range: string } | { kind: 'invalid' };

interface Range {
  cidr: string;
  base: bigint;
  /** Host bits to ignore. */
  shift: bigint;
}

function ipv4Value(address: string): bigint {
  return address
    .split('.')
    .reduce((sum, part) => (sum << 8n) | BigInt(part), 0n);
}

/** The 128-bit value of a valid IPv6 address. WHATWG URL rewrites any form to hex groups. */
function ipv6Value(address: string): bigint {
  const canonical = new URL(`http://[${address}]/`).hostname.slice(1, -1);
  const [head = '', tail] = canonical.split('::');
  const left = head === '' ? [] : head.split(':');
  const right = tail === undefined || tail === '' ? [] : tail.split(':');
  const zeros = Array<string>(8 - left.length - right.length).fill('0');
  return [...left, ...zeros, ...right].reduce(
    (sum, group) => (sum << 16n) | BigInt(`0x${group}`),
    0n,
  );
}

function ranges(
  bits: number,
  value: (address: string) => bigint,
  cidrs: readonly string[],
): readonly Range[] {
  return cidrs.map((cidr) => {
    const [address = '', length = ''] = cidr.split('/');
    return { cidr, base: value(address), shift: BigInt(bits - Number(length)) };
  });
}

function find(table: readonly Range[], value: bigint): string | undefined {
  return table.find(({ base, shift }) => value >> shift === base >> shift)
    ?.cidr;
}

const IPV4_BLOCKED = ranges(32, ipv4Value, [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/4',
  '240.0.0.0/4',
]);

const [GLOBAL_UNICAST] = ranges(128, ipv6Value, ['2000::/3']);

/** Special ranges inside 2000::/3. */
const IPV6_BLOCKED_GLOBAL = ranges(128, ipv6Value, [
  '2001::/23',
  '2001:db8::/32',
  '2002::/16',
  '3fff::/20',
]);

/** Already blocked for being outside 2000::/3; listed so the verdict can name them. Narrowest first. */
const IPV6_NAMED_OUTSIDE = ranges(128, ipv6Value, [
  '::/128',
  '::1/128',
  '::/96',
  '::ffff:0:0/96',
  '64:ff9b::/96',
  '64:ff9b:1::/48',
  '100::/64',
  '5f00::/16',
  'fc00::/7',
  'fe80::/10',
  'fec0::/10',
  'ff00::/8',
]);

function blockedRange(address: string): string | undefined {
  if (isIPv4(address)) return find(IPV4_BLOCKED, ipv4Value(address));
  const value = ipv6Value(address);
  if (GLOBAL_UNICAST && find([GLOBAL_UNICAST], value) !== undefined) {
    return find(IPV6_BLOCKED_GLOBAL, value);
  }
  return find(IPV6_NAMED_OUTSIDE, value) ?? 'outside 2000::/3';
}

/** Whether an IP address may be connected to. Never throws. */
export function classifyAddress(address: string): AddressVerdict {
  // isIP accepts a zone ID, which only means something on a local link.
  if (isIP(address) === 0 || address.includes('%')) return { kind: 'invalid' };
  const range = blockedRange(address);
  return range === undefined ? { kind: 'public' } : { kind: 'blocked', range };
}
