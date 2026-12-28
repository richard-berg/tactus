import { expect, test } from 'vitest';
import { ipSubject } from './limits.ts';

test('one unknown bucket covers missing, malformed and multiple client IPs', () => {
  for (const invalid of [
    undefined,
    '',
    'no address',
    '192.0.2.1, 192.0.2.2',
    '2001:db8::1%zone',
  ]) {
    expect(ipSubject(invalid)).toBe('unknown');
  }
});

test('IPv4-mapped clients retain their IPv4 identity, IPv6 clients share their canonical /64', () => {
  expect(ipSubject('::ffff:203.0.113.7')).toBe('203.0.113.7');
  expect(ipSubject('::ffff:cb00:7107')).toBe('203.0.113.7');
  // IPv4-translated addresses still belong to an IPv6 /64.
  expect(ipSubject('::ffff:0:203.0.113.7')).toBe(
    ipSubject('::ffff:0:203.0.113.8'),
  );
  expect(ipSubject('::ffff:0:203.0.113.7')).not.toBe('203.0.113.7');
  expect(ipSubject('2001:db8::')).toBe(ipSubject('2001:0DB8:0000:0:0:1:2:3'));
  expect(ipSubject('2001:db8::1:0:2:3:4')).not.toBe(ipSubject('2001:db8::'));
});
