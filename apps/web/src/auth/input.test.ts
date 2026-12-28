import { expect, test } from 'vitest';
import { normalizeCode, safeNext } from './input.ts';

test.each(['/a', '/a?b=c#d', '/', '/some/path?x=1'])('keeps %s', (next) => {
  expect(safeNext(next)).toBe(next);
});

test.each([
  '//evil.example',
  '/\\evil.example',
  'https://evil.example',
  'javascript:alert(1)',
  '/%0d%0a',
  '/\revil',
  '/%2fevil.example',
  '/%5cevil.example',
  '/a/..//evil',
  '/%',
  '',
  undefined,
])('rejects %j', (next) => {
  expect(safeNext(next)).toBe('/');
});

test.each(['123 456', '123-456', ' 123456 ', '1234567'])(
  'normalizes %s',
  (input) => {
    expect(normalizeCode(input)).toBe('123456');
  },
);
