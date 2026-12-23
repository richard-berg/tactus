import dns from 'node:dns';
import fc from 'fast-check';
import { beforeAll, expect, test, vi } from 'vitest';
import { checkUrl, classifyAddress, GuardError } from './index.ts';

beforeAll(() => {
  // Arbitrary strings can be valid hostnames; none may reach real DNS.
  vi.spyOn(dns.promises, 'lookup').mockResolvedValue([
    { address: '8.8.8.8', family: 4 },
  ] as never);
});

const dotted = (n: number) =>
  [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');

const uint32 = fc.integer({ min: 0, max: 0xffff_ffff });

test('every 32-bit integer: URL forms agree with classifyAddress, and so does checkUrl', async () => {
  await fc.assert(
    fc.asyncProperty(uint32, async (n) => {
      const forms = [String(n), `0x${n.toString(16)}`, dotted(n)];
      const expected = classifyAddress(dotted(n));
      for (const form of forms) {
        const { hostname } = new URL(`https://${form}/`);
        expect(hostname).toBe(dotted(n));
        expect(classifyAddress(hostname)).toEqual(expected);
        const outcome = await checkUrl(`https://${form}/`).then(
          () => 'public',
          (error: unknown) =>
            error instanceof GuardError ? error.code : 'other',
        );
        expect(outcome).toBe(
          expected.kind === 'public' ? 'public' : 'blocked_address',
        );
      }
    }),
  );
});

// The blocked rows as [range, base, prefix length].
const V4 = (
  [
    ['0.0.0.0', 8],
    ['10.0.0.0', 8],
    ['100.64.0.0', 10],
    ['127.0.0.0', 8],
    ['169.254.0.0', 16],
    ['172.16.0.0', 12],
    ['192.0.0.0', 24],
    ['192.0.2.0', 24],
    ['192.88.99.0', 24],
    ['192.168.0.0', 16],
    ['198.18.0.0', 15],
    ['198.51.100.0', 24],
    ['203.0.113.0', 24],
    ['224.0.0.0', 4],
    ['240.0.0.0', 4],
  ] as const
).map(([base, length]) => ({
  range: `${base}/${String(length)}`,
  base: base.split('.').reduce((sum, part) => sum * 256 + Number(part), 0),
  size: 2 ** (32 - length),
}));

test.each(V4)(
  'random addresses in $range are blocked with it',
  ({ range, base, size }) => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: size - 1 }), (offset) => {
        expect(classifyAddress(dotted(base + offset))).toEqual({
          kind: 'blocked',
          range,
        });
      }),
    );
  },
);

test('random IPv4 addresses outside every row are public', () => {
  const outside = uint32.filter((n) =>
    V4.every(({ base, size }) => n < base || n >= base + size),
  );
  fc.assert(
    fc.property(outside, (n) => {
      expect(classifyAddress(dotted(n))).toEqual({ kind: 'public' });
    }),
  );
});

const address6 = fc.bigInt({ min: 0n, max: (1n << 128n) - 1n });
const text6 = (value: bigint) =>
  Array.from({ length: 8 }, (_, i) =>
    ((value >> BigInt(112 - 16 * i)) & 0xffffn).toString(16),
  ).join(':');
const in2000 = (value: bigint) => value >> 125n === 1n;
/** Puts any address into 2000::/3. */
const into2000 = (value: bigint) =>
  (value & ((1n << 125n) - 1n)) | (1n << 125n);
const V6_INSIDE: [bigint, bigint][] = [
  [0x2001_0000n, 23n],
  [0x2001_0db8n, 32n],
  [0x2002_0000n, 16n],
  [0x3fff_0000n, 20n],
];
const inRow = (value: bigint) =>
  V6_INSIDE.some(
    ([top, length]) =>
      value >> (128n - length) === (top << 96n) >> (128n - length),
  );

test('random IPv6 addresses outside 2000::/3 are blocked', () => {
  fc.assert(
    fc.property(
      address6.filter((v) => !in2000(v)),
      (value) => {
        expect(classifyAddress(text6(value)).kind).toBe('blocked');
      },
    ),
  );
});

test('random addresses in 2000::/3 outside the listed sub-ranges are public', () => {
  fc.assert(
    fc.property(
      address6.map(into2000).filter((v) => !inRow(v)),
      (value) => {
        expect(classifyAddress(text6(value))).toEqual({ kind: 'public' });
      },
    ),
  );
});

test.each(V6_INSIDE)(
  'random addresses in the row at %s/%s are blocked',
  (top, length) => {
    fc.assert(
      fc.property(address6, (value) => {
        const inside = (top << 96n) | (value & ((1n << (128n - length)) - 1n));
        expect(classifyAddress(text6(inside)).kind).toBe('blocked');
      }),
    );
  },
);

const anyString = fc.oneof(
  fc.string(),
  fc.string({ unit: 'binary' }),
  fc.webUrl({ withFragments: true, withQueryParameters: true }),
  fc
    .tuple(
      fc.constantFrom('https://', 'https://[', 'http://', 'data:', ''),
      fc.string(),
    )
    .map((p) => p.join('')),
);

test('any string: classifyAddress never throws, checkUrl resolves or throws a GuardError', async () => {
  await fc.assert(
    fc.asyncProperty(anyString, async (input) => {
      expect(['public', 'blocked', 'invalid']).toContain(
        classifyAddress(input).kind,
      );
      await checkUrl(input).catch((error: unknown) => {
        expect(error).toBeInstanceOf(GuardError);
      });
    }),
    { numRuns: 1000 },
  );
});
