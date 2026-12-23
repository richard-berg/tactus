import { describe, expect, test } from 'vitest';
import { classifyAddress } from './index.ts';

// Per row: the CIDR, its first and last addresses, and the neighbors outside it that are public.
const IPV4 = [
  ['0.0.0.0/8', '0.0.0.0', '0.255.255.255', ['1.0.0.0']],
  ['10.0.0.0/8', '10.0.0.0', '10.255.255.255', ['9.255.255.255', '11.0.0.0']],
  [
    '100.64.0.0/10',
    '100.64.0.0',
    '100.127.255.255',
    ['100.63.255.255', '100.128.0.0'],
  ],
  [
    '127.0.0.0/8',
    '127.0.0.0',
    '127.255.255.255',
    ['126.255.255.255', '128.0.0.0'],
  ],
  [
    '169.254.0.0/16',
    '169.254.0.0',
    '169.254.255.255',
    ['169.253.255.255', '169.255.0.0'],
  ],
  [
    '172.16.0.0/12',
    '172.16.0.0',
    '172.31.255.255',
    ['172.15.255.255', '172.32.0.0'],
  ],
  [
    '192.0.0.0/24',
    '192.0.0.0',
    '192.0.0.255',
    ['191.255.255.255', '192.0.1.0'],
  ],
  ['192.0.2.0/24', '192.0.2.0', '192.0.2.255', ['192.0.1.255', '192.0.3.0']],
  [
    '192.88.99.0/24',
    '192.88.99.0',
    '192.88.99.255',
    ['192.88.98.255', '192.88.100.0'],
  ],
  [
    '192.168.0.0/16',
    '192.168.0.0',
    '192.168.255.255',
    ['192.167.255.255', '192.169.0.0'],
  ],
  [
    '198.18.0.0/15',
    '198.18.0.0',
    '198.19.255.255',
    ['198.17.255.255', '198.20.0.0'],
  ],
  [
    '198.51.100.0/24',
    '198.51.100.0',
    '198.51.100.255',
    ['198.51.99.255', '198.51.101.0'],
  ],
  [
    '203.0.113.0/24',
    '203.0.113.0',
    '203.0.113.255',
    ['203.0.112.255', '203.0.114.0'],
  ],
  // Its neighbor below is the last address before multicast; above it is 240/4.
  ['224.0.0.0/4', '224.0.0.0', '239.255.255.255', ['223.255.255.255']],
  ['240.0.0.0/4', '240.0.0.0', '255.255.255.255', []],
] as const;

const F = 'ffff';
const rest = (n: number) => Array<string>(n).fill(F).join(':');

// Outside 2000::/3 every neighbor is blocked too, so only rows inside it have public neighbors.
const IPV6 = [
  ['::/128', '::', '::', []],
  ['::1/128', '::1', '::1', []],
  ['::/96', '::2', '::ffff:ffff', []],
  ['::ffff:0:0/96', '::ffff:0:0', `::ffff:${rest(2)}`, []],
  ['64:ff9b::/96', '64:ff9b::', `64:ff9b::${rest(2)}`, []],
  ['64:ff9b:1::/48', '64:ff9b:1::', `64:ff9b:1:${rest(5)}`, []],
  ['100::/64', '100::', `100::${rest(4)}`, []],
  ['fc00::/7', 'fc00::', `fdff:${rest(7)}`, []],
  ['fe80::/10', 'fe80::', `febf:${rest(7)}`, []],
  ['fec0::/10', 'fec0::', `feff:${rest(7)}`, []],
  ['ff00::/8', 'ff00::', `ffff:${rest(7)}`, []],
  ['5f00::/16', '5f00::', `5f00:${rest(7)}`, []],
  [
    '2001::/23',
    '2001::',
    `2001:1ff:${rest(6)}`,
    [`2000:${rest(7)}`, '2001:200::'],
  ],
  [
    '2001:db8::/32',
    '2001:db8::',
    `2001:db8:${rest(6)}`,
    [`2001:db7:${rest(6)}`, '2001:db9::'],
  ],
  ['2002::/16', '2002::', `2002:${rest(7)}`, [`2001:${rest(7)}`, '2003::']],
  [
    '3fff::/20',
    '3fff::',
    `3fff:fff:${rest(6)}`,
    [`3ffe:${rest(7)}`, '3fff:1000::'],
  ],
] as const;

describe.each([...IPV4, ...IPV6])('%s', (range, first, last, outside) => {
  test('its first and last addresses are blocked with this range', () => {
    expect(classifyAddress(first)).toEqual({ kind: 'blocked', range });
    expect(classifyAddress(last)).toEqual({ kind: 'blocked', range });
  });
  test.each(outside.map((a) => [a]))('%s just outside is public', (address) => {
    expect(classifyAddress(address)).toEqual({ kind: 'public' });
  });
});

test.each(['1fff:ffff::', '4000::', '1::', 'abcd::1'])(
  '%s, outside 2000::/3, is blocked',
  (address) => {
    expect(classifyAddress(address).kind).toBe('blocked');
  },
);

test.each([
  '169.254.169.254',
  '100.100.100.200',
  '255.255.255.255',
  'fd00:ec2::254',
  '::ffff:127.0.0.1',
  '::ffff:7f00:1',
  '::127.0.0.1',
  '64:ff9b::a9fe:a9fe',
  '2002:a9fe:a9fe::',
  '2001:0:a9fe:a9fe::',
  '0:0:0:0:0:FFFF:A9FE:A9FE',
])('%s is blocked', (address) => {
  expect(classifyAddress(address).kind).toBe('blocked');
});

test.each([
  '8.8.8.8',
  '1.1.1.1',
  '2606:4700:4700::1111',
  '2001:4860:4860::8888',
])('%s is public', (address) => {
  expect(classifyAddress(address)).toEqual({ kind: 'public' });
});

test.each([
  '',
  'localhost',
  '1.2.3',
  '::g',
  'fe80::1%eth0',
  '2606:4700::1%1',
  '1.2.3.4.5',
  '[::1]',
  ' 8.8.8.8',
  '010.0.0.1',
])('%j is invalid', (address) => {
  expect(classifyAddress(address)).toEqual({ kind: 'invalid' });
});
